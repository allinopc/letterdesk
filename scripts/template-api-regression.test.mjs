import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
const execute = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const directory = await mkdtemp(join(tmpdir(), "email-security-db-template-"));
const dbUrl = `file:${join(directory, "templates.db").replaceAll("\\", "/")}`;
process.env.DATABASE_URL = dbUrl;
process.env.DOTENV_CONFIG_PATH = join(directory, "missing.env");
process.env.SEND_QUEUE_DISABLED = "1";
let db, list, item, seed, globals;
const owner = "template-owner", foreign = "template-foreign";
const req = (body, method = "POST") => new Request("http://localhost/api/templates", { method, headers: { "Content-Type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
const ctx = id => ({ params: Promise.resolve({ id }) });
const sample = { name: "Synthetic template", subject: "Hi {{name}}", htmlContent: '<p>{{name}} <a href="{{actionUrl}}">more</a></p>', textContent: "Hi {{name}} {{actionUrl}}", category: "通知" };

before(async () => {
  const schema = (await readFile(join(root, "prisma/schema.sqlite.prisma"), "utf8")).replace(/output\s*=\s*"\.\.\/src\/generated\/prisma"/, 'output = "./client"');
  await writeFile(join(directory, "schema.prisma"), schema);
  await writeFile(join(directory, "prisma.config.mjs"), `export default ${JSON.stringify({ schema: join(directory, "schema.prisma"), datasource: { url: dbUrl } })}`);
  for (const command of [["generate"], ["db", "push"]]) await execute(process.execPath, [join(root, "node_modules/prisma/build/index.js"), ...command, "--config", join(directory, "prisma.config.mjs")], { cwd: directory, env: process.env, timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
  const { PrismaClient } = await import(pathToFileURL(join(directory, "client/client.ts")).href);
  db = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: dbUrl, timeout: 100 }) });
  for (const id of [owner, foreign]) await db.user.create({ data: { id, email: id + "@example.invalid", password: "synthetic" } });
  globalThis.__securityDb = db; globalThis.__securityUser = { id: owner };
  list = await import("../src/app/api/templates/route.ts");
  item = await import("../src/app/api/templates/[id]/route.ts");
  seed = await import("../src/app/api/templates/seed/route.ts");
  globals = await import("../src/app/api/template-variables/route.ts");
});
after(async () => { await db?.$disconnect(); console.log(`Synthetic template fixtures retained: ${directory}`); });

await test("real template CRUD scopes ownership and derives variables from actual content", async () => {
  const response = await list.POST(req({ ...sample, userId: foreign, variables: ["fake"] }));
  assert.equal(response.status, 201); const created = await response.json();
  assert.equal(created.userId, owner); assert.deepEqual(JSON.parse(created.variables), ["name", "actionUrl"]);
  globalThis.__securityUser = { id: foreign };
  assert.deepEqual(await (await list.GET()).json(), []);
  assert.equal((await item.GET(null, ctx(created.id))).status, 404);
  assert.equal((await item.PUT(req(sample, "PUT"), ctx(created.id))).status, 404);
  assert.equal((await item.DELETE(null, ctx(created.id))).status, 404);
  globalThis.__securityUser = { id: owner };
  const update = await item.PUT(req({ subject: "Updated {email}", htmlContent: "<p>{email}</p>", textContent: null }, "PUT"), ctx(created.id));
  assert.equal(update.status, 200); assert.deepEqual(JSON.parse((await update.json()).variables), ["email"]);
  assert.equal((await item.DELETE(null, ctx(created.id))).status, 200);
  assert.equal(await db.template.count({ where: { id: created.id } }), 0);
});

await test("old HTML and independent text remain byte-exact when only the template name changes", async () => {
  const html = '<!-- exact legacy -->\r\n<style>p::after{content:"{name}"}</style>\r\n<p>{{name}}</p>';
  const old = await db.template.create({ data: { userId: owner, name: "Legacy", subject: "{{name}}", htmlContent: html, textContent: "Independent\r\nplain text", category: "legacy" } });
  const response = await item.PUT(req({ name: "Legacy renamed" }, "PUT"), ctx(old.id));
  assert.equal(response.status, 200); const next = await response.json();
  assert.equal(next.htmlContent, html); assert.equal(next.textContent, old.textContent); assert.equal(next.category, old.category);
});

await test("plain-text-only templates save correctly and invalid updates never erase valid content", async () => {
  const response = await list.POST(req({ name: "Plain", subject: "Hello", htmlContent: "", textContent: "Only plain {name}" }));
  assert.equal(response.status, 201); const plain = await response.json(); assert.equal(plain.htmlContent, "");
  assert.equal((await item.PUT(req({ textContent: "" }, "PUT"), ctx(plain.id))).status, 400);
  assert.equal((await db.template.findUnique({ where: { id: plain.id } })).textContent, "Only plain {name}");
  for (const invalid of [{ ...sample, name: [] }, { ...sample, subject: "bad\r\nheader" }, { ...sample, htmlContent: 9 }, { ...sample, category: {} }, { ...sample, htmlContent: "", textContent: "" }]) assert.equal((await list.POST(req(invalid))).status, 400);
  assert.equal((await list.POST(req("{"))).status, 400);
  assert.equal((await list.POST(req('"' + "x".repeat(512 * 1024) + '"'))).status, 413);
});

await test("global candidate API isolates users and rejects stale or simultaneous versions without lost updates", async () => {
  globalThis.__securityUser = { id: owner };
  assert.deepEqual(await (await globals.GET()).json(), { variables: [], version: 0 });
  const variables = [{ key: "开场", mode: "random", values: ["早上好", "下午好"] }];
  const saved = await globals.PUT(req({ variables, version: 0, userId: foreign }, "PUT"));
  assert.equal(saved.status, 200); assert.deepEqual(await saved.json(), { variables, version: 1 });
  assert.equal((await globals.PUT(req({ variables: [], version: 0 }, "PUT"))).status, 409);
  globalThis.__securityUser = { id: foreign };
  assert.deepEqual(await (await globals.GET()).json(), { variables: [], version: 0 });
  globalThis.__securityUser = { id: owner };
  const outcomes = await Promise.all([globals.PUT(req({ variables, version: 1 }, "PUT")), globals.PUT(req({ variables: [], version: 1 }, "PUT"))]);
  assert.deepEqual(outcomes.map(result => result.status).sort(), [200, 409]);
  assert.equal((await (await globals.GET()).json()).version, 2);
  assert.equal((await globals.PUT(req({ variables: [{ key: "name", mode: "random", values: ["x"] }], version: 2 }, "PUT"))).status, 400);
});

await test("template API stores candidate and rotated-subject arrays and clone preserves them", async () => {
  const candidates = [{ key: "产品", mode: "sequential", values: ["甲", "乙"] }];
  const response = await list.POST(req({ ...sample, candidateVariables: candidates, subjectVariants: ["第一 {{产品}}", "第二 {{隐藏字段}}"] }));
  assert.equal(response.status, 201); const created = await response.json();
  assert.equal(created.subject, "第一 {{产品}}"); assert.deepEqual(JSON.parse(created.candidateVariables), candidates);
  assert.ok(JSON.parse(created.variables).includes("隐藏字段"));
  const rename = await item.PUT(req({ name: "重命名" }, "PUT"), ctx(created.id));
  assert.equal(rename.status, 200); const renamed = await rename.json();
  assert.equal(renamed.candidateVariables, created.candidateVariables); assert.equal(renamed.subjectVariants, created.subjectVariants);
  const clone = await list.POST(req({ ...sample, name: "克隆", candidateVariables: JSON.parse(created.candidateVariables), subjectVariants: JSON.parse(created.subjectVariants) }));
  assert.equal(clone.status, 201); const cloned = await clone.json();
  assert.notEqual(cloned.id, created.id); assert.equal(cloned.subjectVariants, created.subjectVariants); assert.equal(cloned.candidateVariables, created.candidateVariables);
});

await test("contact import preview writes nothing and actual results distinguish new, changed, unchanged and invalid rows", async () => {
  const route = await import("../src/app/api/contacts/import/route.ts");
  const previewRoute = await import("../src/app/api/contacts/import/preview/route.ts");
  await db.contact.create({ data: { userId: owner, email: "keep@example.invalid", name: "Original", tags: '[ "a,b" ]', variables: '{ "legacy": {"keep":true} }' } });
  const input = [{ email: "keep@example.invalid", name: "Changed" }, { email: "new@example.invalid", name: "New" }, { email: "invalid" }];
  const before = await db.contact.count({ where: { userId: owner } });
  const preview = await previewRoute.POST(req(input)); assert.equal(preview.status, 200);
  const p = await preview.json(); assert.equal(p.newCount, 1); assert.equal(p.updateCount, 1); assert.equal(p.invalidCount, 1);
  assert.equal(await db.contact.count({ where: { userId: owner } }), before);
  const result = await route.POST(req(input)); assert.equal(result.status, 200); const r = await result.json();
  assert.equal(r.created, 1); assert.equal(r.updated, 1); assert.equal(r.failed, 1);
  const keep = await db.contact.findFirst({ where: { userId: owner, email: "keep@example.invalid" } });
  assert.equal(keep.tags, '[ "a,b" ]'); assert.equal(keep.variables, '{ "legacy": {"keep":true} }');
  const repeat = await (await route.POST(req(input.slice(0, 2)))).json(); assert.equal(repeat.unchanged, 2); assert.equal(repeat.imported, 0);
});

await test("account detection persists safe exact-configuration diagnostics, rejects foreign ownership and never sends a message", async () => {
  const nodemailer = (await import("nodemailer")).default;
  const { encryptCredential } = await import("../src/lib/credentials.ts");
  const { checkSavedAccount, accountConnectionChecks } = await import("../src/lib/account-check.ts");
  process.env.JWT_SECRET = "synthetic-detection-signature-key-at-least-32";
  process.env.CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 17).toString("base64");
  const secret = "synthetic-not-exported-code";
  const account = await db.account.create({ data: { userId: owner, name: "Check only", email: "check@example.invalid", host: "smtp.example.invalid", port: 465, secure: true, authUser: "check@example.invalid", authPass: encryptCredential(secret, { userId: owner, purpose: "smtp" }), enabled: false } });
  const previous = nodemailer.createTransport; let verifies = 0, sends = 0;
  nodemailer.createTransport = () => ({ async verify() { verifies++; return true; }, async sendMail() { sends++; throw new Error("must not send"); }, close() {} });
  try {
    await assert.rejects(checkSavedAccount(db, foreign, account.id), error => error.status === 404);
    const result = await checkSavedAccount(db, owner, account.id); assert.equal(result.success, true); assert.equal(result.connectionCheck.state, "passed"); assert.equal(verifies, 1); assert.equal(sends, 0);
    await assert.rejects(checkSavedAccount(db, owner, account.id), error => error.status === 429);
    assert.equal((await db.account.findUnique({ where: { id: account.id } })).enabled, true);
    assert.equal(result.autoEnabled, true);
    const { enableCheckedAccount } = await import("../src/lib/account-check.ts");
    assert.equal((await enableCheckedAccount(db, owner, account.id)).enabled, true);
    await db.account.update({ where: { id: account.id }, data: { enabled: false } });
    const detail = await db.auditLog.findFirst({ where: { userId: owner, action: "smtp_connection_check" } });
    assert.equal(detail.detail.includes(secret), false); assert.equal(detail.detail.includes("enc:v1:"), false); assert.equal(detail.detail.includes(account.authUser), false);
    const download = await import("../src/app/api/accounts/batch/template/route.ts");
    const csv = await download.GET(new Request("http://localhost/api/accounts/batch/template?kind=example&format=full")); assert.equal(csv.status, 200); assert.match(csv.headers.get("content-disposition"), /attachment/); const csvText = await csv.text(); assert.equal(csvText.includes(secret), false); assert.equal(csvText.includes(account.email), false); assert.ok(csvText.includes("发送间隔(秒)"));
    assert.equal((await download.GET(new Request("http://localhost/api/accounts/batch/template?kind=other"))).status, 400);
    const renamed = await db.account.update({ where: { id: account.id }, data: { name: "Renamed" } }); assert.equal((await accountConnectionChecks(db, owner, [renamed])).get(account.id).state, "passed");
    const changed = await db.account.update({ where: { id: account.id }, data: { host: "changed.example.invalid" } }); assert.equal((await accountConnectionChecks(db, owner, [changed])).get(account.id).state, "stale");
    const stored = JSON.parse(detail.detail); stored.startedAt = "2000-01-01T00:00:00.000Z"; await db.auditLog.update({ where: { id: detail.id }, data: { detail: JSON.stringify(stored) } });
    await db.account.update({ where: { id: account.id }, data: { enabled: true } });
    nodemailer.createTransport = () => ({ async verify() { throw Object.assign(new Error(secret), { code: "EAUTH", command: "AUTH PLAIN", response: secret }); }, close() {} });
    const rejected = await checkSavedAccount(db, owner, account.id); assert.equal(rejected.success, false); assert.equal(rejected.connectionCheck.state, "failed"); assert.equal(rejected.connectionCheck.code, "EAUTH"); assert.equal(JSON.stringify(rejected).includes(secret), false);
    assert.equal(rejected.autoDisabled, true); assert.equal((await db.account.findUnique({ where: { id: account.id } })).enabled, false); assert.match(rejected.connectionCheck.message, /自动停用/);
    const route = await import("../src/app/api/accounts/[id]/route.ts");
    assert.equal((await route.PUT(req({ enabled: true, requirePassedCheck: true }, "PUT"), ctx(account.id))).status, 409);
  } finally { nodemailer.createTransport = previous; }
});

await test("unknown checks keep accounts enabled and stale failing probes cannot disable a repaired connection", async () => {
  const nodemailer = (await import("nodemailer")).default, previous = nodemailer.createTransport;
  const { encryptCredential } = await import("../src/lib/credentials.ts"), { checkSavedAccount } = await import("../src/lib/account-check.ts");
  const create = email => db.account.create({ data: { userId: owner, name: "Race fixture", email, host: "smtp.example.invalid", port: 465, secure: true, authUser: email, authPass: encryptCredential("synthetic", { userId: owner, purpose: "smtp" }), enabled: true } });
  try {
    const unknown = await create("unknown@example.invalid");
    nodemailer.createTransport = () => ({ async verify() { throw Object.assign(new Error("synthetic temporary network"), { code: "ECONNRESET" }); }, close() {} });
    const timed = await checkSavedAccount(db, owner, unknown.id); assert.equal(timed.connectionCheck.state, "unknown"); assert.equal(timed.autoDisabled, false); assert.equal((await db.account.findUnique({ where: { id: unknown.id } })).enabled, true);
    const race = await create("race@example.invalid"); let failProbe, entered;
    const pending = new Promise((_, reject) => { failProbe = reject; }), started = new Promise(resolve => { entered = resolve; });
    nodemailer.createTransport = () => ({ verify() { entered(); return pending; }, close() {} });
    const running = checkSavedAccount(db, owner, race.id); await started;
    await db.account.update({ where: { id: race.id }, data: { host: "repaired.example.invalid" } });
    failProbe(Object.assign(new Error("old rejected"), { code: "EAUTH", command: "AUTH PLAIN", responseCode: 535 }));
    const late = await running; assert.equal(late.connectionCheck.state, "stale"); assert.equal(late.autoDisabled, false); assert.equal((await db.account.findUnique({ where: { id: race.id } })).enabled, true);
    const route = await import("../src/app/api/accounts/[id]/route.ts");
    await db.account.update({ where: { id: race.id }, data: { sendOwner: "synthetic-owner", sendLeaseUntil: new Date(Date.now() + 60000) } });
    assert.equal((await route.PUT(req({ enabled: false }, "PUT"), ctx(race.id))).status, 409);
    assert.equal((await route.DELETE(null, ctx(race.id))).status, 409);
  } finally { nodemailer.createTransport = previous; }
});

await test("account proxy CRUD preserves credentials, isolates ownership and invalidates previous connection checks", async () => {
  const routes = await import("../src/app/api/accounts/route.ts"), route = await import("../src/app/api/accounts/[id]/route.ts");
  const { checkSavedAccount } = await import("../src/lib/account-check.ts");
  const nodemailer = (await import("nodemailer")).default, previous = nodemailer.createTransport;
  nodemailer.createTransport = () => ({ async verify() { return true; }, close() {} });
  const secret = "synthetic-proxy-private-secret";
  const proxy = { protocol: "http", host: "proxy.example.invalid", port: 3128, username: "proxy-user", password: secret };
  try {
    globalThis.__securityUser = { id: owner };
    const createdResponse = await routes.POST(req({ name: "Proxy CRUD", email: "proxy-crud@example.invalid", host: "smtp.example.invalid", authUser: "smtp-user", authPass: "smtp-synthetic", enabled: false, proxy }));
    assert.equal(createdResponse.status, 201); const created = await createdResponse.json(); assert.equal(created.proxy.hasPassword, true); assert.equal(Object.hasOwn(created, "proxyConfig"), false); assert.equal(JSON.stringify(created).includes(secret), false); assert.equal(JSON.stringify(created).includes("enc:v1:"), false);
    const raw = await db.account.findUnique({ where: { id: created.id } }); assert.equal(raw.proxyConfig.includes(secret), false);
    assert.equal((await checkSavedAccount(db, owner, created.id)).connectionCheck.state, "passed");
    const rename = await route.PUT(req({ name: "Renamed proxy" }, "PUT"), ctx(created.id)); assert.equal(rename.status, 200); assert.equal((await rename.json()).connectionCheck.state, "passed"); assert.equal((await db.account.findUnique({ where: { id: created.id } })).proxyConfig, raw.proxyConfig);
    assert.equal((await route.PUT(req({ proxy: { ...proxy, password: "" } }, "PUT"), ctx(created.id))).status, 200); assert.equal((await db.account.findUnique({ where: { id: created.id } })).proxyConfig, raw.proxyConfig);
    assert.equal((await route.PUT(req({ proxy: { ...proxy, host: "changed.example.invalid", password: "" } }, "PUT"), ctx(created.id))).status, 400);
    assert.equal((await route.PUT(req({ proxyConfig: "injected" }, "PUT"), ctx(created.id))).status, 400);
    globalThis.__securityUser = { id: foreign }; assert.equal((await route.PUT(req({ proxy: null }, "PUT"), ctx(created.id))).status, 404); globalThis.__securityUser = { id: owner };
    const changed = await route.PUT(req({ proxy: { ...proxy, host: "changed.example.invalid", password: "new-proxy-secret" } }, "PUT"), ctx(created.id)); assert.equal(changed.status, 200); assert.equal((await changed.json()).connectionCheck.state, "stale");
    const removed = await route.PUT(req({ proxy: null }, "PUT"), ctx(created.id)); assert.equal(removed.status, 200); assert.equal((await removed.json()).proxy, null); assert.equal((await db.account.findUnique({ where: { id: created.id } })).proxyConfig, null);
    const listed = await (await routes.GET()).text(); assert.equal(listed.includes(secret), false); assert.equal(listed.includes("new-proxy-secret"), false); assert.equal(listed.includes('"proxyConfig"'), false);
  } finally { nodemailer.createTransport = previous; globalThis.__securityUser = { id: owner }; }
});

await test("optional seed adds the new presets without rewriting existing same-name templates", async () => {
  const existing = await db.template.create({ data: { userId: owner, name: "商务介绍", subject: "Preserve my original", htmlContent: "<p>preserve</p>", textContent: "preserve" } });
  assert.equal((await seed.POST()).status, 200);
  const stored = await db.template.findUnique({ where: { id: existing.id } }); assert.deepEqual(stored, existing);
  const before = await db.template.count({ where: { userId: owner } });
  const repeat = await seed.POST(); assert.equal(repeat.status, 200); assert.equal((await repeat.json()).created, 0);
  assert.equal(await db.template.count({ where: { userId: owner } }), before);
  assert.equal(await db.template.count({ where: { userId: foreign } }), 0);
});
