// Synthetic application workload, not a test runner. Never loads the user's .env or database.
// Run: node --import ./scripts/db-test-loader.mjs scripts/performance-workload.mjs
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import Database from "better-sqlite3";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const temp = await mkdtemp(join(tmpdir(), "email-security-db-performance-"));
const file = join(temp, "synthetic.db");
process.env.DATABASE_URL = `file:${file}`;
process.env.DOTENV_CONFIG_PATH = join(temp, "does-not-exist.env");
process.env.SEND_QUEUE_DISABLED = "1";
const source = await readFile(join(root, "prisma/schema.sqlite.prisma"), "utf8");
await writeFile(join(temp, "schema.prisma"), source.replace(/output\s*=\s*"\.\.\/src\/generated\/prisma"/, 'output = "./client"'));
await writeFile(join(temp, "config.mjs"), `export default ${JSON.stringify({ schema: join(temp, "schema.prisma"), datasource: { url: `file:${file}` } })};`);
execFileSync(process.execPath, [join(root, "node_modules/prisma/build/index.js"), "generate", "--config", join(temp, "config.mjs")], { cwd: root, env: process.env, stdio: "pipe" });
const baselineMode = process.env.PERF_IMPLEMENTATION === "before";
if (process.env.PERF_TIMEZONE) process.env.TZ = process.env.PERF_TIMEZONE;
const RealDate = globalThis.Date;
if (process.env.PERF_NOW) {
  const fixed = RealDate.parse(process.env.PERF_NOW);
  assert.ok(Number.isFinite(fixed), "PERF_NOW must be a valid ISO date");
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [fixed])); }
    static now() { return fixed; }
  };
}
const native = new Database(file);
native.pragma("journal_mode = WAL");
for (const migration of (await readdir(join(root, "prisma/migrations"))).sort()) {
  if (/^\d/.test(migration) && !(baselineMode && migration === "20261203050000_query_performance")) native.exec(await readFile(join(root, "prisma/migrations", migration, "migration.sql"), "utf8"));
}
const recordCount = Number(process.env.PERF_RECORDS || 100000);
const contactCount = Number(process.env.PERF_CONTACTS || 20000);
const now = new Date();
const today = now.toISOString().slice(0, 10);
const anchor = Date.parse(`${today}T12:00:00Z`);
const sqliteDate = (milliseconds) => new Date(milliseconds).toISOString().replace("Z", "+00:00");
const userInsert = native.prepare('INSERT INTO "User" (id,email,password,updatedAt) VALUES (?,?,?,?)');
const taskInsert = native.prepare('INSERT INTO "Task" (id,userId,name,status,updatedAt) VALUES (?,?,?,?,?)');
const contactInsert = native.prepare('INSERT INTO "Contact" (id,userId,name,email,tags,variables,customer,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?,?,?)');
const recordInsert = native.prepare('INSERT INTO "SendRecord" (id,userId,taskId,contactEmail,contactName,customer,status,sentAt,openedAt,openCount,clickedAt,clickCount,lastClickUrl) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
native.transaction(() => {
  for (const user of ["owner", "other"]) {
    userInsert.run(user, `${user}@example.invalid`, "synthetic", sqliteDate(anchor));
    for (let i = 0; i < 40; i++) taskInsert.run(`${user}-task-${i}`, user, `Task ${i}`, i % 7 === 0 ? "sending" : "completed", sqliteDate(anchor));
    for (let i = 0; i < contactCount; i++) contactInsert.run(`${user}-contact-${i}`, user, `Contact ${i} 日本 中文`, `contact${i}@example.invalid`, JSON.stringify([i % 2 ? "buyer" : "supplier", "客户"]), "{}", `Company ${i % 100}`, sqliteDate(anchor - i), sqliteDate(anchor));
    for (let i = 0; i < recordCount; i++) {
      const sent = anchor - (i % 12) * 86400000 - (i % 3600) * 1000;
      recordInsert.run(`${user}-record-${String(i).padStart(7, "0")}`, user, `${user}-task-${i % 40}`, `contact${i % contactCount}@example.invalid`, `Contact ${i % contactCount}`, i % 5 ? null : `Company ${i % 100}`, i % 11 ? "success" : "failed", sqliteDate(sent), i % 3 ? sqliteDate(sent + 1000) : null, i % 3 ? 2 : 0, i % 5 ? null : sqliteDate(sent + 2000), i % 5 ? 0 : 3, i % 5 ? null : "https://example.invalid/details");
    }
  }
})();
native.close();
const { PrismaClient } = await import(pathToFileURL(join(temp, "client/client.ts")).href);
let queryCount = 0;
const queries = [];
const db = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: `file:${file}`, timeout: 100 }), log: [{ emit: "event", level: "query" }] });
db.$on("query", (query) => { queryCount++; queries.push({ sql: query.query, durationMs: query.duration }); });
globalThis.__securityDb = db;
globalThis.__securityUser = { id: "owner" };
const loadRoute = (path) => import(pathToFileURL(join(root, process.env.PERF_SOURCE_ROOT || "src", path)).href);
const reference = await import("./performance-reference.mjs");
const stats = baselineMode ? { GET: async () => Response.json(await reference.stats(db, "owner")) } : await loadRoute("app/api/stats/route.ts");
const tracking = baselineMode ? { GET: async (request) => Response.json(await reference.tracking(db, "owner", new URL(request.url).searchParams.get("taskId") || undefined)) } : await loadRoute("app/api/tracking/route.ts");
const contacts = baselineMode ? { GET: async (request) => Response.json(await reference.contacts(db, "owner", new URL(request.url).searchParams)) } : await loadRoute("app/api/contacts/route.ts");
const { NextRequest } = await import("next/server.js");
const hash = (data) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const results = {};
async function measure(name, action, iterations = 5) {
  const warmup = await action();
  const expectedHash = hash(warmup);
  const times = [];
  const counts = [];
  const cpu = process.cpuUsage();
  for (let i = 0; i < iterations; i++) {
    const startCount = queryCount;
    const start = performance.now();
    const output = await action();
    times.push(performance.now() - start);
    counts.push(queryCount - startCount);
    assert.equal(hash(output), expectedHash, `${name} changed output between calls`);
  }
  const usage = process.cpuUsage(cpu);
  times.sort((a, b) => a - b);
  results[name] = { medianMs: +times[Math.floor(times.length / 2)].toFixed(2), minMs: +times[0].toFixed(2), maxMs: +times.at(-1).toFixed(2), queriesPerCall: counts, cpuMs: +(usage.user / 1000 + usage.system / 1000).toFixed(1), responseBytes: Buffer.byteLength(JSON.stringify(warmup)), outputHash: expectedHash };
}
async function body(response) { assert.equal(response.status, 200, await response.clone().text()); return response.json(); }
try {
  if (process.env.PERF_VALIDATE === "1") {
    const currentStats = await body(await stats.GET());
    const referenceStats = await reference.stats(db, "owner");
    delete currentStats.usageTimeZone; delete currentStats.usageResetAt;
    assert.deepEqual(currentStats, referenceStats);
    assert.ok(currentStats.trend.some((day) => day.count > 0), "Synthetic dates must exercise nonzero trend counts");
    for (const query of ["", "tag=buyer", "search=中", "search=contact199&tag=buyer", "search=CONTACT&tag=supplier", "search=%E6%97%A5%E6%9C%AC%20%E4%B8%AD%E6%96%87", "search=not-found", "search=Company%2019"]) {
      const params = new URLSearchParams(query);
      const actual = await body(await contacts.GET(new NextRequest(`http://localhost/api/contacts?${params}`)));
      assert.deepEqual(actual, JSON.parse(JSON.stringify(await reference.contacts(db, "owner", params))), `Contact filter mismatch: ${query}`);
    }
    for (const id of [undefined, "owner-task-1", "other-task-1"]) {
      const actual = await body(await tracking.GET(new Request(`http://localhost/api/tracking${id ? `?taskId=${id}` : ""}`)));
      const expected = JSON.parse(JSON.stringify(await reference.tracking(db, "owner", id)));
      const canonical = data => ({ summary: data.summary, perTask: [...data.perTask].sort((a, b) => a.taskId.localeCompare(b.taskId)), contacts: [...data.contacts].sort((a, b) => a.contactEmail.toLowerCase().localeCompare(b.contactEmail.toLowerCase())), tasks: [...data.tasks].sort((a, b) => a.id.localeCompare(b.id)) });
      assert.deepEqual(canonical(actual), canonical(expected), `Tracking aggregation mismatch: ${id}`);
      assert.equal(actual.totalContacts, expected.contacts.length, "paginated total must count all matching aggregate contacts");
    }
    console.log(JSON.stringify({ verification: "passed", cases: 12, timezone: process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone, fixedNow: process.env.PERF_NOW || null }));
  }
  await measure("dashboardStats", async () => body(await stats.GET()));
  await measure("trackingAll", async () => body(await tracking.GET(new Request("http://localhost/api/tracking"))), 3);
  await measure("contactsSearch", async () => body(await contacts.GET(new NextRequest("http://localhost/api/contacts?search=contact199&tag=buyer"))), 3);
  const report = { workload: { recordsPerUser: recordCount, contactsPerUser: contactCount, users: 2 }, results, rssMiB: +(process.memoryUsage().rss / 1048576).toFixed(1) };
  if (process.env.PERF_COMPARE) {
    const baseline = JSON.parse(await readFile(resolve(root, process.env.PERF_COMPARE), "utf8"));
    assert.deepEqual(report.workload, baseline.workload);
    for (const [name, result] of Object.entries(results)) {
      assert.equal(result.outputHash, baseline.results[name].outputHash, `${name}: baseline output mismatch`);
      result.speedup = +(baseline.results[name].medianMs / result.medianMs).toFixed(2);
    }
  }
  console.log(JSON.stringify(report, null, 2));
  if (process.env.PERF_OUTPUT) await writeFile(resolve(root, process.env.PERF_OUTPUT), JSON.stringify(report, null, 2));
} finally {
  await db.$disconnect();
  console.log(`Synthetic profiling database retained: ${temp}`);
}
