import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

const exec = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const temporary = await mkdtemp(join(tmpdir(), "email-security-db-account-batch-"));
const url = `file:${join(temporary, "batch.sqlite").replaceAll("\\", "/")}`;
process.env.DATABASE_URL = url;
process.env.DOTENV_CONFIG_PATH = join(temporary, "missing.env");
process.env.CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 0x42).toString("base64");
const clients = [];
let db;
let route;
let prepareBatchRows;
let decryptCredential;
let NextRequest;
const userA = "batch-user-A";
const userB = "batch-user-B";
const request = (body, init = {}) => new NextRequest("http://localhost/api/accounts/batch", {
  method: "POST",
  headers: { "Content-Type": "application/json", ...(init.headers || {}) },
  body: typeof body === "string" ? body : JSON.stringify(body),
});

before(async () => {
  const source = await readFile(join(root, "prisma", "schema.sqlite.prisma"), "utf8");
  const schema = source.replace(/output\s*=\s*"\.\.\/src\/generated\/prisma"/, 'output = "./client"');
  const schemaPath = join(temporary, "schema.prisma");
  const configPath = join(temporary, "prisma.config.mjs");
  await writeFile(schemaPath, schema, "utf8");
  await writeFile(configPath, `export default ${JSON.stringify({ schema: schemaPath, datasource: { url } })};\n`, "utf8");
  const cli = join(root, "node_modules", "prisma", "build", "index.js");
  for (const command of ["generate", "db push"]) {
    await exec(process.execPath, [cli, ...command.split(" "), "--config", configPath], {
      cwd: temporary,
      env: { ...process.env, DATABASE_URL: url },
      timeout: 60000,
      maxBuffer: 2 * 1024 * 1024,
    });
  }
  const { PrismaClient } = await import(pathToFileURL(join(temporary, "client", "client.ts")).href);
  db = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url, timeout: 100 }) });
  clients.push(db);
  await db.$connect();
  await db.user.create({ data: { id: userA, email: "batch-a@example.invalid", password: "synthetic" } });
  await db.user.create({ data: { id: userB, email: "batch-b@example.invalid", password: "synthetic" } });
  globalThis.__securityDb = db;
  globalThis.__securityUser = { id: userA };
  ({ prepareBatchRows } = await import("../src/lib/account-batch.ts"));
  ({ decryptCredential } = await import("../src/lib/credentials.ts"));
  route = await import("../src/app/api/accounts/batch/route.ts");
  ({ NextRequest } = await import("next/server.js"));
}, { timeout: 120000 });

after(async () => {
  await Promise.all(clients.map((client) => client.$disconnect()));
  if (process.env.ACCOUNT_BATCH_KEEP_FIXTURES === "1") {
    console.log(`ACCOUNT_BATCH_KEEP_FIXTURES=1: synthetic fixtures retained at ${temporary}`);
    return;
  }
  await rm(temporary, { recursive: true, force: true, maxRetries: 3 });
});

test("pure preparation applies row-over-default precedence and safe defaults", () => {
  const prepared = prepareBatchRows({
    defaults: { host: "smtp.example.invalid", port: 587, secure: false, enabled: true },
    rows: [{ email: "Alice@Example.Invalid", authPass: " pass with spaces ", port: 2525 }],
  });
  assert.deepEqual(prepared.topLevelErrors, []);
  assert.equal(prepared.rows[0].resolved.email, "alice@example.invalid");
  assert.equal(prepared.rows[0].resolved.port, 2525);
  assert.equal(prepared.rows[0].resolved.host, "smtp.example.invalid");
  assert.equal(prepared.rows[0].resolved.secure, false);
  assert.equal(prepared.rows[0].resolved.enabled, true);
  assert.equal(prepared.rows[0].resolved.dailyLimit, 500);
  assert.equal(prepared.rows[0].resolved.authUser, "alice@example.invalid");
});

test("empty and 101-row requests are rejected while exactly 100 rows remain accepted", async () => {
  const hundred = prepareBatchRows({ rows: Array.from({ length: 100 }, (_, index) => ({ email: `row-${index}@example.invalid`, authPass: "secret", host: "smtp.example.invalid" })) });
  assert.equal(hundred.topLevelErrors.length, 0);
  assert.equal(hundred.rows.length, 100);
  for (const body of [{ rows: [] }, { rows: Array.from({ length: 101 }, () => ({ email: "x@example.invalid", authPass: "secret", host: "smtp.example.invalid" })) }]) {
    const response = await route.POST(request(body));
    assert.equal(response.status, 400);
  }
  assert.equal(await db.account.count({ where: { userId: userA } }), 0);
});

test("invalid ranges, malformed host/email, and owner injection are row-invalid without secrets", async () => {
  const response = await route.POST(request({
    rows: [
      { email: "bad", authPass: "secret", host: "https://smtp.example.invalid", port: 0 },
      { email: "owner@example.invalid", authPass: "secret", host: "smtp.example.invalid", userId: userB, id: "foreign", clearAuthPass: true },
      { email: "valid@example.invalid", authPass: "secret", host: "smtp.example.invalid", dailyLimit: 1.5 },
    ],
  }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.failed, 3);
  assert.equal(body.created, 0);
  assert.match(JSON.stringify(body), /owner@example\.invalid/);
  assert.equal(JSON.stringify(body).includes("secret"), false);
  assert.equal(JSON.stringify(body).includes("ciphertext"), false);
  assert.equal(await db.account.count({ where: { userId: userA } }), 0);
});

test("partial results preserve first case-insensitive duplicate and skip existing owner", async () => {
  await db.account.create({ data: {
    userId: userA,
    name: "Existing",
    email: "existing@example.invalid",
    host: "smtp.example.invalid",
    authUser: "existing@example.invalid",
    authPass: "legacy-synthetic",
  } });
  const response = await route.POST(request({
    defaults: { host: "smtp.example.invalid" },
    rows: [
      { email: "New@Example.Invalid", authPass: "first secret", name: "First" },
      { email: "new@example.invalid", authPass: "second secret", name: "Second" },
      { email: "existing@example.invalid", authPass: "replacement secret", name: "Overwrite" },
      { email: "other@example.invalid", authPass: "third secret" },
    ],
  }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.results.map(({ row, status, email }) => ({ row, status, email })), [
    { row: 1, status: "created", email: "new@example.invalid" },
    { row: 2, status: "skipped", email: "new@example.invalid" },
    { row: 3, status: "skipped", email: "existing@example.invalid" },
    { row: 4, status: "created", email: "other@example.invalid" },
  ]);
  assert.equal(body.created, 2);
  assert.equal(body.skipped, 2);
  assert.equal(body.failed, 0);
  assert.equal(await db.account.count({ where: { userId: userA } }), 3);
  const saved = await db.account.findFirst({ where: { userId: userA, email: "new@example.invalid" } });
  assert.equal(saved.name, "First");
  assert.equal(saved.enabled, false);
  assert.match(saved.authPass, /^enc:v1:/);
  assert.equal(decryptCredential(saved.authPass, { userId: userA, purpose: "smtp" }), "first secret");
  assert.equal(JSON.stringify(body).includes(saved.authPass), false);
  assert.equal((await db.account.findFirst({ where: { userId: userA, email: "existing@example.invalid" } })).name, "Existing");
});

test("same email is allowed for another tenant and tenant injection cannot redirect ownership", async () => {
  globalThis.__securityUser = { id: userB };
  const response = await route.POST(request({ rows: [{ email: "new@example.invalid", authPass: "tenant secret", host: "smtp.example.invalid" }] }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).created, 1);
  assert.equal(await db.account.count({ where: { userId: userA, email: "new@example.invalid" } }), 1);
  assert.equal(await db.account.count({ where: { userId: userB, email: "new@example.invalid" } }), 1);
  globalThis.__securityUser = { id: userA };
});

test("missing encryption key returns 503 and creates zero rows", async () => {
  process.env.CREDENTIAL_ENCRYPTION_KEY = "";
  const before = await db.account.count({ where: { userId: userA } });
  const response = await route.POST(request({ rows: [{ email: "missing-key@example.invalid", authPass: "secret", host: "smtp.example.invalid" }] }));
  assert.equal(response.status, 503);
  assert.equal(await db.account.count({ where: { userId: userA } }), before);
  process.env.CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 0x42).toString("base64");
});

test("chunked request over 256KiB is rejected without trusting Content-Length", async () => {
  let cancelled = false;
  const requestBody = new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(64 * 1024)); },
    cancel() { cancelled = true; },
  });
  const response = await route.POST(new NextRequest("http://localhost/api/accounts/batch", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Content-Length": "1" },
    body: requestBody,
    duplex: "half",
  }));
  assert.equal(response.status, 400);
  assert.equal(cancelled, true);
});

test("unknown field names cannot reflect credentials in top-level, defaults or rows", async () => {
  const secret = "never-reflect-secret-marker";
  const base = { email: "reflection@example.invalid", authPass: secret, host: "smtp.example.invalid" };
  const before = await db.account.count();
  for (const body of [
    { rows: [base], [secret]: "value" },
    { rows: [base], defaults: { [secret]: "value" } },
    { rows: [{ ...base, [secret]: "value" }] },
  ]) {
    const response = await route.POST(request(body));
    assert.ok([200, 400].includes(response.status));
    assert.equal((await response.text()).includes(secret), false);
    assert.equal(await db.account.count(), before);
  }
});

test("IPv6 host checks and encrypted credential prefixes reject malformed rows", () => {
  for (const host of ["2001:db8::1", "2001:db8:0:0:0:0:0:1", "[::1]"]) {
    assert.ok(prepareBatchRows({ rows: [{ email: "v6@example.invalid", authPass: "synthetic", host }] }).rows[0].resolved);
  }
  for (const host of ["1:2", ":::1", "1::2::3", "https://smtp.example.invalid"]) {
    assert.equal(prepareBatchRows({ rows: [{ email: "v6@example.invalid", authPass: "synthetic", host }] }).rows[0].resolved, undefined);
  }
  for (const authPass of ["ENC:v1:not-plaintext", "Enc:not-plaintext"]) {
    assert.equal(prepareBatchRows({ rows: [{ email: "v6@example.invalid", authPass, host: "smtp.example.invalid" }] }).rows[0].resolved, undefined);
  }
});

test("credential spaces survive encryption and credential-like result addresses are omitted", async () => {
  const secret = "  exact,secret:with spaces  ";
  const response = await route.POST(request({ rows: [{ email: "exact-secret@example.invalid", authPass: secret, host: "smtp.example.invalid" }] }));
  assert.equal(response.status, 200);
  const text = await response.text(); assert.equal(text.includes(secret), false);
  const saved = await db.account.findFirst({ where: { userId: userA, email: "exact-secret@example.invalid" } });
  assert.equal(decryptCredential(saved.authPass, { userId: userA, purpose: "smtp" }), secret);
  const email = "credential-address@example.invalid";
  const reflected = await route.POST(request({ rows: [{ email, authPass: email, host: "smtp.example.invalid" }] }));
  assert.equal(reflected.status, 200);
  assert.equal((await reflected.text()).includes(email), false);
});

test("unauthenticated requests are rejected before parsing or writing", async () => {
  globalThis.__securityUser = null;
  try { assert.equal((await route.POST(request({ rows: [] }))).status, 401); }
  finally { globalThis.__securityUser = { id: userA }; }
});

test("concurrent same-key requests create one owner record and skip the race loser", async () => {
  const body = { rows: [{ email: "race@example.invalid", authPass: "race secret", host: "smtp.example.invalid" }] };
  const [first, second] = await Promise.all([route.POST(request(body)), route.POST(request(body))]);
  const results = await Promise.all([first.json(), second.json()]);
  assert.equal(results.filter((result) => result.created === 1).length, 1);
  assert.equal(results.filter((result) => result.skipped === 1).length, 1);
  assert.equal(await db.account.count({ where: { userId: userA, email: "race@example.invalid" } }), 1);
});
