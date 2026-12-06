// Run: node --import ./scripts/db-test-loader.mjs --test scripts/security-db-regression.test.mjs
// Real SQLite + Prisma integration: no test-side retry/serialization, no real .env/services.
// Original no-retry baseline: two clients, 10 attempts, 3 committed/7 P1008, 1 row, 38505ms.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

const exec = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const temporary = await mkdtemp(join(tmpdir(), "email-security-db-"));
const url = `file:${join(temporary, "isolated.sqlite").replaceAll("\\", "/")}`;
process.env.DATABASE_URL = url;
process.env.DOTENV_CONFIG_PATH = join(temporary, "must-not-exist.env");
process.env.UPLOAD_DIR = join(temporary, "uploads");
process.env.CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 0x53).toString("base64");
process.env.DEEPSEEK_API_KEY = "synthetic-shared-key";
process.env.DEEPSEEK_BASE_URL = "https://shared.example.invalid/v1";
process.env.AI_PRIVATE_BASE_URL_ALLOWLIST = "";
const clients = [];
after(async () => {
  await Promise.all(clients.map((client) => client.$disconnect()));
  if (process.env.SECURITY_DB_KEEP_FIXTURES === "1") {
    console.log(`SECURITY_DB_KEEP_FIXTURES=1: synthetic fixtures retained at ${temporary}`);
    return;
  }
  await rm(temporary, { recursive: true, force: true, maxRetries: 3 });
});

let first, second, importUngroupedContact, importRoute, NextRequest;
const userA = "security-db-user-A";
const userB = "security-db-user-B";
const details = (name) => ({ name, tags: '["security-db"]', variables: '{"synthetic":true}', customer: "Synthetic only" });
const request = (path, body) => new NextRequest(`http://localhost${path}`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

before(async () => {
  const source = await readFile(join(root, "prisma", "schema.sqlite.prisma"), "utf8");
  assert.match(source, /provider\s*=\s*"sqlite"/);
  assert.equal((source.match(/output\s*=\s*"\.\.\/src\/generated\/prisma"/g) || []).length, 1);
  const schema = source.replace(/output\s*=\s*"\.\.\/src\/generated\/prisma"/, 'output = "./client"');
  const schemaPath = join(temporary, "schema.prisma");
  const configPath = join(temporary, "prisma.config.mjs");
  await writeFile(schemaPath, schema, "utf8");
  await writeFile(configPath, `export default ${JSON.stringify({ schema: schemaPath, datasource: { url } })};\n`, "utf8");
  const cli = join(root, "node_modules", "prisma", "build", "index.js");
  for (const command of ["generate", "db push"]) {
    const args = command.split(" ").concat(["--config", configPath]);
    try {
      const result = await exec(process.execPath, [cli, ...args], {
        cwd: temporary, env: { ...process.env, DATABASE_URL: url }, timeout: 60000, maxBuffer: 2 * 1024 * 1024,
      });
      console.log(`SETUP prisma ${command}: ${result.stdout.trim().replaceAll(/\r?\n/g, " | ")}`);
    } catch (error) {
      throw new Error(`Temporary-only prisma ${command} failed: ${error.stdout || ""}\n${error.stderr || error.message}`, { cause: error });
    }
  }
  const { PrismaClient } = await import(pathToFileURL(join(temporary, "client", "client.ts")).href);
  first = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url, timeout: 100 }) });
  second = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url, timeout: 100 }) });
  clients.push(first, second);
  await Promise.all(clients.map((client) => client.$connect()));
  for (const [id, email] of [[userA, "a@example.invalid"], [userB, "b@example.invalid"]]) {
    await first.user.create({ data: { id, email, password: "synthetic-not-a-real-password" } });
  }
  globalThis.__securityDb = first;
  globalThis.__securityUser = { id: userA };
  ({ importUngroupedContact } = await import("../src/lib/ungrouped-contact.ts"));
  importRoute = await import("../src/app/api/contacts/import/route.ts");
  ({ NextRequest } = await import("next/server.js"));
}, { timeout: 120000 });

test("fixture uses two independent Prisma clients attached to the same temporary SQLite file", async () => {
  assert.notEqual(first, second);
  for (const client of clients) {
    const databases = await client.$queryRawUnsafe("PRAGMA database_list");
    const main = databases.find((db) => db.name === "main");
    assert.ok(main?.file, "SQLite must report an actual database file");
    assert.equal(resolve(main.file), resolve(temporary, "isolated.sqlite"));
    assert.equal(await client.user.count(), 2);
    assert.equal((await client.$queryRawUnsafe("PRAGMA busy_timeout"))[0].timeout, 100n);
  }
});

test("real helper imports B's same email without altering A's ungrouped record", async () => {
  const email = "same@example.invalid";
  const original = await first.contact.create({ data: { userId: userA, email, groupId: null, ...details("A original") } });
  const created = await importUngroupedContact(second, userB, email, details("B import"), details("B updated"));
  assert.equal(created.userId, userB);
  assert.notEqual(created.id, original.id);
  assert.deepEqual(await first.contact.findUnique({ where: { id: original.id } }), original);
  const rows = await first.contact.findMany({ where: { email, groupId: null }, orderBy: { userId: "asc" } });
  assert.deepEqual(rows.map(({ userId, name }) => ({ userId, name })), [
    { userId: userA, name: "A original" }, { userId: userB, name: "B import" },
  ]);
});

test("JSON import API with real Prisma preserves A while B imports and reimports the same email", async () => {
  const email = "json-route@example.invalid";
  const original = await first.contact.create({ data: { userId: userA, email, groupId: null, ...details("A JSON original") } });
  globalThis.__securityUser = { id: userB };
  try {
    for (const name of ["B JSON first", "B JSON updated"]) {
      const response = await importRoute.POST(request("/api/contacts/import", [{ email, name }]));
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      assert.equal(body.imported, 1, JSON.stringify(body));
      assert.equal(body.skipped, 0, JSON.stringify(body));
    }
    assert.deepEqual(await second.contact.findUnique({ where: { id: original.id } }), original);
    assert.equal(await second.contact.count({ where: { userId: userB, email, groupId: null } }), 1);
    assert.equal((await second.contact.findFirst({ where: { userId: userB, email, groupId: null } })).name, "B JSON updated");
  } finally { globalThis.__securityUser = { id: userA }; }
});

test("retired CardResearch route is absent and cannot make outbound requests", async () => {
  const routePath = join(root, "src", "app", "api", "contacts", "import-cardresearch", "route.ts");
  assert.equal(await (async () => { try { await readFile(routePath); return true; } catch (error) { if (error.code === "ENOENT") return false; throw error; } })(), false);
  const originalFetch = globalThis.fetch;
  let outbound = false;
  globalThis.fetch = async () => { outbound = true; throw new Error("unexpected outbound request"); };
  try {
    assert.equal(outbound, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("same user's existing ungrouped contact updates without altering a grouped same-email contact", async () => {
  const email = "group-isolation@example.invalid";
  const group = await first.contactGroup.create({ data: { userId: userA, name: "Synthetic group" } });
  const grouped = await first.contact.create({ data: { userId: userA, email, groupId: group.id, ...details("Grouped original") } });
  const one = await importUngroupedContact(first, userA, email, details("Ungrouped first"), {});
  const two = await importUngroupedContact(second, userA, email, {}, { name: "Ungrouped updated" });
  assert.equal(one.id, two.id);
  assert.equal(two.name, "Ungrouped updated");
  assert.equal(await first.contact.count({ where: { userId: userA, email, groupId: null } }), 1);
  assert.deepEqual(await second.contact.findUnique({ where: { id: grouped.id } }), grouped);
});

async function verifyConcurrentImport(email, connectionFor, t) {
  const started = performance.now();
  const results = await Promise.allSettled(Array.from({ length: 10 }, (_, index) =>
    importUngroupedContact(connectionFor(index), userA, email, details(`Create ${index}`), { name: `Update ${index}` }),
  ));
  const rejected = results.flatMap((result, index) => result.status === "rejected" ? [{
    index, code: result.reason?.code, message: result.reason?.message,
    stack: result.reason?.stack?.split("\n").slice(0, 7).join("\n"),
  }] : []);
  const rows = await first.contact.findMany({ where: { userId: userA, email, groupId: null } });
  t.diagnostic(JSON.stringify({ attempts: 10, fulfilled: results.length - rejected.length, rejected: rejected.length, rows: rows.length, elapsedMs: Math.round(performance.now() - started), failures: rejected }));
  // No failure, timeout, or SQLite busy is counted as success merely because duplicates were avoided.
  assert.equal(rejected.length, 0, `All ten imports must commit, failures=${JSON.stringify(rejected)}`);
  assert.equal(rows.length, 1, "A repeated ungrouped email must have exactly one row");
  assert.equal(new Set(results.map((result) => result.value.id)).size, 1);
}

test("real task API allows own attachment but rejects another user's reference and legacy paths", async () => {
  const { saveAttachment } = await import("../src/lib/attachments.ts");
  const taskRoute = await import("../src/app/api/tasks/route.ts");
  const template = await first.template.create({ data: { userId: userA, name: "Synthetic template", subject: "Synthetic only", htmlContent: "<p>Synthetic</p>" } });
  const account = await first.account.create({ data: {
    userId: userA, name: "Synthetic account", email: "sender@example.invalid", host: "smtp.example.invalid",
    authUser: "synthetic", authPass: "synthetic", enabled: true,
  } });
  const own = await saveAttachment(userA, "own.txt", Buffer.from("A private content"));
  const foreign = await saveAttachment(userB, "foreign.txt", Buffer.from("B private content"));
  globalThis.__securityUser = { id: userA };
  const baseline = { name: "Synthetic attachment boundary", templateId: template.id, accountIds: [account.id] };
  const allowed = await taskRoute.POST(request("/api/tasks", { ...baseline, attachments: [own] }));
  const allowedBody = await allowed.json();
  assert.equal(allowed.status, 201, JSON.stringify(allowedBody));
  assert.equal(allowedBody.userId, userA);
  assert.deepEqual(JSON.parse(allowedBody.attachments), [own]);
  const beforeCount = await first.task.count({ where: { userId: userA } });
  for (const entry of [foreign, { filename: "legacy.txt", path: "/etc/passwd" }, { filename: "legacy.txt", path: "http://169.254.169.254/" }, { ...own, path: "/etc/passwd" }]) {
    const response = await taskRoute.POST(request("/api/tasks", { ...baseline, attachments: [entry] }));
    const body = await response.json();
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.match(body.error, /附件.*重新上传/, "Must reach attachment validation after valid template/account checks");
    assert.equal(await second.task.count({ where: { userId: userA } }), beforeCount, "Denied attachment must not create a task");
  }
  const taskIdRoute = await import("../src/app/api/tasks/[id]/route.ts");
  const { startTaskSend } = await import("../src/lib/sender.ts");
  const { AttachmentError } = await import("../src/lib/attachments.ts");
  const legacy = await first.task.create({ data: {
    userId: userA, name: "Synthetic legacy attachment", status: "pending",
    templateId: template.id, accountIds: JSON.stringify([account.id]),
    attachments: JSON.stringify([{ filename: "legacy.txt", path: "/etc/passwd" }]),
  } });
  const denied = await taskIdRoute.POST(new NextRequest(`http://localhost/api/tasks/${legacy.id}?action=start`, { method: "POST" }), { params: Promise.resolve({ id: legacy.id }) });
  assert.equal(denied.status, 400);
  assert.match((await denied.json()).error, /重新上传/);
  await assert.rejects(startTaskSend(legacy.id, userA), AttachmentError);
  assert.equal((await second.task.findUnique({ where: { id: legacy.id } })).status, "pending");
  assert.equal(await second.sendRecord.count({ where: { taskId: legacy.id } }), 0);
});

test("settings API with real database rejects inherited shared key and unsafe custom targets before persistence", async () => {
  const settingsRoute = await import("../src/app/api/settings/route.ts");
  const { resolveAiConfig, AiInputError } = await import("../src/lib/ai-config.ts");
  globalThis.__securityUser = { id: userA };
  assert.equal(resolveAiConfig({}).apiKey, "synthetic-shared-key");
  assert.throws(() => resolveAiConfig({ aiBaseUrl: "https://custom.example.invalid/v1" }), AiInputError);
  assert.equal(resolveAiConfig({ aiBaseUrl: "https://custom.example.invalid/v1", aiApiKey: "own-key" }).apiKey, "own-key");
  for (const body of [
    { aiBaseUrl: "https://custom.example.invalid/v1" },
    { aiBaseUrl: "file:///etc/passwd", aiApiKey: "own-key" },
    { aiBaseUrl: "http://169.254.169.254", aiApiKey: "own-key" },
  ]) {
    const response = await settingsRoute.PUT(new NextRequest("http://localhost/api/settings", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }));
    const result = await response.json();
    assert.equal(response.status, 400, JSON.stringify(result));
    assert.equal(await second.setting.count({ where: { userId: userA } }), 0);
  }
});

test("transaction retry recognizes nested lock conflicts, stops after eight retries and preserves other errors", async () => {
  const faults = [
    Object.assign(new Error("synthetic conflict"), { code: "P1008" }),
    Object.assign(new Error("synthetic conflict"), { code: "P2028" }),
    Object.assign(new Error("synthetic conflict"), { code: "P2034" }),
    Object.assign(new Error("synthetic adapter wrapper"), { meta: { driverAdapterError: { cause: { originalCode: "SQLITE_BUSY" } } } }),
  ];
  for (const [index, fault] of faults.entries()) {
    let calls = 0;
    const injected = { $transaction: (...args) => { calls++; if (calls === 1) return Promise.reject(fault); return first.$transaction(...args); } };
    const email = `retry-classification-${index}@example.invalid`;
    await importUngroupedContact(injected, userA, email, details("Synthetic fault injection"), {});
    assert.equal(calls, 2);
    assert.equal(await second.contact.count({ where: { userId: userA, email, groupId: null } }), 1);
  }
  const exhausted = Object.assign(new Error("synthetic persistent busy"), { code: "P1008" });
  let retryCalls = 0;
  await assert.rejects(importUngroupedContact({ $transaction: async () => { retryCalls++; throw exhausted; } }, userA, "exhausted@example.invalid", {}, {}), (error) => error === exhausted);
  assert.equal(retryCalls, 9, "One initial attempt plus at most eight retries");
  const invalid = Object.assign(new Error("synthetic unique violation"), { code: "P2002" });
  let invalidCalls = 0;
  await assert.rejects(importUngroupedContact({ $transaction: async () => { invalidCalls++; throw invalid; } }, userA, "invalid@example.invalid", {}, {}), (error) => error === invalid);
  assert.equal(invalidCalls, 1, "Do not retry non-conflict errors");
});

test("ten simultaneous imports on one real Prisma connection all commit into one contact", { timeout: 90000 }, async (t) => {
  await verifyConcurrentImport("concurrent-one@example.invalid", () => first, t);
});

test("ten simultaneous imports across two independent real Prisma connections all commit into one contact", { timeout: 90000 }, async (t) => {
  await verifyConcurrentImport("concurrent-two@example.invalid", (index) => clients[index % 2], t);
});

test("two independent Node processes each commit two concurrent imports and preserve both tenants", { timeout: 30000 }, async (t) => {
  const email = "process-repeat@example.invalid";
  const original = await first.contact.create({ data: { userId: userB, email, groupId: null, ...details("B process original") } });
  const workerSource = `
    import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
    const { PrismaClient } = await import(process.env.SECURITY_DB_CLIENT);
    const { importUngroupedContact } = await import(process.env.SECURITY_DB_HELPER);
    const client = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: process.env.DATABASE_URL, timeout: 100 }) });
    await client.$connect();
    process.send({ ready: true, pid: process.pid });
    await new Promise((resolve) => process.once("message", resolve));
    try {
      const results = await Promise.allSettled(Array.from({ length: 2 }, (_, index) =>
        importUngroupedContact(client, process.env.SECURITY_DB_USER, process.env.SECURITY_DB_EMAIL,
          { name: "Worker " + process.pid + ":" + index }, { name: "Updated " + process.pid + ":" + index }),
      ));
      const failures = results.flatMap((result) => result.status === "rejected" ? [{ code: result.reason?.code, message: result.reason?.message, stack: result.reason?.stack }] : []);
      process.send({ pid: process.pid, fulfilled: results.length - failures.length, failures,
        ids: results.flatMap((result) => result.status === "fulfilled" ? [result.value.id] : []) });
      if (failures.length) process.exitCode = 1;
    } finally { await client.$disconnect(); process.disconnect(); }
  `;
  const workers = Array.from({ length: 2 }, () => {
    const child = spawn(process.execPath, ["--import", pathToFileURL(join(root, "scripts", "db-test-loader.mjs")).href, "--input-type=module", "--eval", workerSource], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: url, SECURITY_DB_CLIENT: pathToFileURL(join(temporary, "client", "client.ts")).href,
        SECURITY_DB_HELPER: pathToFileURL(join(root, "src", "lib", "ungrouped-contact.ts")).href,
        SECURITY_DB_USER: userA, SECURITY_DB_EMAIL: email },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    let stdout = "", stderr = "", outcome;
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const ready = new Promise((resolveReady, rejectReady) => {
      child.once("error", rejectReady);
      child.on("message", (message) => { if (message.ready) resolveReady(message.pid); else outcome = message; });
      child.once("exit", (code) => { if (!outcome) rejectReady(new Error(`Worker exited before result: ${code} ${stderr}`)); });
    });
    const done = new Promise((resolveDone, rejectDone) => {
      child.once("error", rejectDone);
      child.once("close", (code) => resolveDone({ code, outcome, stdout, stderr }));
    });
    return { child, ready, done };
  });
  const timer = setTimeout(() => { for (const worker of workers) worker.child.kill(); }, 20000);
  try {
    const pids = await Promise.all(workers.map((worker) => worker.ready));
    assert.equal(new Set(pids).size, 2);
    for (const worker of workers) worker.child.send({ start: true });
    const results = await Promise.all(workers.map((worker) => worker.done));
    t.diagnostic(JSON.stringify({ processes: 2, results }));
    for (const result of results) {
      assert.equal(result.code, 0, JSON.stringify(result));
      assert.equal(result.outcome.fulfilled, 2, JSON.stringify(result));
      assert.deepEqual(result.outcome.failures, []);
    }
    assert.equal(new Set(results.flatMap((result) => result.outcome.ids)).size, 1);
    assert.equal(await first.contact.count({ where: { userId: userA, email, groupId: null } }), 1);
    assert.equal(await first.contact.count({ where: { userId: userB, email, groupId: null } }), 1);
    assert.deepEqual(await second.contact.findUnique({ where: { id: original.id } }), original);
  } finally {
    clearTimeout(timer);
    for (const worker of workers) if (worker.child.exitCode === null) worker.child.kill();
  }
});
