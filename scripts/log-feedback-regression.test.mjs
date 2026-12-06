// Run: node --import ./scripts/db-test-loader.mjs --test scripts/log-feedback-regression.test.mjs
// Uses a temporary SQLite database generated from the real schema; never loads .env or production services.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

const exec = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const temporary = await mkdtemp(join(tmpdir(), "email-security-db-log-feedback-"));
const url = `file:${join(temporary, "isolated.sqlite").replaceAll("\\", "/")}`;
process.env.DATABASE_URL = url;
process.env.DOTENV_CONFIG_PATH = join(temporary, "must-not-exist.env");
const owner = "log-filter-owner";
const foreignOwner = "log-filter-foreign";
const tasks = ["log-task-main", "log-task-foreign"];
let prisma, NextRequest, logs;
const { canClearBatchInput, runSequentialMutations } = await import("../src/lib/blacklist-operations.ts");
const { escapeLogSearchPattern } = await import("../src/lib/log-filters.ts");

const request = (path) => new NextRequest(`http://localhost${path}`);

after(async () => {
  await prisma?.$disconnect();
  if (process.env.LOG_FEEDBACK_KEEP_FIXTURES === "1") console.log(`Synthetic fixtures retained: ${temporary}`);
  else await rm(temporary, { recursive: true, force: true, maxRetries: 3 });
});

before(async () => {
  const source = await readFile(join(root, "prisma", "schema.sqlite.prisma"), "utf8");
  assert.match(source, /provider\s*=\s*"sqlite"/);
  const schema = source.replace(/output\s*=\s*"\.\.\/src\/generated\/prisma"/, 'output = "./client"');
  const schemaPath = join(temporary, "schema.prisma");
  const configPath = join(temporary, "prisma.config.mjs");
  await writeFile(schemaPath, schema, "utf8");
  await writeFile(configPath, `export default ${JSON.stringify({ schema: schemaPath, datasource: { url } })};\n`, "utf8");
  const cli = join(root, "node_modules", "prisma", "build", "index.js");
  for (const command of [["generate"], ["db", "push"]]) await exec(process.execPath, [cli, ...command, "--config", configPath], { cwd: temporary, env: process.env, timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
  const { PrismaClient } = await import(pathToFileURL(join(temporary, "client", "client.ts")).href);
  prisma = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url, timeout: 100 }) });
  await prisma.$connect();
  await prisma.user.createMany({ data: [
    { id: owner, email: "log-owner@example.invalid", password: "synthetic" },
    { id: foreignOwner, email: "log-foreign@example.invalid", password: "synthetic" },
  ] });
  await prisma.task.createMany({ data: [
    { id: tasks[0], userId: owner, name: "Synthetic log task" },
    { id: tasks[1], userId: foreignOwner, name: "Foreign synthetic task" },
  ] });
  await prisma.sendRecord.createMany({ data: [
    { id: "log-boundary-before", userId: owner, taskId: tasks[0], contactEmail: "before@example.invalid", contactName: "Before", status: "failed", sentAt: new Date("2026-01-01T15:59:59.999Z") },
    { id: "log-boundary-start", userId: owner, taskId: tasks[0], contactEmail: "match-one@example.invalid", contactName: "Global Needle", status: "unknown", smtpMessageId: "<page-2-needle>", sentAt: new Date("2026-01-01T16:00:00.000Z") },
    { id: "log-page-two-match", userId: owner, taskId: tasks[0], contactEmail: "match-two@example.invalid", contactName: "Other", status: "success", errorMessage: "Needle located in stored error", sentAt: new Date("2026-01-02T10:00:00.000Z") },
    { id: "log-boundary-end", userId: owner, taskId: tasks[0], contactEmail: "after@example.invalid", contactName: "End", status: "failed", sentAt: new Date("2026-01-02T16:00:00.000Z") },
    { id: "log-queued", userId: owner, taskId: tasks[0], contactEmail: "queued@example.invalid", status: "queued", sentAt: new Date("2026-01-02T11:00:00.000Z") },
    { id: "log-sending", userId: owner, taskId: tasks[0], contactEmail: "sending@example.invalid", status: "sending", sentAt: new Date("2026-01-02T11:01:00.000Z") },
    { id: "log-pending", userId: owner, taskId: tasks[0], contactEmail: "pending@example.invalid", status: "pending", sentAt: new Date("2026-01-02T11:02:00.000Z") },
    { id: "log-foreign", userId: foreignOwner, taskId: tasks[1], contactEmail: "foreign@example.invalid", contactName: "Needle", status: "failed", sentAt: new Date("2026-01-02T10:00:00.000Z") },
    { id: "log-wildcard-literal", userId: owner, taskId: tasks[0], contactEmail: "user%_literal@example.invalid", status: "failed", sentAt: new Date("2026-01-03T10:00:00.000Z") },
  ] });
  globalThis.__securityDb = prisma;
  globalThis.__securityUser = { id: owner };
  ({ NextRequest } = await import("next/server.js"));
  logs = await import("../src/app/api/logs/route.ts");
}, { timeout: 120000 });

test("blacklist sequential mutations distinguish HTTP failure, unknown, and stopped items", async () => {
  const calls = [];
  const result = await runSequentialMutations(["ok", "bad", "server-error", "uncertain", "not-run"], async (item) => {
    calls.push(item);
    if (item === "uncertain") throw new TypeError("synthetic network timeout");
    return new Response(null, { status: item === "ok" ? 201 : item === "bad" ? 422 : item === "server-error" ? 500 : 200 });
  }, () => calls.length >= 4);
  assert.deepEqual(result.outcomes, [
    { item: "ok", status: "success" },
    { item: "bad", status: "failed" },
    { item: "server-error", status: "unknown" },
    { item: "uncertain", status: "unknown" },
    { item: "not-run", status: "not-sent" },
  ]);
  assert.deepEqual(calls, ["ok", "bad", "server-error", "uncertain"]);
  assert.equal(result.stopped, true);
  assert.equal(canClearBatchInput(result.outcomes, result.stopped), false);
  assert.equal(canClearBatchInput(result.outcomes.slice(0, 3), false), false);
  assert.equal(canClearBatchInput([{ item: "done", status: "success" }], false), true);
});

test("server-side search returns stable matching totals across pages and is owner scoped", async () => {
  globalThis.__securityUser = { id: owner };
  const first = await logs.GET(request("/api/logs?search=needle&page=1&pageSize=1"));
  const firstBody = await first.json();
  assert.equal(first.status, 200);
  assert.equal(firstBody.total, 2);
  assert.equal(firstBody.totalPages, 2);
  assert.equal(firstBody.data.length, 1);
  const second = await logs.GET(request("/api/logs?search=Needle&page=2&pageSize=1"));
  const secondBody = await second.json();
  assert.equal(secondBody.total, 2);
  assert.equal(secondBody.data.length, 1);
  assert.notEqual(firstBody.data[0].id, secondBody.data[0].id);
  assert.ok([...firstBody.data, ...secondBody.data].every((row) => row.id !== "log-foreign"));
  const literal = await logs.GET(request("/api/logs?search=user%25_&pageSize=20"));
  assert.deepEqual((await literal.json()).data.map((row) => row.id), ["log-wildcard-literal"]);
  const notWildcard = await logs.GET(request("/api/logs?search=user__&pageSize=20"));
  assert.equal((await notWildcard.json()).total, 0);
  assert.equal(escapeLogSearchPattern("user%_!"), "%user!%!_!!%");
});

test("strict Beijing calendar-day boundaries and status/task filters agree with count", async () => {
  globalThis.__securityUser = { id: owner };
  const response = await logs.GET(request(`/api/logs?dateFrom=2026-01-02&dateTo=2026-01-02&status=unknown&taskId=${tasks[0]}&pageSize=100`));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.total, 1);
  assert.deepEqual(body.data.map((row) => row.id), ["log-boundary-start"]);
  for (const date of ["2026-02-30", "2026-1-02", "2026-01-02T00:00:00Z"]) {
    const invalid = await logs.GET(request(`/api/logs?dateFrom=${encodeURIComponent(date)}`));
    assert.equal(invalid.status, 400, date);
  }
});

test("archive preserves the original delivery ledger and skips active statuses and foreign owners", async () => {
  globalThis.__securityUser = { id: owner };
  const archived = await logs.DELETE(request("/api/logs"));
  const result = await archived.json();
  assert.equal(archived.status, 200);
  assert.equal(result.success, true);
  assert.equal(result.archived, 5);
  assert.equal(result.skippedActive, 3);
  assert.equal(await prisma.sendRecord.count({ where: { userId: owner, archivedAt: { not: null } } }), 5);
  assert.equal(await prisma.sendRecord.count({ where: { userId: owner, archivedAt: null, status: { in: ["queued", "sending", "pending"] } } }), 3);
  assert.equal(await prisma.sendRecord.count({ where: { userId: foreignOwner, archivedAt: null } }), 1);
  const visible = await logs.GET(request("/api/logs?pageSize=100"));
  assert.equal((await visible.json()).total, 3);
  const archivedView = await logs.GET(request("/api/logs?archived=true&pageSize=100"));
  assert.equal((await archivedView.json()).total, 5);
  const repeated = await logs.DELETE(request("/api/logs"));
  assert.equal((await repeated.json()).archived, 0);
});
