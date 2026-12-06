import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { detectSmtpProvider, classifySmtpAccount, SMTP_PROVIDERS } from "../src/lib/smtp-providers.ts";
import { prepareBatchRows } from "../src/lib/account-batch.ts";
import { parseAccountBatchText } from "../src/lib/account-batch-parser.ts";
import { accountBatchTemplate } from "../src/lib/account-batch-template.ts";
const run = promisify(execFile), root = resolve(dirname(fileURLToPath(import.meta.url)), ".."), directory = await mkdtemp(join(tmpdir(), "email-security-db-account-v2-")), url = `file:${join(directory, "db.sqlite").replaceAll("\\", "/")}`;
process.env.DATABASE_URL = url; process.env.DOTENV_CONFIG_PATH = join(directory, "missing.env"); process.env.SEND_QUEUE_DISABLED = "1"; process.env.CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 87).toString("base64"); process.env.JWT_SECRET = "synthetic-groups-policy-secret-at-least-32";
let db, accounts, item, groups, groupItem, assign, batch, ownerGroup, foreignGroup;
const owner = "account-v2-owner", foreign = "account-v2-foreign", request = (data, method = "POST") => new Request("http://localhost/api/test", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }), ctx = id => ({ params: Promise.resolve({ id }) });
before(async () => {
  await writeFile(join(directory, "schema.prisma"), (await readFile(join(root, "prisma/schema.sqlite.prisma"), "utf8")).replace(/output\s*=\s*"\.\.\/src\/generated\/prisma"/, 'output = "./client"'));
  await writeFile(join(directory, "config.mjs"), `export default ${JSON.stringify({ schema: join(directory, "schema.prisma"), datasource: { url } })}`);
  for (const args of [["generate"], ["db", "push"]]) await run(process.execPath, [join(root, "node_modules/prisma/build/index.js"), ...args, "--config", join(directory, "config.mjs")], { cwd: directory, env: process.env, timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
  const { PrismaClient } = await import(pathToFileURL(join(directory, "client/client.ts")).href); db = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url, timeout: 100 }) });
  for (const id of [owner, foreign]) await db.user.create({ data: { id, email: id + "@example.invalid", password: "synthetic" } });
  globalThis.__securityDb = db; globalThis.__securityUser = { id: owner };
  accounts = await import("../src/app/api/accounts/route.ts"); item = await import("../src/app/api/accounts/[id]/route.ts"); groups = await import("../src/app/api/account-groups/route.ts"); groupItem = await import("../src/app/api/account-groups/[id]/route.ts"); assign = await import("../src/app/api/accounts/group/route.ts"); batch = await import("../src/app/api/accounts/batch/route.ts");
});
after(async () => { await db?.$disconnect(); });

test("SMTP presets match exact public suffixes, preserve explicit settings and round-trip Chinese templates", async () => {
  assert.equal(detectSmtpProvider("User@QQ.COM").host, "smtp.qq.com"); assert.equal(detectSmtpProvider("user@icloud.com").port, 587); assert.equal(detectSmtpProvider("user@outlook.com").authMode, "oauth2"); assert.equal(detectSmtpProvider("user@fakeqq.com"), null); assert.equal(detectSmtpProvider("user@customer.example"), null); assert.equal(classifySmtpAccount({ email: "user@private.example", host: "smtp.exmail.qq.com" }).id, "qq-business");
  assert.equal(new Set(SMTP_PROVIDERS.map(provider => provider.id)).size, SMTP_PROVIDERS.length);
  for (const [domain, id, host, authMode] of [["sohu.com", "sohu", "smtp.sohu.com", "app-password"], ["21cn.com", "21cn", "smtp.21cn.com", "password"]]) {
    const preset = detectSmtpProvider(` User@${domain.toUpperCase()} `);
    assert.ok(preset, `${domain} must be recognized`);
    assert.equal(preset.id, id); assert.equal(preset.host, host); assert.equal(preset.port, 465); assert.equal(preset.secure, true); assert.equal(preset.authMode, authMode);
    assert.equal(detectSmtpProvider(`user@fake${domain}`), null); assert.equal(detectSmtpProvider(`user@sub.${domain}`), null);
    assert.equal(classifySmtpAccount({ email: "user@private.example", host }).id, id);
    const parsed = await parseAccountBatchText(`邮箱\t授权码\nuser@${domain}\t0001-code`, "auto"); assert.equal(parsed.issues.length, 0);
    const prepared = prepareBatchRows({ rows: parsed.rows }).rows[0]; assert.deepEqual(prepared.errors, []); assert.equal(prepared.resolved.host, host); assert.equal(prepared.resolved.port, 465); assert.equal(prepared.resolved.secure, true); assert.equal(prepared.resolved.authUser, `user@${domain}`); assert.equal(prepared.resolved.authPass, "0001-code");
    const overridden = prepareBatchRows({ rows: [{ email: `user@${domain}`, authPass: "0001-code", host: "smtp.custom.example", port: 2525, secure: false }] }).rows[0]; assert.equal(overridden.resolved.host, "smtp.custom.example"); assert.equal(overridden.resolved.port, 2525); assert.equal(overridden.resolved.secure, false);
  }
  for (const format of ["simple", "full"]) { const parsed = await parseAccountBatchText(accountBatchTemplate("example", format), "auto"); assert.equal(parsed.issues.length, 0); assert.ok(parsed.rows.length > 0); }
  const rows = prepareBatchRows({ rows: [{ email: "one@icloud.com", authPass: "0001" }, { email: "two@qq.com", authPass: "0002" }, { email: "unknown@company.example", authPass: "0003" }, { email: "three@icloud.com", authPass: "0004", host: "smtp.custom.example", port: 2525, secure: false }] }).rows;
  assert.equal(rows[0].resolved.port, 587); assert.equal(rows[0].resolved.secure, false); assert.equal(rows[0].resolved.authUser, "one@icloud.com"); assert.equal(rows[1].resolved.host, "smtp.qq.com"); assert.equal(rows[2].resolved, undefined); assert.equal(rows[3].resolved.port, 2525);
});

test("account groups are owner scoped, unique and assigned to two-field account creation", async () => {
  const response = await groups.POST(request({ name: "销售一组" })); assert.equal(response.status, 201); ownerGroup = (await response.json()).id;
  assert.equal((await groups.POST(request({ name: "销售一组" }))).status, 409);
  foreignGroup = (await db.accountGroup.create({ data: { userId: foreign, name: "Other" } })).id;
  assert.equal((await accounts.POST(request({ email: "foreign@qq.com", authPass: "synthetic-code", groupId: foreignGroup }))).status, 404);
  const created = await accounts.POST(request({ email: "owner@icloud.com", authPass: "synthetic-code", groupId: ownerGroup, enabled: false })); assert.equal(created.status, 201); const value = await created.json(); assert.equal(value.groupId, ownerGroup); assert.equal(value.host, "smtp.mail.me.com"); assert.equal(value.port, 587); assert.equal(value.secure, false); assert.equal(value.authUser, "owner@icloud.com"); assert.equal("authPass" in value, false);
  const list = await (await accounts.GET()).json(); assert.equal(list[0].group.name, "销售一组"); assert.equal(list[0].provider.id, "icloud");
  assert.equal((await item.PUT(request({ groupId: foreignGroup }, "PUT"), ctx(value.id))).status, 404); assert.equal((await db.account.findUnique({ where: { id: value.id } })).groupId, ownerGroup);
  assert.equal((await groupItem.PUT(request({ name: "不得修改" }, "PUT"), ctx(foreignGroup))).status, 404);
});

test("bulk imports honor selected groups, preserve existing credentials and schedule new eligible accounts only with enabled periodic policy", async () => {
  const invalid = await batch.POST(request({ groupId: foreignGroup, rows: [{ email: "blocked@qq.com", authPass: "0000" }] })); assert.equal(invalid.status, 404); assert.equal(await db.account.count({ where: { email: "blocked@qq.com" } }), 0);
  await db.accountCheckSettings.create({ data: { userId: owner, periodicEnabled: true, intervalMinutes: 30 } });
  const response = await batch.POST(request({ groupId: ownerGroup, rows: [{ email: "batch@qq.com", authPass: "0001", enabled: true }, { email: "batch@icloud.com", authPass: "0002", enabled: false }] })); assert.equal(response.status, 200); const result = await response.json(); assert.equal(result.created, 2);
  const enabled = await db.account.findUnique({ where: { email_userId: { email: "batch@qq.com", userId: owner } } }), disabled = await db.account.findUnique({ where: { email_userId: { email: "batch@icloud.com", userId: owner } } }); assert.ok(enabled.nextCheckAt); assert.equal(disabled.nextCheckAt, null); assert.equal(enabled.groupId, ownerGroup); assert.equal(disabled.groupId, ownerGroup); assert.equal(disabled.port, 587);
  const repeat = await (await batch.POST(request({ groupId: null, rows: [{ email: "batch@qq.com", authPass: "must-not-replace" }] }))).json(); assert.equal(repeat.skipped, 1); const original = await db.account.findUnique({ where: { id: enabled.id } }); assert.equal(original.authPass, enabled.authPass); assert.equal(original.groupId, ownerGroup);
  const turnedOn = await item.PUT(request({ enabled: true }, "PUT"), ctx(disabled.id)); assert.equal(turnedOn.status, 200); assert.ok((await db.account.findUnique({ where: { id: disabled.id } })).nextCheckAt);
  assert.equal((await item.PUT(request({ enabled: false }, "PUT"), ctx(disabled.id))).status, 200); const stopped = await db.account.findUnique({ where: { id: disabled.id } }); assert.equal(stopped.disabledByCheck, false); assert.equal(stopped.nextCheckAt, null);
});

test("account activity returns the latest successful ledger time, including archived records, without crossing users or counting failed attempts", async () => {
  const { safeConnectionCheck } = await import("../src/lib/account-check.ts");
  const account = await db.account.create({ data: { userId: owner, name: "时间核对", email: "activity@example.invalid", host: "smtp.example.invalid", authUser: "synthetic", authPass: "opaque" } });
  const empty = await db.account.create({ data: { userId: owner, name: "无记录", email: "empty@example.invalid", host: "smtp.example.invalid", authUser: "synthetic", authPass: "opaque" } });
  const task = await db.task.create({ data: { userId: owner, name: "合成账本", status: "completed" } });
  const otherTask = await db.task.create({ data: { userId: foreign, name: "其他用户账本", status: "completed" } });
  await db.sendRecord.createMany({ data: [
    { userId: owner, taskId: task.id, accountEmail: account.email, status: "success", sentAt: new Date("2026-12-05T03:04:05Z") },
    { userId: owner, taskId: task.id, accountEmail: account.email, status: "success", sentAt: new Date("2026-12-05T04:05:06Z"), archivedAt: new Date() },
    ...["failed", "unknown", "queued", "sending"].map(status => ({ userId: owner, taskId: task.id, accountEmail: account.email, status, sentAt: new Date("2026-12-06T05:00:00Z") })),
    { userId: foreign, taskId: otherTask.id, accountEmail: account.email, status: "success", sentAt: new Date("2026-12-06T06:00:00Z") },
    { userId: owner, taskId: task.id, accountEmail: "unrelated@example.invalid", status: "success", sentAt: new Date("2026-12-06T07:00:00Z") },
  ].map(row => ({ ...row, contactEmail: "recipient@example.invalid" })) });
  const check = safeConnectionCheck(account, { success: true, status: "success", uncertain: false, smtp: { phase: "VERIFY" } }, new Date("2026-12-05T02:03:04Z"));
  const { createHash } = await import("node:crypto");
  await db.auditLog.create({ data: { id: "smtpcheck_" + createHash("sha256").update(owner + "\0" + account.id).digest("hex").slice(0, 40), userId: owner, action: "smtp_connection_check", detail: JSON.stringify(check) } });
  const beforeRecords = await db.sendRecord.findMany({ orderBy: { id: "asc" } });
  const listed = await accounts.GET(); assert.equal(listed.status, 200);
  const rows = await listed.json(), value = rows.find(row => row.id === account.id);
  assert.equal(value.lastSuccessfulSendAt, "2026-12-05T04:05:06.000Z");
  assert.equal(value.connectionCheck.checkedAt, "2026-12-05T02:03:04.000Z");
  assert.equal(rows.find(row => row.id === empty.id).lastSuccessfulSendAt, null);
  const detail = await item.GET(null, ctx(account.id)); assert.equal(detail.status, 200); assert.equal((await detail.json()).lastSuccessfulSendAt, value.lastSuccessfulSendAt);
  await db.account.update({ where: { id: account.id }, data: { host: "changed.example.invalid" } });
  const stale = await (await item.GET(null, ctx(account.id))).json();
  assert.equal(stale.connectionCheck.state, "stale"); assert.equal(stale.connectionCheck.checkedAt, value.connectionCheck.checkedAt);
  assert.equal(stale.lastSuccessfulSendAt, value.lastSuccessfulSendAt);
  assert.deepEqual(await db.sendRecord.findMany({ orderBy: { id: "asc" } }), beforeRecords);
  await db.sendRecord.deleteMany({ where: { taskId: otherTask.id } }); await db.task.delete({ where: { id: otherTask.id } });
});

test("fixed-id group assignment rejects foreign targets and group deletion preserves all account credentials", async () => {
  const local = await db.account.findFirst({ where: { userId: owner } }), other = await db.account.create({ data: { userId: foreign, name: "Other", email: "other@example.invalid", host: "smtp.example.invalid", authUser: "other", authPass: "opaque" } });
  const response = await assign.POST(request({ ids: [local.id, other.id, "missing"], groupId: null })); assert.equal(response.status, 200); const result = await response.json(); assert.deepEqual(result.results.map(row => row.status), ["success", "failed", "failed"]); assert.equal((await db.account.findUnique({ where: { id: local.id } })).groupId, null);
  const before = await db.account.findMany({ where: { userId: owner }, select: { id: true, authPass: true, host: true, enabled: true }, orderBy: { id: "asc" } });
  assert.equal((await groupItem.DELETE(new Request("http://localhost", { method: "DELETE" }), ctx(ownerGroup))).status, 200);
  const afterRows = await db.account.findMany({ where: { userId: owner }, select: { id: true, authPass: true, host: true, enabled: true }, orderBy: { id: "asc" } }); assert.deepEqual(afterRows, before); assert.equal(await db.account.count({ where: { userId: owner, groupId: { not: null } } }), 0); assert.equal(await db.account.count({ where: { userId: foreign } }), 1);
});
