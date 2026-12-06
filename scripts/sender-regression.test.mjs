import "./sender-test-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import Database from "better-sqlite3";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { createSendQueue } from "../src/lib/send-queue/engine.ts";
import { parseTaskInput } from "../src/lib/send-queue/validation.ts";
import { sendEmail } from "../src/lib/mailer.ts";
import { createServer } from "node:net";
import { once } from "node:events";

const root = resolve(import.meta.dirname, ".."), temp = mkdtempSync(join(tmpdir(), "email-sender-"));
const schema = readFileSync(join(root, "prisma/schema.sqlite.prisma"), "utf8")
  .replace('output   = "../src/generated/prisma"', `output   = "${join(temp, "client").replaceAll("\\", "/")}"`);
writeFileSync(join(temp, "schema.prisma"), schema);
// Explicit isolated config avoids loading the project's dotenv/config or any real database URL.
writeFileSync(join(temp, "prisma.config.ts"), `export default {schema:${JSON.stringify(join(temp, "schema.prisma"))},datasource:{url:${JSON.stringify("file:" + join(temp, "test.db"))}}};`);
execFileSync(process.execPath, [join(root, "node_modules/prisma/build/index.js"), "generate", "--config", join(temp, "prisma.config.ts")], {
  cwd: root, env: { ...process.env, DATABASE_URL: "file:" + join(temp, "test.db"), SEND_QUEUE_DISABLED: "1" }, stdio: "pipe",
});
const { PrismaClient } = await import(pathToFileURL(join(temp, "client/client.ts")).href);
let sequence = 0;
async function fixture({ contacts = 3, accounts = 1, maxThreads = 1, dailyLimit = 100, hourlyLimit = 100, transport, resolveAttachments = async () => [], maxConcurrentTasks, instant = "2026-01-01T12:00:00.000Z" } = {}) {
  const file = join(temp, `case-${sequence++}.db`), native = new Database(file);
  native.pragma("foreign_keys = ON");
  for (const directory of readdirSync(join(root, "prisma/migrations")).filter((d) => /^\d/.test(d)).sort()) native.exec(readFileSync(join(root, "prisma/migrations", directory, "migration.sql"), "utf8"));
  native.close();
  const db = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: "file:" + file, timeout: 100 }) });
  const user = await db.user.create({ data: { email: "owner@example.test", password: "unused" } });
  const template = await db.template.create({ data: { userId: user.id, name: "test", subject: "Hello {name}", htmlContent: "<p>{name}</p>", textContent: "Hello {name}" } });
  const senders = [];
  for (let i = 0; i < accounts; i++) senders.push(await db.account.create({ data: { userId: user.id, name: `account${i}`, email: `sender${i}@example.test`, host: "invalid.test", authUser: "unused", authPass: "unused", sendInterval: 1000, dailyLimit, hourlyLimit } }));
  for (let i = 0; i < contacts; i++) await db.contact.create({ data: { userId: user.id, name: `Name ${i}`, email: `contact${i}@example.test` } });
  const task = await db.task.create({ data: { userId: user.id, name: "test", templateId: template.id, accountIds: JSON.stringify(senders.map((a) => a.id)), sendInterval: 1000, maxThreads, status: "pending" } });
  let now = new Date(instant);
  const calls = [];
  const queue = createSendQueue({ db, clock: () => new Date(now), resolveAttachments, maxConcurrentTasks, track: (html) => html,
    transport: async (...args) => { calls.push({ account: args[0].email, to: args[1], html: args[3] }); return transport ? transport(...args) : { success: true, status: "success", uncertain: false, smtp: { phase: "DATA", responseCode: 250, messageId: "<synthetic@example.test>", response: "250 2.0.0 accepted locally" } }; } });
  return { db, file, user, template, senders, task, calls, queue, advance: (ms) => { now = new Date(+now + ms); },
    current: () => db.task.findUnique({ where: { id: task.id } }), close: () => db.$disconnect() };
}

const accepted = { success: true, status: "success", uncertain: false, smtp: { phase: "DATA", responseCode: 250, messageId: "<deferred@synthetic.invalid>" } };
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
async function bounded(promise) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("deferred operation did not finish")), 5000); })]); }
  finally { clearTimeout(timer); }
}
async function bootScanner(queue) {
  const ts = await import("typescript"), vm = await import("node:vm");
  const routeModule = { exports: {} }; let intervalCallback, latest;
  const source = ts.default.transpileModule(readFileSync(join(root, "src/lib/sender.ts"), "utf8"), { compilerOptions: { module: ts.default.ModuleKind.CommonJS, target: ts.default.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(source, { exports: routeModule.exports, module: routeModule, console, process: { env: { SEND_QUEUE_TICK_MS: "100" } }, setInterval(callback) { intervalCallback = callback; return { unref() {} }; }, require(name) {
    if (name === "./send-queue/engine") return { createSendQueue: () => ({ ...queue, dispatch() { latest = queue.dispatch(); return latest; } }) };
    return {};
  } });
  routeModule.exports.startSendScanner();
  return { scan: () => { intervalCallback(); return latest; } };
}
async function accountRoute(f, db = f.db) {
  const ts = await import("typescript"), vm = await import("node:vm"), { NextResponse } = await import("next/server.js");
  const dependencies = {};
  for (const name of ["account-check", "account-input", "credentials", "account-usage", "account-proxy", "proxy-library", "account-groups", "smtp-providers", "account-check-policy", "send-queue/types"]) dependencies["@/lib/" + name] = await import("../src/lib/" + name + ".ts");
  const routeModule = { exports: {} };
  const source = ts.default.transpileModule(readFileSync(join(root, "src/app/api/accounts/[id]/route.ts"), "utf8"), { compilerOptions: { module: ts.default.ModuleKind.CommonJS, target: ts.default.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(source, { exports: routeModule.exports, module: routeModule, Date, Object, URL, require(name) {
    if (name === "next/server") return { NextResponse };
    if (name === "@/lib/db") return { prisma: db };
    if (name === "@/lib/auth") return { requireAuth: async () => f.user };
    if (dependencies[name]) return dependencies[name];
    throw new Error("Unexpected account route dependency: " + name);
  } });
  return routeModule.exports;
}

try {
  await test("scanner dispatch refills a free slot while a slow task stays active and caps task concurrency", async () => {
    const gates = Array.from({ length: 4 }, deferred), entered = Array.from({ length: 4 }, deferred);
    let active = 0, peak = 0;
    const f = await fixture({ contacts: 1, accounts: 4, maxConcurrentTasks: 2, transport: async account => {
      const index = f.senders.findIndex(row => row.id === account.id);
      active++; peak = Math.max(peak, active); entered[index].resolve();
      await gates[index].promise; active--; return accepted;
    } });
    const tasks = [];
    try {
      for (let i = 0; i < 4; i++) {
        const task = await f.db.task.create({ data: { userId: f.user.id, name: `dispatch${i}`, templateId: f.template.id, accountIds: JSON.stringify([f.senders[i].id]), status: "pending" } });
        tasks.push(task); await f.queue.start(task.id, f.user.id); f.advance(1);
      }
      const scanner = await bootScanner(f.queue);
      await bounded(Promise.all([entered[0].promise, entered[1].promise]));
      await new Promise(resolve => setImmediate(resolve));
      await bounded(scanner.scan());
      await Promise.all([f.queue.dispatch(), f.queue.dispatch()]);
      assert.equal(f.calls.length, 2); assert.equal(peak, 2);
      const slowRun = f.queue.run(tasks[0].id);
      gates[1].resolve(); await bounded(f.queue.run(tasks[1].id));
      await new Promise(resolve => setImmediate(resolve));
      await bounded(scanner.scan()); await bounded(entered[2].promise);
      assert.equal(f.calls.length, 3, "third task starts before the first SMTP completes");
      assert.equal(active, 2); assert.equal((await f.db.task.findUnique({ where: { id: tasks[0].id } })).status, "sending");
      assert.equal(f.calls.filter(call => call.account === f.senders[0].email).length, 1, "in-flight task cannot reenter");
      gates[2].resolve(); await bounded(f.queue.run(tasks[2].id));
      await bounded(f.queue.dispatch()); await bounded(entered[3].promise);
      gates[3].resolve(); gates[0].resolve(); await bounded(slowRun); await bounded(f.queue.drain());
      assert.equal(peak, 2); assert.equal(f.calls.length, 4);
      assert.equal(await f.db.task.count({ where: { id: { in: tasks.map(row => row.id) }, status: "completed" } }), 4);
    } finally { for (const gate of gates) gate.resolve(); await f.queue.drain(); await f.close(); }
  });
  await test("scanner background claim failures are handled and a following scan can retry", async () => {
    const failures = [], events = [];
    const onUnhandled = error => failures.push(error); process.on("unhandledRejection", onUnhandled);
    const f = await fixture({ contacts: 1 }); let failClaim = true;
    const db = new Proxy(f.db, { get(target, key) {
      if (key !== "$transaction") return Reflect.get(target, key);
      return (work, config) => { if (failClaim) { failClaim = false; return Promise.reject(new Error("synthetic claim failure")); } return target.$transaction(work, config); };
    } });
    const queue = createSendQueue({ db, clock: () => new Date("2026-01-01T12:00:00Z"), resolveAttachments: async () => [], track: html => html, transport: async () => accepted, log: event => events.push(event) });
    try {
      await f.queue.start(f.task.id, f.user.id); await queue.dispatch(); await queue.drain();
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(failures, []); assert.ok(events.includes("send_claim_failed"));
      await queue.tick(); assert.equal((await f.current()).status, "completed");
    } finally { process.off("unhandledRejection", onUnhandled); await f.close(); }
  });
  await test("dispatch rechecks account enabled, connection fields and lease after content preparation", async () => {
    for (const change of [{ enabled: false }, { host: "changed.invalid" }, { sendOwner: "different-worker" }]) {
      const preparing = deferred(), release = deferred();
      const f = await fixture({ contacts: 1, resolveAttachments: async () => { preparing.resolve(); await release.promise; return []; } });
      try {
        await f.queue.start(f.task.id, f.user.id); const run = f.queue.run(f.task.id); await bounded(preparing.promise);
        await f.db.account.update({ where: { id: f.senders[0].id }, data: change });
        release.resolve(); await run;
        assert.equal(f.calls.length, 0); const row = await f.db.sendRecord.findFirst();
        assert.equal(row.status, "failed"); assert.equal(row.smtpCode, "ACCOUNT_DISPATCH_INVALID");
      } finally { release.resolve(); await f.queue.drain(); await f.close(); }
    }
  });
  await test("ordinary account PUT detects a reservation acquired after its initial read; DELETE rejects active lease", async () => {
    process.env.JWT_SECRET = "synthetic-account-mutation-secret-long-enough";
    process.env.CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 17).toString("base64");
    const entered = deferred(), release = deferred();
    const f = await fixture({ contacts: 1, instant: new Date().toISOString(), transport: async () => { entered.resolve(); await release.promise; return accepted; } });
    let running, injected = false;
    const db = new Proxy(f.db, { get(target, key) {
      if (key !== "account") return Reflect.get(target, key);
      return new Proxy(target.account, { get(model, method) {
        if (method !== "findUnique") return Reflect.get(model, method);
        return async args => { const initial = await model.findUnique(args); if (!injected) { injected = true; running = f.queue.run(f.task.id); await bounded(entered.promise); } return initial; };
      } });
    } });
    try {
      await f.queue.start(f.task.id, f.user.id); const route = await accountRoute(f, db), ctx = { params: Promise.resolve({ id: f.senders[0].id }) };
      const result = await route.PUT(new Request("http://localhost", { method: "PUT", body: JSON.stringify({ name: "must not change" }) }), ctx);
      assert.equal(result.status, 409); assert.equal((await f.db.account.findUnique({ where: { id: f.senders[0].id } })).name, "account0");
      assert.equal((await route.DELETE(new Request("http://localhost", { method: "DELETE" }), ctx)).status, 409);
      assert.equal(await f.db.account.count(), 1);
      release.resolve(); await running;
      const normal = await accountRoute(f);
      const { storeAccountProxy } = await import("../src/lib/account-proxy.ts"), { proxyIdentity } = await import("../src/lib/proxy-library.ts");
      const config = storeAccountProxy({ protocol: "http", host: "127.0.0.1", port: 3128 }, f.user.id);
      const disabled = await f.db.proxyEndpoint.create({ data: { userId: f.user.id, name: "disabled", enabled: false, config, identityKey: proxyIdentity(config) } });
      const foreignUser = await f.db.user.create({ data: { email: "foreign-proxy@example.test", password: "unused" } });
      const foreignConfig = storeAccountProxy({ protocol: "http", host: "127.0.0.1", port: 3129 }, foreignUser.id);
      const foreign = await f.db.proxyEndpoint.create({ data: { userId: foreignUser.id, name: "foreign", config: foreignConfig, identityKey: proxyIdentity(foreignConfig) } });
      assert.equal((await normal.PUT(new Request("http://localhost", { method: "PUT", body: JSON.stringify({ proxyId: foreign.id }) }), ctx)).status, 404);
      await f.db.account.update({ where: { id: f.senders[0].id }, data: { enabled: false, proxyId: disabled.id, proxyConfig: config } });
      assert.equal((await normal.PUT(new Request("http://localhost", { method: "PUT", body: JSON.stringify({ enabled: true }) }), ctx)).status, 409);
      await f.db.account.update({ where: { id: f.senders[0].id }, data: { proxyId: null, proxyConfig: null } });
      assert.equal((await normal.PUT(new Request("http://localhost", { method: "PUT", body: JSON.stringify({ name: "updated" }) }), ctx)).status, 200);
      await f.db.account.update({ where: { id: f.senders[0].id }, data: { sendOwner: "expired", sendLeaseUntil: new Date(0) } });
      assert.equal((await normal.PUT(new Request("http://localhost", { method: "PUT", body: JSON.stringify({ name: "expired lease editable" }) }), ctx)).status, 200);
      assert.equal((await normal.DELETE(new Request("http://localhost", { method: "DELETE" }), ctx)).status, 200);
    } finally { release.resolve(); if (running) await running; await f.close(); }
  });
  await test("managed proxy is pinned through an in-flight send and disabling blocks following reservations", async () => {
    const { storeAccountProxy } = await import("../src/lib/account-proxy.ts"), { proxyIdentity, updateProxy } = await import("../src/lib/proxy-library.ts");
    let finish, entered; const pending = new Promise(resolve => { finish = resolve; }), started = new Promise(resolve => { entered = resolve; });
    const f = await fixture({ contacts: 2, instant: new Date().toISOString(), transport: async account => { assert.ok(account.proxyId); assert.ok(account.proxyConfig); entered(); return pending; } });
    try {
      const config = storeAccountProxy({ protocol: "http", host: "127.0.0.1", port: 3128 }, f.user.id);
      const proxy = await f.db.proxyEndpoint.create({ data: { userId: f.user.id, name: "Managed", identityKey: proxyIdentity(config), config } });
      await f.db.account.update({ where: { id: f.senders[0].id }, data: { proxyId: proxy.id, proxyConfig: config } });
      await f.queue.start(f.task.id, f.user.id); const running = f.queue.run(f.task.id); await started;
      await assert.rejects(updateProxy(f.db, f.user.id, proxy.id, { version: 0, port: 3129 }), error => error.status === 409);
      assert.equal((await f.db.proxyEndpoint.findUnique({ where: { id: proxy.id } })).version, 0);
      finish({ success: true, status: "success", uncertain: false, smtp: { phase: "DATA", responseCode: 250, messageId: "<managed@synthetic.invalid>" } }); await running;
      await updateProxy(f.db, f.user.id, proxy.id, { version: 0, enabled: false });
      assert.equal((await f.db.account.findUnique({ where: { id: f.senders[0].id } })).enabled, false);
      f.advance(5000); await f.queue.run(f.task.id); assert.equal(f.calls.length, 1);
      const records = await f.db.sendRecord.findMany({ where: { taskId: f.task.id } }); assert.equal(records.filter(row => row.status === "success").length, 1); assert.equal(records.filter(row => row.status === "queued").length, 1);
    } finally { if (finish) finish({ success: false, status: "unknown", uncertain: true, smtp: { phase: "UNKNOWN" } }); await f.close(); }
  });
  await test("candidate pools rotate eligible unique recipients and freeze one value per email across restart", async () => {
    const f = await fixture({ contacts: 0 });
    try {
      const global = [{ key: "问候", mode: "sequential", values: ["全局一", "全局二"] }, { key: "选择", mode: "random", values: ["甲", "乙", "丙"] }];
      await f.db.templateVariableSet.create({ data: { userId: f.user.id, data: JSON.stringify(global) } });
      await f.db.template.update({ where: { id: f.template.id }, data: { subject: "第一 {{问候}} {{选择}}", subjectVariants: JSON.stringify(["第一 {{问候}} {{选择}}", "第二 {{问候}} {{选择}}", "第三 {{问候}} {{选择}}"]), candidateVariables: JSON.stringify([{ key: "问候", mode: "sequential", values: ["局部一", "局部二"] }]), htmlContent: "<p>{{问候}}|{{选择}}|{{问候}}|{{保留}}</p>", textContent: "{{问候}}|{{选择}}|{{问候}}|{{保留}}" } });
      const contacts = [
        { id: "a0", email: "blocked@example.test", tags: '["keep"]' },
        { id: "a1", email: "skip@example.test", tags: "[]" },
        { id: "a2", email: "first@example.test", tags: '["keep"]' },
        { id: "a3", email: " FIRST@EXAMPLE.TEST ", tags: '["keep"]' },
        { id: "a4", email: "second@example.test", tags: '["keep"]' },
        { id: "a5", email: "third@example.test", tags: '["keep"]' },
        { id: "a6", email: "fourth@example.test", tags: '["keep"]' },
      ];
      for (const contact of contacts) await f.db.contact.create({ data: { ...contact, userId: f.user.id, variables: JSON.stringify({ 问候: "联系人", 保留: "{{选择}}" }) } });
      await f.db.blacklist.create({ data: { userId: f.user.id, type: "email", value: "blocked@example.test" } });
      await f.db.task.update({ where: { id: f.task.id }, data: { tagFilter: '["keep"]' } });
      await f.queue.start(f.task.id, f.user.id);
      const rows = await f.db.sendRecord.findMany({ where: { taskId: f.task.id }, orderBy: { contactEmail: "asc" } });
      assert.equal(rows.length, 4);
      const expected = new Map([["first@example.test", ["第一", "局部一"]], ["second@example.test", ["第二", "局部二"]], ["third@example.test", ["第三", "局部一"]], ["fourth@example.test", ["第一", "局部二"]]]);
      for (const row of rows) {
        const values = JSON.parse(row.variablesSnapshot), payload = JSON.parse(row.payload), [prefix, word] = expected.get(row.contactEmail);
        assert.equal(values.问候, word); assert.ok(["甲", "乙", "丙"].includes(values.选择));
        assert.equal(payload.subject, `${prefix} ${word} ${values.选择}`);
        assert.equal(payload.text, `${word}|${values.选择}|${word}|{{选择}}`);
        assert.equal(payload.html, `<p>${word}|${values.选择}|${word}|{{选择}}</p>`);
      }
      const frozen = rows.map(row => [row.id, row.payload, row.variablesSnapshot]);
      await f.queue.control(f.task.id, f.user.id, "pause");
      await f.db.templateVariableSet.update({ where: { userId: f.user.id }, data: { data: "[]" } });
      await f.db.template.update({ where: { id: f.template.id }, data: { subjectVariants: '["CHANGED"]', candidateVariables: "[]", htmlContent: "CHANGED" } });
      await f.queue.start(f.task.id, f.user.id);
      assert.deepEqual((await f.db.sendRecord.findMany({ where: { taskId: f.task.id }, orderBy: { contactEmail: "asc" } })).map(row => [row.id, row.payload, row.variablesSnapshot]), frozen);
      assert.equal(f.calls.length, 0);
    } finally { await f.close(); }
  });
  await test("global-only candidates repeat from the first subject in a new task and invalid config never starts SMTP", async () => {
    const f = await fixture({ contacts: 2 });
    try {
      await f.db.templateVariableSet.create({ data: { userId: f.user.id, data: JSON.stringify([{ key: "词", mode: "sequential", values: ["一", "二"] }]) } });
      await f.db.template.update({ where: { id: f.template.id }, data: { subject: "A {{词}}", subjectVariants: '["A {{词}}","B {{词}}"]', textContent: "{{词}}" } });
      await f.queue.start(f.task.id, f.user.id);
      const contacts = await f.db.contact.findMany({ where: { userId: f.user.id }, orderBy: { id: "asc" } });
      for (const [index, contact] of contacts.entries()) {
        const row = await f.db.sendRecord.findFirst({ where: { taskId: f.task.id, contactEmail: contact.email } });
        assert.equal(JSON.parse(row.payload).subject, index === 0 ? "A 一" : "B 二");
      }
      const next = await f.db.task.create({ data: { userId: f.user.id, name: "新任务", templateId: f.template.id, accountIds: f.task.accountIds, status: "pending" } });
      await f.queue.start(next.id, f.user.id);
      const first = await f.db.sendRecord.findFirst({ where: { taskId: next.id, contactEmail: contacts[0].email } });
      assert.equal(JSON.parse(first.payload).subject, "A 一");
      const invalid = await f.db.task.create({ data: { userId: f.user.id, name: "无效候选", templateId: f.template.id, accountIds: f.task.accountIds, status: "pending" } });
      await f.db.template.update({ where: { id: f.template.id }, data: { candidateVariables: '[{"key":"词","mode":"random","values":[]}]' } });
      await assert.rejects(f.queue.start(invalid.id, f.user.id), /候选|内容/);
      assert.equal(await f.db.sendRecord.count({ where: { taskId: invalid.id } }), 0); assert.equal(f.calls.length, 0);
    } finally { await f.close(); }
  });
  await test("concurrent starts and worker claims send each normalized email only once", async () => {
    const f = await fixture({ contacts: 1 });
    try {
      await f.db.contact.create({ data: { userId: f.user.id, email: " CONTACT0@EXAMPLE.TEST " } });
      await Promise.all([f.queue.start(f.task.id, f.user.id), f.queue.start(f.task.id, f.user.id)]);
      await Promise.all([f.queue.run(f.task.id), f.queue.run(f.task.id)]);
      assert.equal(f.calls.length, 1); assert.equal((await f.current()).status, "completed");
      assert.equal(await f.db.sendRecord.count(), 1);
    } finally { await f.close(); }
  });
  await test("independent Prisma connections coordinate one task owner and shared-account quota", async () => {
    const f = await fixture({ contacts: 1 });
    const secondDb = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: "file:" + f.file, timeout: 100 }) });
    let otherCalls = 0;
    const secondQueue = createSendQueue({ db: secondDb, clock: () => new Date("2026-01-01T12:00:00Z"), resolveAttachments: async () => [], track: (html) => html,
      transport: async () => { otherCalls++; return { success: true, status: "success", uncertain: false, smtp: { phase: "DATA", responseCode: 250, messageId: "<synthetic@example.test>", response: "250 2.0.0 accepted locally" } }; } });
    try {
      await f.queue.start(f.task.id, f.user.id);
      await Promise.all([f.queue.run(f.task.id), secondQueue.run(f.task.id)]);
      assert.equal(f.calls.length + otherCalls, 1);
      assert.equal((await f.current()).sentCount, 1);
    } finally { await secondDb.$disconnect(); await f.close(); }
  });
  await test("pause during SMTP persists paused; resume uses frozen content and does not resend successes", async () => {
    let release, entered;
    const wait = new Promise((r) => { release = r; }); const started = new Promise((r) => { entered = r; });
    const f = await fixture({ contacts: 2, transport: async () => { entered(); await wait; return { success: true, status: "success", uncertain: false, smtp: { phase: "DATA", responseCode: 250, messageId: "<synthetic@example.test>", response: "250 2.0.0 accepted locally" } }; } });
    try {
      await f.queue.start(f.task.id, f.user.id);
      const running = f.queue.run(f.task.id); await started;
      await f.queue.control(f.task.id, f.user.id, "pause");
      await assert.rejects(f.queue.mutate(f.task.id, f.user.id, (tx) => tx.task.delete({ where: { id: f.task.id } })), /在途/);
      await assert.rejects(f.queue.control(f.task.id, f.user.id, "reset"), /在途/);
      release(); await running;
      assert.equal((await f.current()).status, "paused");
      await f.db.template.update({ where: { id: f.template.id }, data: { htmlContent: "CHANGED" } });
      f.advance(2000); await f.queue.start(f.task.id, f.user.id); await f.queue.tick();
      assert.equal(f.calls.length, 2); assert.notEqual(f.calls[0].to, f.calls[1].to); assert.ok(!f.calls[1].html.includes("CHANGED"));
      assert.equal((await f.current()).status, "completed");
    } finally { release(); await f.close(); }
  });
  await test("expired lease maps sending to unknown; queued resumes, unknown never retries", async () => {
    const f = await fixture({ contacts: 2 });
    try {
      await f.queue.start(f.task.id, f.user.id);
      const record = await f.db.sendRecord.findFirst();
      await f.db.sendRecord.update({ where: { id: record.id }, data: { status: "sending", attemptOwner: "dead-worker" } });
      await f.db.task.update({ where: { id: f.task.id }, data: { status: "sending", leaseOwner: "dead-worker", leaseUntil: new Date("2000-01-01") } });
      await f.queue.tick(); assert.equal(f.calls.length, 1); assert.notEqual(f.calls[0].to, record.contactEmail);
      assert.equal((await f.current()).status, "needs_review"); assert.equal((await f.current()).unknownCount, 1);
      await f.queue.control(f.task.id, f.user.id, "reset"); await f.queue.start(f.task.id, f.user.id); await f.queue.tick();
      assert.equal(f.calls.length, 1); assert.equal((await f.current()).sentCount, 1);
    } finally { await f.close(); }
  });
  await test("zero quota and exhausted daily quota stay waiting; Beijing midnight resets reservation count", async () => {
    const f = await fixture({ contacts: 2, dailyLimit: 1, instant: "2026-01-01T15:59:59.000Z" });
    try {
      await f.queue.start(f.task.id, f.user.id); await f.queue.tick(); await f.queue.tick();
      assert.equal(f.calls.length, 1); assert.equal((await f.current()).status, "quota_waiting");
      f.advance(2000); await f.queue.tick(); assert.equal(f.calls.length, 2);
      const account = await f.db.account.findUnique({ where: { id: f.senders[0].id } });
      assert.equal(account.todaySent, 1); assert.equal(account.todaySentDate, "2026-01-02");
    } finally { await f.close(); }
    const zero = await fixture({ contacts: 1, dailyLimit: 0 });
    try { await zero.queue.start(zero.task.id, zero.user.id); await zero.queue.tick(); assert.equal(zero.calls.length, 0); assert.equal((await zero.current()).status, "quota_waiting"); }
    finally { await zero.close(); }
  });
  await test("hourly quotas apply across tasks sharing the same account", async () => {
    const f = await fixture({ contacts: 1, hourlyLimit: 1 });
    try {
      const second = await f.db.task.create({ data: { userId: f.user.id, name: "second", templateId: f.template.id, accountIds: f.task.accountIds, sendInterval: 1000 } });
      await f.queue.start(f.task.id, f.user.id); await f.queue.start(second.id, f.user.id);
      await Promise.all([f.queue.run(f.task.id), f.queue.run(second.id)]);
      assert.equal(f.calls.length, 1);
      f.advance(3600000); await f.queue.tick(); assert.equal(f.calls.length, 2);
      assert.equal((await f.db.account.findUnique({ where: { id: f.senders[0].id } })).hourlySent, 1);
    } finally { await f.close(); }
  });
  await test("account interval is shared across tasks and the larger task/account interval wins", async () => {
    const f = await fixture({ contacts: 1 });
    try {
      await f.db.account.update({ where: { id: f.senders[0].id }, data: { sendInterval: 5000 } });
      const second = await f.db.task.create({ data: { userId: f.user.id, name: "second", templateId: f.template.id, accountIds: f.task.accountIds, sendInterval: 1000 } });
      await f.queue.start(f.task.id, f.user.id); await f.queue.start(second.id, f.user.id);
      await f.queue.run(f.task.id); await f.queue.run(second.id); assert.equal(f.calls.length, 1);
      f.advance(1000); await f.queue.tick(); assert.equal(f.calls.length, 1);
      f.advance(4000); await f.queue.tick(); assert.equal(f.calls.length, 2);
    } finally { await f.close(); }
  });
  await test("round-robin cursor persists and maxThreads bounds concurrent distinct accounts", async () => {
    const f = await fixture({ contacts: 4, accounts: 2 });
    try {
      await f.queue.start(f.task.id, f.user.id);
      for (let i = 0; i < 4; i++) { await f.queue.tick(); f.advance(1100); }
      assert.deepEqual(f.calls.map((c) => c.account), [f.senders[0].email, f.senders[1].email, f.senders[0].email, f.senders[1].email]);
    } finally { await f.close(); }
    let active = 0, peak = 0;
    const parallel = await fixture({ contacts: 4, accounts: 4, maxThreads: 2, transport: async () => {
      active++; peak = Math.max(peak, active); await new Promise((r) => setImmediate(r)); active--; return { success: true, status: "success", uncertain: false, smtp: { phase: "DATA", responseCode: 250, messageId: "<synthetic@example.test>", response: "250 2.0.0 accepted locally" } };
    } });
    try { await parallel.queue.start(parallel.task.id, parallel.user.id); await parallel.queue.tick(); assert.equal(parallel.calls.length, 2); assert.ok(peak <= 2); assert.equal(new Set(parallel.calls.map((c) => c.account)).size, 2); }
    finally { await parallel.close(); }
  });
  await test("scanner automatically runs scheduled tasks at due time; ordinary pending stays idle", async () => {
    const f = await fixture({ contacts: 1 });
    try {
      await f.queue.tick(); assert.equal(f.calls.length, 0);
      await f.db.task.update({ where: { id: f.task.id }, data: { status: "scheduled", scheduledAt: "2026-01-01T12:01:00.000Z", nextRunAt: new Date("2026-01-01T12:01:00.000Z") } });
      await f.queue.tick(); assert.equal(f.calls.length, 0);
      f.advance(60000); await f.queue.tick(); assert.equal(f.calls.length, 1);
    } finally { await f.close(); }
  });
  await test("invalid scheduled snapshots enter review without invoking SMTP", async () => {
    const f = await fixture({ contacts: 1 });
    try {
      await f.db.task.update({ where: { id: f.task.id }, data: { status: "scheduled", nextRunAt: new Date("2026-01-01T12:00:00Z") } });
      await f.db.template.delete({ where: { id: f.template.id } });
      await f.queue.tick();
      assert.equal((await f.current()).status, "needs_review"); assert.equal(f.calls.length, 0);
    } finally { await f.close(); }
  });
  await test("historical duplicates retain success; pending becomes unknown and is not resent", async () => {
    const f = await fixture({ contacts: 3 });
    try {
      for (const [email, status] of [["CONTACT0@example.test", "success"], ["contact0@example.test", "failed"], ["contact1@example.test", "pending"]]) {
        await f.db.sendRecord.create({ data: { userId: f.user.id, taskId: f.task.id, contactEmail: email, status } });
      }
      await f.queue.start(f.task.id, f.user.id); await f.queue.tick();
      assert.equal(f.calls.length, 1); assert.equal(f.calls[0].to, "contact2@example.test");
      const task = await f.current(); assert.equal(task.totalCount, 3); assert.equal(task.sentCount, 2); assert.equal(task.unknownCount, 1);
      assert.equal(await f.db.sendRecord.count(), 4);
    } finally { await f.close(); }
  });
  await test("ambiguous transport failures stay unknown; explicit rejection stays failed", async () => {
    for (const [result, status] of [[{ success: false, error: "socket timeout", uncertain: true, status: "unknown", smtp: { phase: "DATA", code: "ECONNRESET" } }, "unknown"], [{ success: false, uncertain: false, error: "550 rejected", status: "failed", smtp: { phase: "RCPT_TO", code: "EENVELOPE", responseCode: 550 } }, "failed"]]) {
      const f = await fixture({ contacts: 1, transport: async () => result });
      try {
        await f.queue.start(f.task.id, f.user.id); await f.queue.tick();
        const record = await f.db.sendRecord.findFirst();
        assert.equal(record.status, status); assert.equal(record.smtpCode, result.smtp.code);
        assert.equal(record.smtpPhase, result.smtp.phase); assert.equal(record.smtpResponseCode, result.smtp.responseCode || null);
        assert.equal(record.deliveryChannel, "smtp");
        f.advance(24 * 60 * 1000); await f.queue.tick(); assert.equal(f.calls.length, 1, "unknown/failed sends are never retried automatically");
      }
      finally { await f.close(); }
    }
  });
  await test("SMTP acceptance followed by persistence failure recovers as unknown without resend", async () => {
    const f = await fixture({ contacts: 1 });
    let accepted = 0, failWrite = true;
    const wrapped = new Proxy(f.db, { get(target, key) {
      if (key !== "$transaction") return Reflect.get(target, key);
      return (work, config) => target.$transaction((tx) => work(new Proxy(tx, { get(t, prop) {
        if (prop !== "sendRecord") return Reflect.get(t, prop);
        return new Proxy(t.sendRecord, { get(model, method) {
          if (method !== "updateMany") return Reflect.get(model, method);
          return (args) => { if (failWrite && args.data.status === "success") { failWrite = false; throw new Error("isolated write failure"); } return model.updateMany(args); };
        } });
      } })), config);
    } });
    const queue = createSendQueue({ db: wrapped, clock: () => new Date("2026-01-01T12:00:00Z"), resolveAttachments: async () => [], track: (html) => html,
      transport: async () => { accepted++; return { success: true, status: "success", uncertain: false, smtp: { phase: "DATA", responseCode: 250, messageId: "<synthetic@example.test>", response: "250 2.0.0 accepted locally" } }; } });
    try {
      await queue.start(f.task.id, f.user.id); await queue.run(f.task.id);
      assert.equal(accepted, 1); assert.equal((await f.db.sendRecord.findFirst()).status, "sending");
      f.advance(24 * 60 * 1000); await f.queue.tick();
      assert.equal((await f.db.sendRecord.findFirst()).status, "unknown"); assert.equal(f.calls.length, 0); assert.equal((await f.current()).status, "needs_review");
    } finally { await f.close(); }
  });
  await test("task API validates ownership and dates, returns queued state, and rejects in-flight mutations", async () => {
    const f = await fixture({ contacts: 1 });
    globalThis.__senderTestDb = f.db; globalThis.__senderTestUser = f.user; globalThis.__senderTestQueue = f.queue;
    const list = await import("../src/app/api/tasks/route.ts");
    const item = await import("../src/app/api/tasks/[id]/route.ts");
    const ctx = { params: Promise.resolve({ id: f.task.id }) };
    const body = { name: "api task", templateId: f.template.id, accountIds: f.senders.map((a) => a.id), sendInterval: 1000 };
    const request = (url, data, method = "POST") => new Request("http://localhost" + url, { method, ...(data ? { headers: { "content-type": "application/json" }, body: JSON.stringify(data) } : {}) });
    try {
      assert.equal((await list.POST(request("/api/tasks", { ...body, accountIds: ["foreign-account"] }))).status, 400);
      assert.equal((await list.POST(request("/api/tasks", { ...body, scheduledAt: "not-a-date" }))).status, 400);
      const scheduled = await list.POST(request("/api/tasks", { ...body, scheduledAt: "2026-01-01T12:01:00Z" }));
      assert.equal(scheduled.status, 201); assert.equal((await scheduled.json()).status, "draft", "saving a schedule alone must never enqueue it");
      process.env.JWT_SECRET = "synthetic-task-confirmation-secret-long-enough";
      const previewRoute = await import("../src/app/api/tasks/preview/route.ts");
      const preview = await previewRoute.POST(request("/api/tasks/preview", { ...body, name: f.task.name, taskId: f.task.id, maxThreads: f.task.maxThreads }));
      assert.equal(preview.status, 200); const { previewToken } = await preview.json();
      const started = await item.POST(request(`/api/tasks/${f.task.id}?action=start`, { previewToken }), ctx);
      assert.equal(started.status, 200); assert.equal((await started.json()).status, "queued");
      assert.equal((await item.DELETE(request(`/api/tasks/${f.task.id}`, undefined, "DELETE"), ctx)).status, 409);
      assert.equal((await item.PUT(request(`/api/tasks/${f.task.id}`, body, "PUT"), ctx)).status, 409);
      const paused = await item.POST(request(`/api/tasks/${f.task.id}?action=pause`), ctx);
      assert.equal((await paused.json()).status, "paused");
      const resumed = await item.POST(request(`/api/tasks/${f.task.id}?action=resume`), ctx);
      assert.equal((await resumed.json()).status, "queued");
    } finally { await f.close(); }
  });
  await test("a recipient blacklisted after enqueue is never dispatched", async () => {
    const f = await fixture({ contacts: 1 });
    try {
      await f.queue.start(f.task.id, f.user.id);
      await f.db.blacklist.create({ data: { userId: f.user.id, type: "email", value: "contact0@example.test" } });
      await f.queue.tick();
      assert.equal(f.calls.length, 0);
      const record = await f.db.sendRecord.findFirst();
      assert.equal(record.status, "failed");
      assert.match(record.errorMessage, /黑名单/);
    } finally { await f.close(); }
  });
  await test("SMTP receipts survive persistence and owner-scoped logs API without exposing queue payload", async () => {
    const f = await fixture({ contacts: 1 });
    // Each test has its own real database; do not reuse the tasks API's cached loader binding.
    const ts = await import("typescript");
    const vm = await import("node:vm");
    const { NextResponse } = await import("next/server.js");
    const logFilters = await import("../src/lib/log-filters.ts");
    const generated = await import("../src/generated/prisma/client.ts");
    const routeModule = { exports: {} };
    const routeSource = ts.default.transpileModule(readFileSync(join(root, "src/app/api/logs/route.ts"), "utf8"), { compilerOptions: { module: ts.default.ModuleKind.CommonJS, target: ts.default.ScriptTarget.ES2022 } }).outputText;
    vm.runInNewContext(routeSource, { exports: routeModule.exports, module: routeModule, URL, process: { env: { DATABASE_URL: "file:synthetic-only" } }, require(name) {
      if (name === "next/server") return { NextResponse };
      if (name === "@/lib/db") return { prisma: f.db };
      if (name === "@/lib/auth") return { requireAuth: async () => f.user };
      if (name === "@/lib/log-filters") return logFilters;
      if (name === "@/generated/prisma/client") return generated;
      throw new Error("Unexpected logs API dependency");
    } });
    const logs = routeModule.exports;
    try {
      await f.queue.start(f.task.id, f.user.id); await f.queue.tick();
      const record = await f.db.sendRecord.findFirst();
      assert.equal(record.status, "success"); assert.equal(record.smtpResponseCode, 250); assert.equal(record.smtpPhase, "DATA");
      assert.equal(record.smtpMessageId, "<synthetic@example.test>"); assert.equal(record.smtpResponse, "250 2.0.0 accepted locally");
      const stranger = await f.db.user.create({ data: { email: "stranger@example.test", password: "unused" } });
      const otherTask = await f.db.task.create({ data: { userId: stranger.id, name: "private" } });
      await f.db.sendRecord.create({ data: { userId: stranger.id, taskId: otherTask.id, contactEmail: "private@example.test", status: "failed", smtpCode: "PRIVATE_FOREIGN_CODE" } });
      const response = await logs.GET(new Request(`http://localhost/api/logs?taskId=${f.task.id}&pageSize=20`));
      assert.equal(response.status, 200);
      const output = await response.json();
      assert.equal(output.data.length, 1); assert.equal(output.data[0].smtpResponseCode, 250);
      assert.equal(output.data[0].smtpMessageId, record.smtpMessageId);
      assert.equal("payload" in output.data[0], false); assert.equal("variablesSnapshot" in output.data[0], false);
      assert.equal("attemptOwner" in output.data[0], false); assert.equal(JSON.stringify(output).includes("PRIVATE_FOREIGN_CODE"), false);
    } finally { await f.close(); }
  });
  await test("real SMTP adapter results flow through the queue into SQLite records and task totals", async () => {
    for (const [mode, expected] of [["accept", "success"], ["reject", "failed"], ["disconnect", "unknown"]]) {
      const peers = new Set();
      const server = createServer(socket => {
        peers.add(socket); socket.on("error", () => {}); socket.once("close", () => peers.delete(socket));
        socket.setEncoding("utf8"); socket.write("220 synthetic.test ESMTP\r\n");
        let buffer = "", data = false;
        socket.on("data", chunk => {
          buffer += chunk; let end;
          while ((end = buffer.indexOf("\r\n")) >= 0) {
            const line = buffer.slice(0, end); buffer = buffer.slice(end + 2);
            if (data) { if (line === ".") { data = false; if (mode === "disconnect") socket.destroy(); else socket.write("250 2.0.0 accepted locally\r\n"); } }
            else if (/^(EHLO|HELO)/.test(line)) socket.write("250-synthetic.test\r\n250 AUTH PLAIN\r\n");
            else if (/^AUTH /.test(line)) socket.write("235 authenticated\r\n");
            else if (/^MAIL FROM:/.test(line)) socket.write("250 sender ok\r\n");
            else if (/^RCPT TO:/.test(line)) socket.write(mode === "reject" ? "550 5.1.1 no such mailbox\r\n" : "250 recipient ok\r\n");
            else if (line === "DATA") { data = true; socket.write("354 send message\r\n"); }
            else if (line === "QUIT") socket.end("221 bye\r\n");
          }
        });
      });
      server.listen(0, "127.0.0.1"); await once(server, "listening");
      const f = await fixture({ contacts: 1 });
      try {
        await f.db.account.update({ where: { id: f.senders[0].id }, data: { host: "127.0.0.1", port: server.address().port, secure: false } });
        const queue = createSendQueue({ db: f.db, clock: () => new Date("2026-01-01T12:00:00Z"), resolveAttachments: async () => [], track: html => html, transport: sendEmail });
        await queue.start(f.task.id, f.user.id); await queue.tick();
        const record = await f.db.sendRecord.findFirst(); const task = await f.current();
        assert.equal(record.status, expected); assert.equal(record.deliveryChannel, "smtp");
        assert.equal(record.smtpPhase, mode === "reject" ? "RCPT_TO" : "DATA");
        assert.equal(record.smtpResponseCode, mode === "accept" ? 250 : mode === "reject" ? 550 : null);
        assert.equal(task.sentCount, expected === "success" ? 1 : 0); assert.equal(task.failCount, expected === "failed" ? 1 : 0);
        assert.equal(task.unknownCount, expected === "unknown" ? 1 : 0);
        if (mode === "accept") assert.match(record.smtpMessageId, /^<[^>]+>$/);
        if (mode === "reject") assert.ok(record.smtpResponse.includes("5.1.1"));
      } finally {
        for (const socket of peers) socket.destroy(); await new Promise(resolve => server.close(resolve)); await f.close();
      }
    }
  });
  await test("a boolean success without a verified receipt is unknown, never a false success", async () => {
    const f = await fixture({ contacts: 1, transport: async () => ({ success: true }) });
    try {
      await f.queue.start(f.task.id, f.user.id); await f.queue.tick();
      const record = await f.db.sendRecord.findFirst(); assert.equal(record.status, "unknown");
      assert.equal(record.smtpCode, "TRANSPORT_UNEXPECTED"); assert.equal((await f.current()).sentCount, 0);
    } finally { await f.close(); }
  });
  await test("preflight failure remains distinct from SMTP failure and preserves diagnostic reason", async () => {
    const f = await fixture({ contacts: 1 });
    const queue = createSendQueue({ db: f.db, clock: () => new Date("2026-01-01T12:00:00Z"), resolveAttachments: async () => { throw new Error("private missing path"); }, track: html => html, transport: async () => { throw new Error("SMTP must not be invoked"); } });
    try {
      await queue.start(f.task.id, f.user.id); await queue.tick();
      const record = await f.db.sendRecord.findFirst();
      assert.equal(record.status, "failed"); assert.equal(record.deliveryChannel, "preflight");
      assert.equal(record.smtpPhase, "PREFLIGHT"); assert.equal(record.smtpCode, "PREFLIGHT_FAILED");
      assert.equal(record.smtpResponseCode, null); assert.equal(record.errorMessage.includes("private"), false);
    } finally { await f.close(); }
  });
  await test("template standard/legacy variables render identically in subject, HTML and plain snapshot without changing CSS", async () => {
    const f = await fixture({ contacts: 1 });
    try {
      const html = '<style>p::after{content:"{name}"}</style><p>{{name}} {email} {{customer}}</p><a href={{actionUrl}}>link</a><img alt={{name}}>';
      await f.db.template.update({ where: { id: f.template.id }, data: { subject: "您好 {{name}} {email}", htmlContent: html, textContent: "{{name}} / {email} / {{customer}} / {{unknown}}" } });
      const recipient = await f.db.contact.findFirst();
      await f.db.contact.update({ where: { id: recipient.id }, data: { name: '甲 <b>乙</b> " onerror=alert(1)', customer: "示例客户", variables: JSON.stringify({ actionUrl: "javascript:alert(1)" }) } });
      await f.queue.start(f.task.id, f.user.id);
      const record = await f.db.sendRecord.findFirst(); const payload = JSON.parse(record.payload);
      assert.equal(payload.subject, '您好 甲 <b>乙</b> " onerror=alert(1) contact0@example.test');
      assert.ok(payload.html.includes('content:"{name}"'));
      assert.ok(payload.html.includes("甲 &lt;b&gt;乙&lt;/b&gt; &quot; onerror=alert(1)"));
      assert.ok(payload.html.includes('href="#"'));
      assert.ok(payload.html.includes("示例客户")); assert.ok(payload.text.includes("{{unknown}}"));
      assert.equal(payload.html.includes("{{name}}"), false);
      const originalSnapshot = record.payload;
      await f.db.template.update({ where: { id: f.template.id }, data: { htmlContent: "changed after enqueue" } });
      await f.queue.tick();
      assert.equal((await f.db.sendRecord.findFirst()).payload, originalSnapshot, "editing templates must not change an existing frozen send snapshot");
    } finally { await f.close(); }
  });
  await test("custom contact fields populate subject, HTML and plain frozen content without using preview samples", async () => {
    const f = await fixture({ contacts: 1 });
    try {
      // Bind this route to the current real fixture rather than the ESM loader's earlier cached db export.
      const ts = await import("typescript"), vm = await import("node:vm");
      const { NextResponse } = await import("next/server.js");
      const contactVariables = await import("../src/lib/contact-variables.ts");
      const contactInput = await import("../src/lib/contact-input.ts");
      const routeModule = { exports: {} };
      const source = ts.default.transpileModule(readFileSync(join(root, "src/app/api/contacts/[id]/route.ts"), "utf8"), { compilerOptions: { module: ts.default.ModuleKind.CommonJS, target: ts.default.ScriptTarget.ES2022 } }).outputText;
      vm.runInNewContext(source, { exports: routeModule.exports, module: routeModule, require(name) {
        if (name === "next/server") return { NextResponse };
        if (name === "@/lib/db") return { prisma: f.db };
        if (name === "@/lib/auth") return { requireAuth: async () => f.user };
        if (name === "@/lib/contact-variables") return contactVariables;
        if (name === "@/lib/contact-input") return contactInput;
        throw new Error("Unexpected contact API dependency");
      } });
      const contactsApi = routeModule.exports;
      const recipient = await f.db.contact.findFirst();
      const variables = { 职位: "采购负责人", productName: "项目资料", count: 7, active: true };
      const response = await contactsApi.PUT(new Request("http://localhost", { method: "PUT", body: JSON.stringify({ variables }) }), { params: Promise.resolve({ id: recipient.id }) });
      assert.equal(response.status, 200);
      await f.db.template.update({ where: { id: f.template.id }, data: { subject: "致 {{职位}}：{{productName}}", htmlContent: "<p>{{职位}}，您好。{{productName}} / {{count}} / {{active}}</p>", textContent: "{{职位}}：{{productName}} / {{count}} / {{active}}" } });
      await f.queue.start(f.task.id, f.user.id);
      const record = await f.db.sendRecord.findFirst(), payload = JSON.parse(record.payload);
      assert.equal(payload.subject, "致 采购负责人：项目资料");
      assert.equal(payload.html, "<p>采购负责人，您好。项目资料 / 7 / true</p>");
      assert.equal(payload.text, "采购负责人：项目资料 / 7 / true");
      assert.equal(JSON.parse(record.variablesSnapshot).职位, "采购负责人");
      assert.equal(f.calls.length, 0, "snapshot creation does not send mail");
      await f.db.contact.update({ where: { id: recipient.id }, data: { variables: JSON.stringify({ 职位: "修改后的职位" }) } });
      assert.equal((await f.db.sendRecord.findFirst()).payload, record.payload, "contact edits cannot mutate existing frozen content");
    } finally { await f.close(); }
  });
  await test("confirmed workflow keeps drafts inert, rejects changed content and freezes the confirmed recipient plan", async () => {
    const f = await fixture({ contacts: 2 });
    process.env.JWT_SECRET = "synthetic-confirm-workflow-key-long-enough";
    const { prepareTaskPreview } = await import("../src/lib/task-preflight.ts");
    const { persistTaskWorkflow } = await import("../src/lib/task-workflow.ts");
    const input = { name: "confirmed", templateId: f.template.id, accountIds: [f.senders[0].id], sendInterval: 1500, maxThreads: 1, scheduledAt: "2099-01-01T12:00:00.000Z" };
    try {
      const draft = await f.db.$transaction(tx => persistTaskWorkflow(tx, f.user.id, input));
      assert.equal(draft.status, "draft"); assert.equal(draft.nextRunAt, null); assert.equal(draft.snapshotAt, null);
      assert.equal(await f.db.sendRecord.count({ where: { taskId: draft.id } }), 0);
      const retryInput = { ...input, requestId: "synthetic-retry-123456789" };
      const once = await f.db.$transaction(tx => persistTaskWorkflow(tx, f.user.id, retryInput));
      const twice = await f.db.$transaction(tx => persistTaskWorkflow(tx, f.user.id, retryInput));
      assert.equal(once.id, twice.id);
      await assert.rejects(f.db.$transaction(tx => persistTaskWorkflow(tx, f.user.id, { ...retryInput, name: "different" })), /已保存|复用/);
      await f.db.setting.create({ data: { userId: f.user.id, data: JSON.stringify({ spamWords: ["sYnThEtIc-CuStOm-ChEcK"] }) } });
      await f.db.template.update({ where: { id: f.template.id }, data: { htmlContent: "<p>synthetic-custom-check</p>" } });
      const preview = await f.db.$transaction(tx => prepareTaskPreview(tx, f.user.id, input, draft));
      assert.ok(preview.response.checks.some(check => check.code === "CUSTOM_WORD_MATCH" && check.severity === "warning"));
      assert.equal(preview.response.summary.eligible, 2); assert.equal("score" in preview.response, false);
      assert.equal(f.calls.length, 0);
      await f.db.template.update({ where: { id: f.template.id }, data: { subject: "CHANGED {{name}}" } });
      await assert.rejects(f.db.$transaction(tx => persistTaskWorkflow(tx, f.user.id, { ...input, intent: "schedule", previewToken: preview.response.previewToken }, draft)), /变化|过期/);
      assert.equal((await f.db.task.findUnique({ where: { id: draft.id } })).status, "draft");
      const next = await f.db.$transaction(tx => prepareTaskPreview(tx, f.user.id, input, draft));
      const scheduled = await f.db.$transaction(tx => persistTaskWorkflow(tx, f.user.id, { ...input, intent: "schedule", previewToken: next.response.previewToken }, draft));
      assert.equal(scheduled.status, "scheduled"); assert.ok(scheduled.snapshotAt);
      const records = await f.db.sendRecord.findMany({ where: { taskId: draft.id } }); assert.equal(records.length, 2);
      assert.ok(records.every(row => JSON.parse(row.payload).subject.startsWith("CHANGED"))); assert.equal(f.calls.length, 0);
      await f.db.template.update({ where: { id: f.template.id }, data: { subject: "LATER" } });
      assert.deepEqual((await f.db.sendRecord.findMany({ where: { taskId: draft.id } })).map(row => row.payload), records.map(row => row.payload));
    } finally { await f.close(); }
  });
  await test("strict task validation rejects unsafe threads, intervals, strategy and unzoned dates", () => {
    const base = { name: "test", templateId: "template", accountIds: ["a"] };
    for (const invalid of [{ maxThreads: 6 }, { maxThreads: 1.5 }, { sendInterval: 999 }, { strategy: "random" }, { scheduledAt: "bad" }, { scheduledAt: "2026-02-30T12:00:00Z" }, { scheduledAt: "2026-01-01T12:00" }]) assert.throws(() => parseTaskInput({ ...base, ...invalid }));
    assert.equal(parseTaskInput({ ...base, scheduledAt: "2026-01-01T20:00:00+08:00" }).scheduledAt, "2026-01-01T12:00:00.000Z");
  });
} finally {
  if (process.env.SENDER_TEST_KEEP_FIXTURES === "1") console.log(`Synthetic sender fixtures retained at ${temp}`);
  else rmSync(temp, { recursive: true, force: true });
}
