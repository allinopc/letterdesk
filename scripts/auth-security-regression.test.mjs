import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { registerHooks } from "node:module";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { SignJWT } from "jose";

const execute = promisify(execFile), root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
registerHooks({ resolve(specifier, context, next) {
  if (specifier === "@/lib/auth") return next(pathToFileURL(join(root, "src/lib/auth.ts")).href, context);
  if (specifier === "next/headers") return { url: "auth-test:headers", shortCircuit: true };
  return next(specifier, context);
}, load(url, context, next) {
  if (url === "auth-test:headers") return { format: "module", shortCircuit: true, source: "export async function cookies(){return globalThis.__authCookieStore;}" };
  return next(url, context);
} });
const directory = await mkdtemp(join(tmpdir(), "email-security-db-auth-")), url = `file:${join(directory, "auth.db").replaceAll("\\", "/")}`;
process.env.DATABASE_URL = url; process.env.DOTENV_CONFIG_PATH = join(directory, "absent.env"); process.env.SEND_QUEUE_DISABLED = "1";
process.env.JWT_SECRET = "synthetic-authentication-secret-" + "x".repeat(32); process.env.COOKIE_SECURE = "false";
process.env.ADMIN_EMAIL = "reserved-admin@example.invalid"; process.env.ADMIN_PASSWORD = "synthetic-admin-pass";
let db, auth, login, register, logout, me, state, cookies, passwordHash;
function setCookies(token) {
  cookies = new Map(token ? [["email-token", token]] : []);
  globalThis.__authCookieStore = { get(name) { return cookies.has(name) ? { value: cookies.get(name) } : undefined; }, set(name, value) { cookies.set(name, value); }, delete(name) { cookies.delete(name); } };
}
const request = (route, data, headers = {}) => new Request("http://localhost/api/auth/" + route, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
const clearLimits = () => db.authRateLimit.deleteMany();
before(async () => {
  await writeFile(join(directory, "schema.prisma"), (await readFile(join(root, "prisma/schema.sqlite.prisma"), "utf8")).replace(/output\s*=\s*"\.\.\/src\/generated\/prisma"/, 'output = "./client"'));
  await writeFile(join(directory, "config.mjs"), `export default ${JSON.stringify({ schema: join(directory, "schema.prisma"), datasource: { url } })}`);
  for (const args of [["generate"], ["db", "push"]]) await execute(process.execPath, [join(root, "node_modules/prisma/build/index.js"), ...args, "--config", join(directory, "config.mjs")], { cwd: directory, env: process.env, timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
  const { PrismaClient } = await import(pathToFileURL(join(directory, "client/client.ts")).href); db = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url, timeout: 100 }) });
  globalThis.__securityDb = db; setCookies();
  auth = await import("../src/lib/auth.ts"); state = await import("../src/lib/auth-state.ts");
  login = await import("../src/app/api/auth/login/route.ts"); register = await import("../src/app/api/auth/register/route.ts"); logout = await import("../src/app/api/auth/logout/route.ts"); me = await import("../src/app/api/auth/me/route.ts");
  passwordHash = await auth.hashPassword("synthetic-valid-pass");
  await db.user.create({ data: { id: "auth-owner", email: "owner@example.invalid", password: passwordHash, role: "admin" } });
});
after(async () => { await db?.$disconnect(); });

test("authentication rejects chunked and declared oversized JSON, invalid fields and cross-origin requests", async () => {
  await clearLimits();
  const oversized = request("login", { email: "owner@example.invalid", password: "x".repeat(17000) }); assert.equal((await login.POST(oversized)).status, 413);
  const declared = request("login", { email: "owner@example.invalid", password: "wrong" }, { "Content-Length": "20000" }); assert.equal((await login.POST(declared)).status, 413);
  const chunk = new TextEncoder().encode(" ".repeat(8193)); let cancelled = false;
  const stream = new ReadableStream({ pull(controller) { controller.enqueue(chunk); }, cancel() { cancelled = true; } });
  assert.equal((await login.POST(new Request("http://localhost/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: stream, duplex: "half" }))).status, 413); assert.equal(cancelled, true);
  for (const input of [null, [], { email: {}, password: "wrong" }, { email: "owner@example.invalid", password: 123 }, { email: "owner@example.invalid", password: "wrong", role: "admin" }]) assert.equal((await login.POST(request("login", input))).status, 400);
  assert.equal((await login.POST(new Request("http://localhost/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "invalid" }))).status, 400);
  assert.equal((await login.POST(request("login", {}, { "Content-Type": "text/plain" }))).status, 415);
  assert.equal((await login.POST(request("login", {}, { Origin: "https://untrusted.example.invalid" }))).status, 403);
  assert.equal((await logout.POST(request("logout", undefined, { "Sec-Fetch-Site": "cross-site" }))).status, 403);
  assert.doesNotThrow(() => state.assertAuthOrigin(new Request("http://container-internal:5051/api/auth/login", { headers: { Host: "127.0.0.1:5051", Origin: "http://127.0.0.1:5051" } })));
  assert.doesNotThrow(() => state.assertAuthOrigin(new Request("http://container-internal:5051/api/auth/login", { headers: { Host: "localhost:5051", Origin: "http://localhost:5051" } })));
  assert.throws(() => state.assertAuthOrigin(new Request("http://container-internal:5051/api/auth/login", { headers: { Host: "127.0.0.1:5051", Origin: "https://untrusted.example.invalid", "X-Forwarded-Host": "untrusted.example.invalid" } })), error => error.status === 403);
});

test("identity throttles before bcrypt, retains limits across clients and ignores spoofed forwarded addresses", async () => {
  await clearLimits(); setCookies();
  for (let i = 0; i < 10; i++) { const response = await login.POST(request("login", { email: i % 2 ? "OWNER@example.invalid" : "owner@example.invalid", password: "wrong-password" }, { "X-Forwarded-For": `192.0.2.${i}` })); assert.equal(response.status, 401); }
  const blocked = await login.POST(request("login", { email: "owner@example.invalid", password: "synthetic-valid-pass" }, { "X-Forwarded-For": "198.51.100.200" }));
  assert.equal(blocked.status, 429); assert.ok(Number(blocked.headers.get("retry-after")) > 0); assert.equal(cookies.size, 0);
  const counters = await db.authRateLimit.findMany(); assert.ok(counters.every(row => !row.key.includes("owner@example.invalid"))); assert.equal(counters.find(row => row.count === 11)?.count, 11);
});

test("concurrent rate reservations are atomic and expire without removing active revocations", async () => {
  await clearLimits();
  const now = new Date("2026-12-05T04:02:00.000Z");
  const attempts = await Promise.allSettled(Array.from({ length: 16 }, () => state.consumeAuthLimit(db, "login", "parallel@example.invalid", now)));
  assert.equal(attempts.filter(result => result.status === "fulfilled").length, 10);
  assert.ok(attempts.filter(result => result.status === "rejected").every(result => result.reason.status === 429));
  assert.equal((await db.authRateLimit.findFirst()).count, 16);
  await state.consumeAuthLimit(db, "login", "parallel@example.invalid", new Date(now.getTime() + 16 * 60000));
  await db.sessionRevocation.createMany({ data: [{ tokenHash: "expired-synthetic", userId: "auth-owner", expiresAt: new Date(now.getTime() - 1) }, { tokenHash: "active-synthetic", userId: "auth-owner", expiresAt: new Date(now.getTime() + 10000) }] });
  await state.consumeAuthLimit(db, "login", undefined, now);
  assert.equal(await db.sessionRevocation.count({ where: { tokenHash: "expired-synthetic" } }), 0); assert.equal(await db.sessionRevocation.count({ where: { tokenHash: "active-synthetic" } }), 1);
});

test("logout persists current-token revocation, accepts legacy JWTs and leaves another device valid", async () => {
  await clearLimits(); setCookies();
  const firstLogin = await login.POST(request("login", { email: "owner@example.invalid", password: "synthetic-valid-pass" })); assert.equal(firstLogin.status, 200); const first = cookies.get("email-token");
  assert.equal((await me.GET()).status, 200);
  const second = await auth.signToken({ userId: "auth-owner", email: "owner@example.invalid", role: "admin" }); assert.notEqual(first, second);
  assert.equal((await logout.POST(request("logout"))).status, 200); assert.equal(cookies.has("email-token"), false);
  setCookies(first); assert.equal((await me.GET()).status, 401); assert.equal(await auth.verifyToken(first), null);
  setCookies(second); assert.equal((await me.GET()).status, 200); const storage = await db.sessionRevocation.findFirst({ where: { tokenHash: state.sessionTokenHash(first) } }); assert.ok(storage); assert.notEqual(storage.tokenHash, first); assert.equal(storage.userId, "auth-owner");
  const legacy = await new SignJWT({ userId: "auth-owner", email: "owner@example.invalid", role: "admin" }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("7d").sign(new TextEncoder().encode(process.env.JWT_SECRET));
  setCookies(legacy); assert.equal((await me.GET()).status, 200); assert.equal((await logout.POST(request("logout"))).status, 200); setCookies(legacy); assert.equal((await me.GET()).status, 401);
  setCookies(second);
  const originalTransaction = db.$transaction.bind(db); db.$transaction = async () => { throw new Error("synthetic revocation persistence failure"); };
  try { assert.equal((await logout.POST(request("logout"))).status, 503); assert.equal(cookies.get("email-token"), second); } finally { db.$transaction = originalTransaction; }
  assert.equal((await me.GET()).status, 200);
});

test("limits and revoked tokens persist across two independent Node processes", async () => {
  await clearLimits();
  const now = new Date("2026-12-05T04:02:00Z"), clientPath = pathToFileURL(join(directory, "client/client.ts")).href, statePath = pathToFileURL(join(root, "src/lib/auth-state.ts")).href;
  const token = "synthetic-cross-process-token";
  await state.revokeSession(db, token, "auth-owner", now.getTime() + 86400000, now);
  const script = `import{PrismaBetterSqlite3}from"@prisma/adapter-better-sqlite3";const{PrismaClient}=await import(${JSON.stringify(clientPath)});const{consumeAuthLimit,isSessionRevoked}=await import(${JSON.stringify(statePath)});const db=new PrismaClient({adapter:new PrismaBetterSqlite3({url:${JSON.stringify(url)},timeout:100})});try{let accepted=0,blocked=0;for(let i=0;i<8;i++)try{await consumeAuthLimit(db,"login","cross-process@example.invalid",new Date(${JSON.stringify(now.toISOString())}));accepted++}catch(e){if(e.status===429)blocked++;else throw e}console.log(JSON.stringify({accepted,blocked,revoked:await isSessionRevoked(db,${JSON.stringify(token)},new Date(${JSON.stringify(now.toISOString())}))}));}finally{await db.$disconnect()}`;
  const results = await Promise.all([1, 2].map(() => execute(process.execPath, ["--import", pathToFileURL(join(root, "scripts/db-test-loader.mjs")).href, "--input-type=module", "-e", script], { cwd: root, env: process.env, timeout: 20000, maxBuffer: 1024 * 1024 })));
  const outcomes = results.map(result => JSON.parse(result.stdout.trim()));
  assert.equal(outcomes.reduce((sum, result) => sum + result.accepted, 0), 10); assert.equal(outcomes.reduce((sum, result) => sum + result.blocked, 0), 6); assert.ok(outcomes.every(result => result.revoked));
});
test("registration protects reserved administrator email, preserves bootstrap and safely rejects truncating passwords", async () => {
  await clearLimits(); setCookies();
  assert.equal((await register.POST(request("register", { email: "reserved-admin@example.invalid", password: "wrong-password" }))).status, 403);
  assert.equal(await db.user.count({ where: { email: "reserved-admin@example.invalid" } }), 0);
  assert.equal((await register.POST(request("register", { email: "RESERVED-ADMIN@example.invalid", password: "wrong-password" }))).status, 403);
  const initialized = await register.POST(request("register", { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD })); assert.equal(initialized.status, 200); assert.equal((await initialized.json()).user.role, "admin");
  const created = await register.POST(request("register", { email: "normal@example.invalid", password: "synthetic-password", name: "Normal" })); assert.equal(created.status, 200); assert.equal((await created.json()).user.role, "user");
  assert.equal((await register.POST(request("register", { email: "normal@example.invalid", password: "synthetic-password" }))).status, 409);
  assert.equal((await register.POST(request("register", { email: "long@example.invalid", password: "中".repeat(25) }))).status, 400);
  assert.equal(await db.user.count({ where: { email: "long@example.invalid" } }), 0);
  for (let i = 0; i < 4; i++) await register.POST(request("register", { email: `new-${i}@example.invalid`, password: "synthetic-password" }));
  const response = await register.POST(request("register", { email: "blocked-registration@example.invalid", password: "synthetic-password" })); assert.equal(response.status, 429); assert.ok(Number(response.headers.get("retry-after")) > 0);
});
