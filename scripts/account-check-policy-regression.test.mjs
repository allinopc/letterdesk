// Run: node --import ./scripts/db-test-loader.mjs --test scripts/account-check-policy-regression.test.mjs
// Integration coverage uses a temporary SQLite database and replaces only the SMTP transport.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { registerHooks } from "node:module";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const exec = promisify(execFile);
const directory = await mkdtemp(join(tmpdir(), "email-security-db-account-check-policy-"));
const url = `file:${join(directory, "policy.sqlite").replaceAll("\\", "/")}`;
process.env.DATABASE_URL = url;
process.env.DOTENV_CONFIG_PATH = join(directory, "absent.env");
process.env.JWT_SECRET = "synthetic-account-check-secret-" + "x".repeat(24);
process.env.CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 0x62).toString("base64");
const clients = [];
let db, checkSavedAccount, enableCheckedAccount, encryptCredential, createAccountCheckScheduler, transports = [];
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "./mailer" && context.parentURL?.endsWith("/src/lib/account-check.ts")) return { url: "test:account-check-mailer", shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === "test:account-check-mailer") return { format: "module", shortCircuit: true, source: `export async function testConnection(){ globalThis.__accountCheckTransportCalls++; const item=globalThis.__accountCheckTransports.shift(); if(item instanceof Promise) return item; return item ?? {success:true,status:"success",uncertain:false,smtp:{phase:"VERIFY"}}; }` };
    return next(url, context);
  },
});
globalThis.__accountCheckTransports = transports;
globalThis.__accountCheckTransportCalls = 0;

after(async () => {
  await Promise.all(clients.map(client => client.$disconnect()));
  await rm(directory, { recursive: true, force: true, maxRetries: 3 });
});

before(async () => {
  const schema = (await readFile(join(root, "prisma/schema.sqlite.prisma"), "utf8")).replace(/output\s*=\s*"\.\.\/src\/generated\/prisma"/, 'output = "./client"');
  const schemaPath = join(directory, "schema.prisma"), configPath = join(directory, "config.mjs");
  await writeFile(schemaPath, schema);
  await writeFile(configPath, `export default ${JSON.stringify({ schema: schemaPath, datasource: { url } })}`);
  const cli = join(root, "node_modules/prisma/build/index.js");
  for (const args of [["generate"], ["db", "push"]]) await exec(process.execPath, [cli, ...args, "--config", configPath], { cwd: directory, env: process.env, timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
  const { PrismaClient } = await import(pathToFileURL(join(directory, "client/client.ts")).href);
  db = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url, timeout: 100 }) }); clients.push(db);
  await db.$connect();
  const { encryptCredential: encrypt } = await import("../src/lib/credentials.ts"); encryptCredential = encrypt;
  ({ checkSavedAccount } = await import("../src/lib/account-check.ts"));
  ({ createAccountCheckScheduler } = await import("../src/lib/account-check-scheduler.ts"));
  ({ enableCheckedAccount } = await import("../src/lib/account-check.ts"));
  await db.user.create({ data: { id: "check-policy-owner", email: "check-policy@example.invalid", password: "synthetic-only" } });
}, { timeout: 120000 });

async function account(id, overrides = {}) {
  return db.account.create({ data: {
    id, userId: "check-policy-owner", name: id, email: `${id}@example.invalid`, host: "smtp.example.invalid", port: 465, secure: true,
    authUser: "synthetic-user", authPass: encryptCredential("synthetic-pass", { userId: "check-policy-owner", purpose: "smtp" }), enabled: false,
    ...overrides,
  } });
}
function result(kind = "passed") {
  if (kind === "passed") return { success: true, status: "success", uncertain: false, smtp: { phase: "VERIFY" } };
  if (kind === "unknown") return { success: false, status: "unknown", uncertain: true, smtp: { phase: "UNKNOWN" } };
  return { success: false, status: "failed", uncertain: false, smtp: { phase: "AUTH", code: "EAUTH" } };
}
function queue(...items) { transports = items; globalThis.__accountCheckTransports = transports; }
function calls() { return globalThis.__accountCheckTransportCalls; }

 test("manual pass enables by default and persists the returned autoEnabled state", async () => {
  await db.accountCheckSettings.deleteMany({ where: { userId: "check-policy-owner" } });
  const row = await account("manual-pass-default"); queue(result("passed"));
  const response = await checkSavedAccount(db, row.userId, row.id);
  const current = await db.account.findUnique({ where: { id: row.id } });
  assert.equal(current.enabled, true); assert.equal(current.disabledByCheck, false); assert.equal(current.quotaVersion, row.quotaVersion + 1);
  assert.equal(response.autoEnabled, true); assert.equal(response.connectionCheck.autoEnabled, true);
  await db.account.update({ where: { id: row.id }, data: { enabled: false, disabledByCheck: true } });
  const manuallyEnabled = await enableCheckedAccount(db, row.userId, row.id);
  assert.equal(manuallyEnabled.enabled, true); assert.equal(manuallyEnabled.disabledByCheck, false); assert.equal(manuallyEnabled.quotaVersion, row.quotaVersion + 2);
});

test("manual pass respects policy false and manual disable race keeps its quota version", async () => {
  await db.accountCheckSettings.upsert({ where: { userId: "check-policy-owner" }, create: { userId: "check-policy-owner", autoEnableOnPass: false }, update: { autoEnableOnPass: false } });
  const stayOff = await account("manual-pass-policy-off"); queue(result("passed"));
  const response = await checkSavedAccount(db, stayOff.userId, stayOff.id);
  assert.equal((await db.account.findUnique({ where: { id: stayOff.id } })).enabled, false); assert.equal(response.autoEnabled, false);
  await db.accountCheckSettings.update({ where: { userId: "check-policy-owner" }, data: { autoEnableOnPass: true } });
  const raced = await account("manual-disable-race");
  let release; const pending = new Promise(resolve => { release = resolve; }); queue(pending);
  const checking = checkSavedAccount(db, raced.userId, raced.id);
  while (calls() < 3) await new Promise(resolve => setTimeout(resolve, 5));
  await db.account.update({ where: { id: raced.id }, data: { enabled: false, disabledByCheck: false, quotaVersion: { increment: 1 } } });
  release(result("passed"));
  const racedResult = await checking, latest = await db.account.findUnique({ where: { id: raced.id } });
  assert.equal(latest.enabled, false); assert.equal(racedResult.autoEnabled, false); assert.equal(latest.quotaVersion, raced.quotaVersion + 1);
});

test("periodic passed probe completing after policy closes keeps a disabled account off", async () => {
  await db.accountCheckSettings.upsert({ where: { userId: "check-policy-owner" }, create: { userId: "check-policy-owner", periodicEnabled: true }, update: { periodicEnabled: true, autoEnableOnPass: true } });
  const row = await account("periodic-closes-during-probe", { enabled: false, disabledByCheck: true });
  globalThis.__accountCheckTransportCalls = 0;
  let release; const pending = new Promise(resolve => { release = resolve; }); queue(pending);
  const checking = checkSavedAccount(db, row.userId, row.id, { automatic: true });
  while (calls() < 1) await new Promise(resolve => setTimeout(resolve, 5));
  await db.accountCheckSettings.update({ where: { userId: row.userId }, data: { periodicEnabled: false } });
  release(result("passed"));
  const response = await checking, current = await db.account.findUnique({ where: { id: row.id } });
  assert.equal(response.autoEnabled, false); assert.equal(current.enabled, false); assert.equal(current.disabledByCheck, true); assert.equal(current.nextCheckAt, null);
});

test("failed auto-disables as check-owned; periodic passed recovery restores while unknown preserves state", async () => {
  await db.accountCheckSettings.upsert({ where: { userId: "check-policy-owner" }, create: { userId: "check-policy-owner", periodicEnabled: true }, update: { periodicEnabled: true } });
  const row = await account("failed-then-recovered", { enabled: true, nextCheckAt: new Date(Date.now() - 1000) }); queue(result("failed"));
  const failed = await checkSavedAccount(db, row.userId, row.id), disabled = await db.account.findUnique({ where: { id: row.id } });
  assert.equal(failed.autoDisabled, true); assert.equal(disabled.enabled, false); assert.equal(disabled.disabledByCheck, true); assert.equal(disabled.quotaVersion, row.quotaVersion + 1); assert.ok(disabled.nextCheckAt instanceof Date); assert.ok(disabled.nextCheckAt > new Date());
  await db.accountCheckSettings.update({ where: { userId: row.userId }, data: { autoEnableOnPass: true, periodicEnabled: true } });
  const checkId = "smtpcheck_" + createHash("sha256").update(row.userId + "\0" + row.id).digest("hex").slice(0, 40);
  const stored = await db.auditLog.findUnique({ where: { id: checkId } });
  await db.auditLog.update({ where: { id: checkId }, data: { detail: JSON.stringify({ ...JSON.parse(stored.detail), startedAt: new Date(Date.now() - 31_000).toISOString() }) } });
  queue(result("passed")); const recovered = await checkSavedAccount(db, row.userId, row.id, { automatic: true });
  const enabled = await db.account.findUnique({ where: { id: row.id } });
  assert.equal(recovered.autoEnabled, true); assert.equal(enabled.enabled, true); assert.equal(enabled.disabledByCheck, false);
  await db.account.update({ where: { id: row.id }, data: { enabled: false, disabledByCheck: true, nextCheckAt: new Date(Date.now() + 60000) } });
  const completedStored = await db.auditLog.findUnique({ where: { id: checkId } });
  await db.auditLog.update({ where: { id: checkId }, data: { detail: JSON.stringify({ ...JSON.parse(completedStored.detail), startedAt: new Date(Date.now() - 31_000).toISOString() }) } });
  queue(result("unknown")); await checkSavedAccount(db, row.userId, row.id, { automatic: true });
  const unknown = await db.account.findUnique({ where: { id: row.id } }); assert.equal(unknown.enabled, false); assert.equal(unknown.disabledByCheck, true);
});

test("disabled proxy and active send lease prevent automatic enable or probe", async () => {
  const { createProxy } = await import("../src/lib/proxy-library.ts");
  const { transaction } = await import("../src/lib/send-queue/types.ts");
  const proxy = await transaction(db, tx => createProxy(tx, "check-policy-owner", { name: "Synthetic disabled", protocol: "http", host: "127.0.0.1", port: 8899, enabled: false }));
  const viaProxy = await account("disabled-proxy-check", { proxyId: proxy.id }); const beforeCalls = calls(); queue(result("passed"));
  await assert.rejects(() => checkSavedAccount(db, viaProxy.userId, viaProxy.id), /代理/); assert.equal(calls(), beforeCalls);
  const leased = await account("leased-check", { enabled: true, sendOwner: "synthetic-owner", sendLeaseUntil: new Date(Date.now() + 60_000) });
  await assert.rejects(() => checkSavedAccount(db, leased.userId, leased.id), /在途发送/); assert.equal(calls(), beforeCalls);
});

test("scheduler leaves missing or disabled policy idle and claims due rows once across instances", async () => {
  const schedulerUser = "check-policy-scheduler-owner";
  await db.user.create({ data: { id: schedulerUser, email: "scheduler@example.invalid", password: "synthetic-only" } });
  const noPolicy = await account("scheduler-no-policy", { userId: schedulerUser, enabled: true, nextCheckAt: new Date(Date.now() - 1000) });
  globalThis.__accountCheckTransportCalls = 0;
  const check = async () => { globalThis.__accountCheckTransportCalls++; return result("passed"); };
  const first = createAccountCheckScheduler({ db, check, intervalMs: 100000 }), second = createAccountCheckScheduler({ db, check, intervalMs: 100000 });
  await Promise.all([first.scan(), second.scan()]); await new Promise(resolve => setTimeout(resolve, 30)); assert.equal(globalThis.__accountCheckTransportCalls, 0);
  await db.accountCheckSettings.create({ data: { userId: schedulerUser, periodicEnabled: false } });
  await Promise.all([first.scan(), second.scan()]); await new Promise(resolve => setTimeout(resolve, 30)); assert.equal(globalThis.__accountCheckTransportCalls, 0);
  await db.accountCheckSettings.update({ where: { userId: schedulerUser }, data: { periodicEnabled: true } });
  await Promise.all([first.scan(), second.scan()]); await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(globalThis.__accountCheckTransportCalls, 1); assert.ok((await db.account.findUnique({ where: { id: noPolicy.id } })).nextCheckAt > new Date());
  first.stop(); second.stop();
});

test("scheduler caps slow concurrent probes at two and stops starting them when policy closes", async () => {
  globalThis.__accountCheckTransportCalls = 0;
  await db.accountCheckSettings.upsert({ where: { userId: "check-policy-owner" }, create: { userId: "check-policy-owner", periodicEnabled: true }, update: { periodicEnabled: true } });
  const due = [];
  for (let i = 0; i < 4; i++) due.push(await account(`scheduler-cap-${i}`, { enabled: true, nextCheckAt: new Date(Date.now() - 1000) }));
  let inFlight = 0, peak = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  const slowCheck = async () => { inFlight++; peak = Math.max(peak, inFlight); await gate; inFlight--; return result("passed"); };
  const scheduler = createAccountCheckScheduler({ db, check: slowCheck, intervalMs: 100000 });
  await scheduler.scan(); await new Promise(resolve => setTimeout(resolve, 40)); assert.equal(scheduler.activeCount, 2); assert.equal(peak, 2);
  await db.accountCheckSettings.update({ where: { userId: "check-policy-owner" }, data: { periodicEnabled: false } });
  release(); await new Promise(resolve => setTimeout(resolve, 50)); await scheduler.scan(); await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(peak, 2); assert.equal(scheduler.activeCount, 0);
  const remainingDue = await db.account.count({ where: { id: { in: due.map(row => row.id) }, nextCheckAt: { lte: new Date() } } }); assert.equal(remainingDue, 2);
  scheduler.stop();
});
