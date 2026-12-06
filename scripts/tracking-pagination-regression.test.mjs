import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { registerHooks } from "node:module";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === "@/lib/auth") return { url: "test:tracking-admin-auth", shortCircuit: true };
  return nextResolve(specifier, context);
}, load(url, context, nextLoad) {
  if (url === "test:tracking-admin-auth") return { format: "module", shortCircuit: true, source: 'export async function requireAuth(){ if(globalThis.__trackingAuthError)throw new Error(globalThis.__trackingAuthError);return globalThis.__securityUser; } export const requireAdmin=requireAuth;' };
  return nextLoad(url, context);
} });
const execute = promisify(execFile), root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const directory = await mkdtemp(join(tmpdir(), "email-security-db-tracking-pagination-"));
const url = `file:${join(directory, "tracking.db").replaceAll("\\", "/")}`;
process.env.DATABASE_URL = url; process.env.DOTENV_CONFIG_PATH = join(directory, "missing.env"); process.env.SEND_QUEUE_DISABLED = "1";
let db, tracking, adminUsers, adminDetail;
const owner = "tracking-owner", foreign = "tracking-foreign", empty = "tracking-empty";
const request = (query = "", path = "tracking") => new Request(`http://localhost/api/${path}${query ? "?" + query : ""}`);
const context = id => ({ params: Promise.resolve({ id }) });
before(async () => {
  const schema = (await readFile(join(root, "prisma/schema.sqlite.prisma"), "utf8")).replace(/output\s*=\s*"\.\.\/src\/generated\/prisma"/, 'output = "./client"');
  await writeFile(join(directory, "schema.prisma"), schema);
  await writeFile(join(directory, "prisma.config.mjs"), `export default ${JSON.stringify({ schema: join(directory, "schema.prisma"), datasource: { url } })}`);
  for (const command of [["generate"], ["db", "push"]]) await execute(process.execPath, [join(root, "node_modules/prisma/build/index.js"), ...command, "--config", join(directory, "prisma.config.mjs")], { cwd: directory, env: process.env, timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
  const { PrismaClient } = await import(pathToFileURL(join(directory, "client/client.ts")).href);
  db = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url, timeout: 100 }) });
  for (const id of [owner, foreign, empty]) await db.user.create({ data: { id, email: `${id}@example.invalid`, password: "synthetic-private-password" } });
  for (const [id, userId] of [["task-one", owner], ["task-two", owner], ["task-foreign", foreign]]) await db.task.create({ data: { id, userId, name: id } });
  const records = [];
  for (let i = 0; i < 240; i++) records.push({ id: `record-${String(i).padStart(4, "0")}`, userId: owner, taskId: i % 2 ? "task-one" : "task-two", contactEmail: `${i % 3 === 0 ? "PERSON" : "person"}${String(i % 80).padStart(3, "0")}@example.invalid`, contactName: `name-${i}`, customer: `customer-${i}`, status: i % 3 ? "success" : "failed", openCount: i % 5, openedAt: i % 4 ? new Date(Date.UTC(2026, 0, 1, 0, i)) : null, clickCount: i % 6, clickedAt: i % 3 ? new Date(Date.UTC(2026, 1, 1, 0, 240 - i)) : null, lastClickUrl: `https://example.invalid/${i}`, sentAt: new Date(Date.UTC(2026, 2, 1, 0, i)), archivedAt: i % 5 ? null : new Date("2026-04-01T00:00:00Z") });
  records.push({ id: "record-spaces", userId: owner, taskId: "task-one", contactEmail: " person001@example.invalid ", status: "success", openCount: 100, clickCount: 100, sentAt: new Date("2026-03-02T00:00:00Z") });
  records.push({ id: "foreign-record", userId: foreign, taskId: "task-foreign", contactEmail: "person001@example.invalid", status: "success", openCount: 999, clickCount: 999 });
  await db.sendRecord.createMany({ data: records });
  // Exercise both SQLite date representations without exposing date casting in responses.
  await db.$executeRawUnsafe('UPDATE "SendRecord" SET "openedAt" = ?, "clickedAt" = ? WHERE "id" = ?', Date.UTC(2027, 0, 1), Date.UTC(2027, 1, 1), "record-0001");
  await db.account.createMany({ data: Array.from({ length: 8 }, (_, i) => ({ id: `account-${i}`, userId: owner, name: `account-${i}`, email: `account-${i}@example.invalid`, host: "smtp.example.invalid", authUser: "synthetic-private-user", authPass: "synthetic-private-password", proxyConfig: "synthetic-private-proxy" })) });
  await db.contact.createMany({ data: Array.from({ length: 125 }, (_, i) => ({ id: `contact-${String(i).padStart(3, "0")}`, userId: owner, email: `contact-${i}@example.invalid`, variables: '{"private":"optional"}' })) });
  globalThis.__securityDb = db; globalThis.__securityUser = { id: owner };
  tracking = await import("../src/app/api/tracking/route.ts");
  adminUsers = await import("../src/app/api/admin/users/route.ts");
  adminDetail = await import("../src/app/api/admin/users/[id]/route.ts");
});
after(async () => { await db?.$disconnect(); console.log(`Synthetic tracking fixtures retained: ${directory}`); });

async function reference(taskId) {
  const records = await db.sendRecord.findMany({ where: { userId: owner, ...(taskId ? { taskId } : {}) }, orderBy: { sentAt: "desc" } });
  const sent = records.filter(r => r.status === "success").length, opened = records.filter(r => r.openedAt).length, clickedContacts = records.filter(r => r.clickCount > 0).length;
  const contacts = new Map(), tasks = new Map();
  for (const r of records) {
    if (!tasks.has(r.taskId)) tasks.set(r.taskId, { taskId: r.taskId, taskName: r.taskId, sent: 0, opened: 0, clicks: 0 });
    const t = tasks.get(r.taskId); t.sent += Number(r.status === "success"); t.opened += Number(!!r.openedAt); t.clicks += r.clickCount;
    const key = r.contactEmail.toLowerCase();
    if (!contacts.has(key)) contacts.set(key, { contactEmail: r.contactEmail, contactName: r.contactName, customer: r.customer, opens: 0, clicks: 0, lastOpenedAt: null, lastClickedAt: null, lastClickUrl: null });
    const c = contacts.get(key); c.opens += r.openCount; c.clicks += r.clickCount;
    if (r.openedAt && (!c.lastOpenedAt || r.openedAt.toISOString() > c.lastOpenedAt)) c.lastOpenedAt = r.openedAt.toISOString();
    if (r.clickedAt && (!c.lastClickedAt || r.clickedAt.toISOString() > c.lastClickedAt)) { c.lastClickedAt = r.clickedAt.toISOString(); c.lastClickUrl = r.lastClickUrl; }
  }
  return { summary: { sent, opened, openRate: sent ? opened / sent : 0, totalClicks: records.reduce((n, r) => n + r.clickCount, 0), clickedContacts, clickRate: sent ? clickedContacts / sent : 0 }, perTask: [...tasks.values()], contacts: [...contacts.values()].sort((a, b) => b.clicks - a.clicks || b.opens - a.opens || a.contactEmail.toLowerCase().localeCompare(b.contactEmail.toLowerCase())) };
}
await test("tracking SQL matches legacy summary/task/contact values including failed opens, archived rows, mixed dates and lower without trim", async () => {
  const res = await tracking.GET(request()); assert.equal(res.status, 200);
  const actual = await res.json(), expected = await reference();
  assert.deepEqual(actual.summary, expected.summary); assert.deepEqual(actual.perTask, expected.perTask); assert.deepEqual(actual.contacts, expected.contacts);
  assert.equal(actual.totalContacts, 81); assert.equal(actual.totalTasks, 2); assert.equal(actual.contacts[0].contactEmail, " person001@example.invalid ");
  assert.equal(actual.contacts.find(c => c.contactEmail.toLowerCase() === "person001@example.invalid").lastClickedAt, "2027-02-01T00:00:00.000Z");
});
await test("tracking stable pages exhaust each contact once, clamp size/page and apply owner/task scope to all aggregates", async () => {
  const expected = await reference(), collected = [];
  for (let page = 1; page <= 5; page++) {
    const data = await (await tracking.GET(request(`page=${page}&pageSize=17`))).json();
    assert.equal(data.page, page); assert.equal(data.totalPages, 5); assert.deepEqual(data.summary, expected.summary); collected.push(...data.contacts);
  }
  assert.deepEqual(collected, expected.contacts); assert.equal(new Set(collected.map(c => c.contactEmail.toLowerCase())).size, 81);
  const clamped = await (await tracking.GET(request("page=99999&pageSize=9999"))).json(); assert.equal(clamped.pageSize, 100); assert.equal(clamped.page, 1);
  const filtered = await (await tracking.GET(request("page=1&pageSize=100&taskId=task-one"))).json(), ref = await reference("task-one");
  assert.deepEqual(filtered.summary, ref.summary); assert.deepEqual(filtered.contacts, ref.contacts); assert.deepEqual(filtered.perTask, ref.perTask);
  const foreignTask = await (await tracking.GET(request("page=1&taskId=task-foreign"))).json(); assert.equal(foreignTask.summary.sent, 0); assert.equal(foreignTask.totalContacts, 0);
  globalThis.__securityUser = { id: empty };
  const blank = await (await tracking.GET(request("page=1"))).json(); assert.equal(blank.summary.sent, 0); assert.deepEqual(blank.contacts, []); assert.deepEqual(blank.perTask, []); assert.equal(blank.totalPages, 1);
  globalThis.__securityUser = { id: owner };
});
await test("admin list/detail paginate with true counts, safe account fields and opt-in contact variables", async () => {
  const users = await (await adminUsers.GET(request("page=2&pageSize=2", "admin/users"))).json(); assert.equal(users.total, 3); assert.equal(users.users.length, 1); assert.equal(users.page, 2);
  const first = await (await adminDetail.GET(request("contactPage=2&contactPageSize=50&accountPage=2&accountPageSize=3"), context(owner))).json();
  assert.equal(first.user.id, owner); assert.equal(first.contacts.length, 50); assert.equal(first.contactsPagination.total, 125); assert.equal(first.accounts.length, 3); assert.equal(first.accountsPagination.total, 8); assert.equal(first.stats.contactCount, 125); assert.equal(first.stats.accountCount, 8);
  for (const forbidden of ["authPass", "authUser", "proxyConfig", "password", "synthetic-private"]) assert.equal(JSON.stringify(first).includes(forbidden), false);
  assert.equal(Object.hasOwn(first.contacts[0], "variables"), false);
  const last = await (await adminDetail.GET(request("contactPage=3&contactPageSize=50&includeVariables=1"), context(owner))).json(); assert.equal(last.contacts.length, 25); assert.equal(last.contacts[0].variables, '{"private":"optional"}');
  const missing = await adminDetail.GET(request(), context("missing")); assert.equal(missing.status, 404);
  globalThis.__trackingAuthError = "Forbidden"; assert.equal((await adminUsers.GET(request())).status, 403); assert.equal((await adminDetail.GET(request(), context(owner))).status, 403);
  globalThis.__trackingAuthError = "Unauthorized"; assert.equal((await tracking.GET(request())).status, 401);
  globalThis.__trackingAuthError = null;
});
await test("tracking paged 100k-record fixture keeps responses bounded and task chart cap explicit without truncating summary", async () => {
  const scale = "tracking-scale";
  await db.user.create({ data: { id: scale, email: `${scale}@example.invalid`, password: "synthetic" } });
  await db.task.createMany({ data: Array.from({ length: 205 }, (_, i) => ({ id: `scale-task-${String(i).padStart(3, "0")}`, userId: scale, name: `scale-task-${i}` })) });
  await db.$executeRawUnsafe(`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<99999)
    INSERT INTO "SendRecord" ("id", "userId", "taskId", "contactEmail", "status", "openCount", "clickCount", "sentAt")
    SELECT 'scale-record-' || printf('%06d',i), ?, 'scale-task-' || printf('%03d',i%205), 'scale-' || printf('%05d',i%20000) || '@example.invalid', CASE WHEN i%3=0 THEN 'failed' ELSE 'success' END, i%9, i%7, ?+i FROM n`, scale, Date.UTC(2026, 5, 1));
  globalThis.__securityUser = { id: scale };
  const start = performance.now(), response = await tracking.GET(request("page=1&pageSize=50")), text = await response.text(), data = JSON.parse(text);
  assert.equal(response.status, 200); assert.equal(data.summary.sent, 66666); assert.equal(data.totalContacts, 20000); assert.equal(data.contacts.length, 50); assert.equal(data.totalTasks, 205); assert.equal(data.perTask.length, 200); assert.equal(data.totalPages, 400); assert.ok(text.length < 50000);
  const last = await (await tracking.GET(request("page=400&pageSize=50"))).json(); assert.equal(last.contacts.length, 50); assert.deepEqual(last.summary, data.summary);
  console.log(`Synthetic tracking 100k records: page50 ${text.length} bytes, ${(performance.now() - start).toFixed(1)}ms including first+last page queries`);
  globalThis.__securityUser = { id: owner };
});
await test("tracking/admin clients request server pages and guard stale responses while exposing retry errors", async () => {
  const trackingSource = await readFile(join(root, "src/app/tracking/page.tsx"), "utf8"), admin = await readFile(join(root, "src/app/admin/page.tsx"), "utf8");
  assert.ok(trackingSource.includes('useState(50)')); assert.ok(trackingSource.includes('page: String(page), pageSize: String(pageSize)')); assert.ok(!trackingSource.includes("contacts.slice(")); assert.ok(trackingSource.includes("current === sequence.current")); assert.ok(trackingSource.includes("data.totalTasks > data.perTaskLimit"));
  for (const value of ["detailRequest.current?.abort()", "current === detailSequence.current", "next.user?.id !== detailUser.id", 'role="alert"', "重试详情", "contactsPagination.total", "accountsPagination.total"]) assert.ok(admin.includes(value), value);
});
