import assert from "node:assert/strict";
import { test, after } from "node:test";
import { mkdtemp, rm, truncate, unlink, symlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import nodemailer from "nodemailer";

const storage = await mkdtemp(join(tmpdir(), "email-security-"));
process.env.UPLOAD_DIR = storage;
process.env.AI_PRIVATE_BASE_URL_ALLOWLIST = "";
// Synthetic credentials only. No application environment files or real services are used.
process.env.CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.DEEPSEEK_API_KEY = "synthetic-shared-key";
process.env.DEEPSEEK_BASE_URL = "https://shared.example/v1";
const contacts = [];
let tail = Promise.resolve();
let lockCount = 0;
let task;
globalThis.__securityUser = { id: "A" };
globalThis.__securityDb = {
  async $transaction(callback) {
    // Strict adapter: models the DB user-row write lock, validates every tenant predicate.
    let release;
    const previous = tail;
    tail = new Promise((resolve) => { release = resolve; });
    await previous;
    let lockedUser;
    const tx = {
      template: globalThis.__securityDb.template,
      account: globalThis.__securityDb.account,
      contactGroup: globalThis.__securityDb.contactGroup,
      task: globalThis.__securityDb.task,
      user: { async update({ where, data }) { assert.equal(data.id, where.id); lockedUser = where.id; lockCount++; } },
      contact: {
        async findFirst({ where }) {
          assert.equal(where.userId, lockedUser); assert.ok(where.groupId === null || where.groupId === `group-${lockedUser}`);
          return contacts.find((c) => c.userId === where.userId && c.email === where.email && c.groupId === where.groupId);
        },
        async update({ where, data }) {
          assert.equal(where.userId, lockedUser); assert.ok(where.groupId === null || where.groupId === `group-${lockedUser}`);
          const item = contacts.find((c) => c.id === where.id && c.userId === where.userId);
          assert.ok(item); Object.assign(item, Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined))); return item;
        },
        async create({ data }) { assert.equal(data.userId, lockedUser); const item = { ...data, id: String(contacts.length) }; contacts.push(item); return item; },
        async findMany({ where }) {
          assert.equal(where.userId, lockedUser); assert.ok(where.groupId === null || where.groupId === `group-${lockedUser}`);
          assert.ok(Array.isArray(where.email.in));
          return contacts.filter(item => item.userId === where.userId && item.groupId === where.groupId && where.email.in.includes(item.email)).sort((a, b) => a.id.localeCompare(b.id)).map(item => ({ ...item }));
        },
        async createMany({ data }) { for (const row of data) { assert.equal(row.userId, lockedUser); assert.ok(row.groupId === null || row.groupId === `group-${lockedUser}`); assert.equal(contacts.some(item => item.userId === row.userId && item.email === row.email && item.groupId === row.groupId), false); contacts.push({ ...row }); } return { count: data.length }; },
        async updateMany({ where, data }) { assert.equal(where.userId, lockedUser); assert.ok(where.groupId === null || where.groupId === `group-${lockedUser}`); const matched = contacts.filter(item => Object.entries(where).every(([key, value]) => item[key] === value)); matched.forEach(item => Object.assign(item, data)); return { count: matched.length }; },
      },
    };
    try { return await callback(tx); } finally { release(); }
  },
  contact: {
    async create({ data }) { const item = { ...data, id: `contact-${contacts.length}` }; contacts.push(item); return item; },
    async findUnique({ where }) { assert.ok(where.userId); return contacts.find(item => item.id === where.id && item.userId === where.userId) ?? null; },
    async update({ where, data }) {
      assert.ok(where.userId);
      const item = contacts.find(item => item.id === where.id && item.userId === where.userId);
      assert.ok(item); Object.assign(item, Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined))); return item;
    },
    async upsert({ where, create, update }) {
      assert.equal(where.userId, create.userId);
      const existing = contacts.find(item => item.userId === where.userId && item.email === where.email_groupId.email && item.groupId === where.email_groupId.groupId);
      if (existing) { Object.assign(existing, Object.fromEntries(Object.entries(update).filter(([, value]) => value !== undefined))); return existing; }
      const item = { ...create, id: `contact-${contacts.length}` }; contacts.push(item); return item;
    },
  },
  contactGroup: { async findFirst({ where }) { return where.id === `group-${where.userId}` ? { id: where.id } : null; }, async findMany({ where }) { assert.ok(where.userId); return where.id.in.filter(id => id === `group-${where.userId}`).map(id => ({ id })); } },
  template: { async findFirst({ where }) { return { id: where.id, userId: where.userId, subject: "test", htmlContent: "body" }; } },
  account: { async count({ where }) { return where.id.in.length; } },
  task: {
    async findFirst({ where }) { return task?.id === where.id && task?.userId === where.userId ? task : null; },
    async findUnique({ where }) { return task?.userId === where.userId ? task : null; },
    async findUniqueOrThrow({ where }) { assert.equal(task?.id, where.id); return task; },
    async create({ data }) { task = { id: "task", ...data }; return task; },
    async update({ data }) { Object.assign(task, data); return task; },
  },
  setting: { async findUnique() { return null; } },
  auditLog: { async create() {} },
};
const attachments = await import("../src/lib/attachments.ts");
const { readUploadForm } = await import("../src/lib/upload-body.ts");
const { resolveAiConfig, AiInputError } = await import("../src/lib/ai-config.ts");
const { validateAiTarget, postAiJson, isPublicAiAddress } = await import("../src/lib/ai-http.ts");
const { importUngroupedContact } = await import("../src/lib/ungrouped-contact.ts");
const { sendEmail } = await import("../src/lib/mailer.ts");
const { encryptCredential } = await import("../src/lib/credentials.ts");
const { NextRequest } = await import("next/server.js");
const uploadRoute = await import("../src/app/api/upload/route.ts");
const taskRoute = await import("../src/app/api/tasks/route.ts");
const taskIdRoute = await import("../src/app/api/tasks/[id]/route.ts");
const importRoute = await import("../src/app/api/contacts/import/route.ts");
const contactRoute = await import("../src/app/api/contacts/route.ts");
const contactIdRoute = await import("../src/app/api/contacts/[id]/route.ts");
const contactVariables = await import("../src/lib/contact-variables.ts");
const settingsRoute = await import("../src/app/api/settings/route.ts");
const { startTaskSend } = await import("../src/lib/sender.ts");
const jsonRequest = (path, body, method = "POST") => new NextRequest(`http://localhost${path}`, {
  method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});
after(async () => { await rm(storage, { recursive: true, force: true }); });

let ownReference;
test("upload reference is private, canonical and sends only approved buffers", async () => {
  const form = new FormData(); form.set("file", new File(["private payload"], "test.txt"));
  const response = await uploadRoute.POST(new NextRequest("http://localhost/api/upload", { method: "POST", body: form }));
  assert.equal(response.status, 200); ownReference = await response.json();
  assert.equal(ownReference.path, undefined); assert.match(ownReference.attachmentId, /^[a-f0-9-]{36}$/);
  const approved = await attachments.resolveAttachments("A", [{ ...ownReference, filename: "forged.txt" }]);
  assert.equal(approved[0].filename, "test.txt"); assert.equal(approved[0].content.toString(), "private payload");
  const original = nodemailer.createTransport;
  let captured;
  nodemailer.createTransport = (options) => {
    assert.equal(options.disableFileAccess, true); assert.equal(options.disableUrlAccess, true);
    return { async sendMail(mail) { captured = mail; return { accepted: ["to@example.invalid"], rejected: [], response: "250 2.0.0 accepted locally", messageId: "<synthetic@example.invalid>" }; } };
  };
  try {
    const result = await sendEmail({ name: "test", email: "test@example.invalid", userId: "A", authPass: encryptCredential("synthetic-smtp", { userId: "A", purpose: "smtp" }) }, "to@example.invalid", "test", "test", undefined, undefined, approved);
    assert.equal(result.success, true); assert.equal(captured.disableFileAccess, true); assert.equal(captured.disableUrlAccess, true);
    assert.deepEqual(Object.keys(captured.attachments[0]).sort(), ["content", "filename"]);
  } finally { nodemailer.createTransport = original; }
});

test("chunked upload body is bounded before multipart parsing", async () => {
  let cancelled = false;
  const request = new Request("http://localhost/upload", {
    method: "POST", duplex: "half", headers: { "Content-Type": "multipart/form-data; boundary=test" },
    body: new ReadableStream({
      pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); },
      cancel() { cancelled = true; },
    }),
  });
  await assert.rejects(readUploadForm(request), /25MB/); assert.equal(cancelled, true);
});

test("arbitrary local/remote paths, malformed IDs and cross-user references reject at task API", async () => {
  for (const entry of [
    { filename: "secret", path: "/etc/passwd" }, { filename: "secret", path: "http://169.254.169.254/" },
    { attachmentId: "../../secret" }, { ...ownReference, path: "/etc/passwd" },
  ]) {
    const response = await taskRoute.POST(jsonRequest("/api/tasks", { name: "test", templateId: "template", accountIds: ["account"], attachments: [entry] }));
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /附件/);
  }
  globalThis.__securityUser = { id: "B" };
  const denied = await taskRoute.POST(jsonRequest("/api/tasks", { name: "test", templateId: "template", accountIds: ["account"], attachments: [ownReference] }));
  assert.equal(denied.status, 400); assert.match((await denied.json()).error, /附件/);
  globalThis.__securityUser = { id: "A" };
  const allowed = await taskRoute.POST(jsonRequest("/api/tasks", { name: "test", templateId: "template", accountIds: ["account"], attachments: [ownReference] }));
  assert.equal(allowed.status, 201);
  const deniedUpdate = await taskIdRoute.PUT(jsonRequest("/api/tasks/task", { attachments: [{ path: "/etc/passwd" }] }, "PUT"), { params: Promise.resolve({ id: "task" }) });
  assert.equal(deniedUpdate.status, 400); assert.match((await deniedUpdate.json()).error, /附件/);
});

test("legacy path task refuses to start with re-upload message", async () => {
  task = { id: "task", userId: "A", status: "pending", attachments: JSON.stringify([{ filename: "legacy", path: "/etc/passwd" }]) };
  const result = await taskIdRoute.POST(new NextRequest("http://localhost/api/tasks/task?action=start", { method: "POST" }), { params: Promise.resolve({ id: "task" }) });
  assert.equal(result.status, 400); assert.match((await result.json()).error, /重新上传/); assert.equal(task.status, "pending");
});

test("queue entry rejects legacy references before enqueue or SMTP", async () => {
  await assert.rejects(startTaskSend("task", "A"), (error) => error instanceof attachments.AttachmentError && /重新上传/.test(error.message));
  assert.equal(task.status, "pending");
});

test("bounded attachment reader rejects oversized disk content and symlink", async () => {
  const ref = await attachments.saveAttachment("A", "large.txt", Buffer.from("small"));
  const owner = createHash("sha256").update("A").digest("hex");
  const file = join(storage, owner, ref.attachmentId, "content");
  await truncate(file, attachments.MAX_ATTACHMENT_BYTES + 1);
  await assert.rejects(attachments.resolveAttachments("A", [ref]), attachments.AttachmentError);
  await unlink(file);
  try { await symlink(join(storage, "missing"), file); } catch (error) { if (error.code === "EPERM") return; throw error; }
  await assert.rejects(attachments.resolveAttachments("A", [ref]), attachments.AttachmentError);
});

test("JSON contact import preserves tenant isolation and concurrency", async () => {
  globalThis.__securityUser = { id: "A" };
  const own = await importRoute.POST(jsonRequest("/api/contacts/import", [{ email: "same@example.invalid", name: "A original" }]));
  assert.equal(own.status, 200);
  globalThis.__securityUser = { id: "B" };
  const foreign = await importRoute.POST(jsonRequest("/api/contacts/import", [{ email: "same@example.invalid", name: "B import" }]));
  assert.equal(foreign.status, 200);
  assert.equal(contacts.find((c) => c.userId === "A").name, "A original");
  assert.equal(contacts.find((c) => c.userId === "B").name, "B import");
  const concurrent = Array.from({ length: 8 }, () => importUngroupedContact(globalThis.__securityDb, "A", "repeat@example.invalid", { name: "repeat" }, { name: "updated" }));
  await Promise.all(concurrent);
  assert.equal(contacts.filter((c) => c.userId === "A" && c.email === "repeat@example.invalid").length, 1);
  assert.equal(lockCount, 10);
  globalThis.__securityUser = { id: "A" };
});

test("contact variable inputs reject invalid shapes and limits at all write routes before writes", async () => {
  const initialCount = contacts.length;
  const invalid = [null, [], "text", { "bad key": "private-value" }, { "1start": "x" }, { ["k".repeat(81)]: "x" },
    { nested: { secret: "private-value" } }, { list: ["x"] }, { empty: null }, { long: "x".repeat(10001) },
    Object.fromEntries(Array.from({ length: 101 }, (_, index) => [`k${index}`, "x"])),
    Object.fromEntries(Array.from({ length: 11 }, (_, index) => [`k${index}`, "中".repeat(10000)]))];
  for (const variables of invalid) {
    const responses = [
      await contactRoute.POST(jsonRequest("/api/contacts", { email: "invalid@example.invalid", variables })),
      await contactIdRoute.PUT(jsonRequest("/api/contacts/missing", { variables }, "PUT"), { params: Promise.resolve({ id: "missing" }) }),
      await importRoute.POST(jsonRequest("/api/contacts/import", [{ email: "should-not-write@example.invalid" }, { email: "invalid@example.invalid", variables }])),
    ];
    for (const response of responses) {
      assert.equal(response.status, 400);
      const { error } = await response.json();
      assert.match(error, /变量/); assert.doesNotMatch(error, /private-value|invalid@example|prisma|stack/i);
    }
  }
  assert.equal(contacts.length, initialCount);
  assert.throws(() => contactVariables.serializeContactVariables({ n: Infinity }), contactVariables.ContactVariablesError);
  assert.throws(() => contactVariables.serializeContactVariables({ n: NaN }), contactVariables.ContactVariablesError);
  assert.throws(() => contactVariables.serializeContactVariables(new Date()), contactVariables.ContactVariablesError);
});

test("contact create and update preserve scalar variable types, Unicode keys and omitted legacy bytes", async () => {
  const variables = { product: "见信 <b>&", 行业: "软件", "a.b-c": "", _count: 8, active: false };
  const response = await contactRoute.POST(jsonRequest("/api/contacts", { email: "variables@example.invalid", variables }));
  assert.equal(response.status, 201);
  const created = await response.json();
  assert.deepEqual(JSON.parse(created.variables), variables);
  const params = { params: Promise.resolve({ id: created.id }) };
  const changed = await contactIdRoute.PUT(jsonRequest("/api/contacts/id", { variables: { product: "更新", active: true } }, "PUT"), params);
  assert.equal(changed.status, 200); assert.deepEqual(JSON.parse((await changed.json()).variables), { product: "更新", active: true });
  const legacy = ' {"name":"历史覆盖", "bad key": {"a":1}, "count":2} ';
  contacts.find(item => item.id === created.id).variables = legacy;
  const ordinary = await contactIdRoute.PUT(jsonRequest("/api/contacts/id", { name: "新姓名" }, "PUT"), params);
  assert.equal(ordinary.status, 200); assert.equal((await ordinary.json()).variables, legacy);
  globalThis.__securityUser = { id: "B" };
  const denied = await contactIdRoute.PUT(jsonRequest("/api/contacts/id", { variables: { product: "外部" } }, "PUT"), params);
  assert.equal(denied.status, 404); assert.equal(contacts.find(item => item.id === created.id).variables, legacy);
  globalThis.__securityUser = { id: "A" };
  const cleared = await contactIdRoute.PUT(jsonRequest("/api/contacts/id", { variables: {} }, "PUT"), params);
  assert.equal(cleared.status, 200); assert.equal((await cleared.json()).variables, "{}");
});

test("contact import preserves omitted variables and explicitly updates both grouped and ungrouped contacts", async () => {
  for (const groupId of [null, "group-A"]) {
    const email = groupId ? "grouped-vars@example.invalid" : "ungrouped-vars@example.invalid";
    const variables = { product: "原值", count: 3, active: true };
    const first = await importRoute.POST(jsonRequest("/api/contacts/import", [{ email, groupId, variables }]));
    assert.equal(first.status, 200); assert.equal((await first.json()).imported, 1);
    const saved = contacts.find(item => item.email === email && item.userId === "A");
    assert.deepEqual(JSON.parse(saved.variables), variables);
    const legacy = ' {"bad key":{"a":1},"name":"历史值"} ';
    saved.variables = legacy;
    const second = await importRoute.POST(jsonRequest("/api/contacts/import", [{ email, groupId, name: "普通更新" }]));
    assert.equal((await second.json()).imported, 1); assert.equal(saved.variables, legacy);
    const third = await importRoute.POST(jsonRequest("/api/contacts/import", [{ email, groupId, variables: { 行业: "软件" } }]));
    assert.equal((await third.json()).imported, 1); assert.deepEqual(JSON.parse(saved.variables), { 行业: "软件" });
  }
});

test("variable editor and import mappings preserve original values and refuse ambiguous or builtin keys", () => {
  const rows = contactVariables.readContactVariableRows('{"count":3,"active":false,"product":"见信"}');
  assert.equal(rows.blocked, false);
  assert.deepEqual(contactVariables.contactVariablesFromRows(rows.rows), { count: 3, active: false, product: "见信" });
  for (const raw of ['{"nested":{"x":1}}', '{"name":"覆盖"}', '{"bad key":"值"}', "broken", "[]"]) {
    assert.equal(contactVariables.readContactVariableRows(raw).blocked, true);
  }
  assert.equal(contactVariables.contactVariablesFromImportRow({ email: "a@example.invalid", unknown: "ignored" }), undefined);
  assert.deepEqual(contactVariables.contactVariablesFromImportRow({ "var.product": "见信", "变量.行业": "软件" }), { product: "见信", 行业: "软件" });
  assert.throws(() => contactVariables.contactVariablesFromImportRow({ "var.product": "a", "变量.product": "b" }), /重复/);
  assert.throws(() => contactVariables.validateContactVariableImportHeaders(["email", "var.product", "var.product"]), /重复/);
  assert.throws(() => contactVariables.validateContactVariableImportHeaders(["var.product", "变量.product"]), /重复/);
  assert.doesNotThrow(() => contactVariables.validateContactVariableImportHeaders(["email", "var.product", "变量.行业"]));
  for (const key of ["name", "email", "customer"]) assert.throws(() => contactVariables.contactVariablesFromImportRow({ [`var.${key}`]: "x" }), /内置/);
  assert.throws(() => contactVariables.contactVariablesFromRows([{ key: "", value: "x" }]), /变量名/);
  assert.deepEqual(JSON.parse(contactVariables.serializeContactVariables(JSON.parse('{"__proto__":"safe","constructor":"safe"}'))), JSON.parse('{"__proto__":"safe","constructor":"safe"}'));
});

test("contact CSV parser preserves Chinese quoted commas, escaped quotes and multiline variable values", async () => {
  const source = '\uFEFFname,email,var.product,变量.说明\r\n"小林",lin@example.invalid,"见信,专业版","第一行写""你好""\n第二行,继续"\r\n\r\n';
  const rows = await contactVariables.parseContactCsvText(source);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], { name: "小林", email: "lin@example.invalid", "var.product": "见信,专业版", "变量.说明": '第一行写"你好"\n第二行,继续' });
  assert.deepEqual(contactVariables.contactVariablesFromImportRow(rows[0]), { product: "见信,专业版", 说明: '第一行写"你好"\n第二行,继续' });
  const spaces = await contactVariables.parseContactCsvText('email,var.product\na@example.invalid,"  保留首尾空白  "');
  assert.equal(spaces[0]["var.product"], "  保留首尾空白  ");
});

test("contact CSV parser rejects duplicate raw variable headers and returns only safe Chinese errors", async () => {
  for (const headers of ["email,var.product,var.product", "email,var.product,变量.product"]) {
    await assert.rejects(contactVariables.parseContactCsvText(`${headers}\na@example.invalid,私密原值,第二值`), /变量名不能重复/);
  }
  for (const source of ['email,var.product\na@example.invalid,"私密原值', 'email,var.product\na@example.invalid,私密原值,多余列']) {
    await assert.rejects(contactVariables.parseContactCsvText(source), error => {
      assert.match(error.message, /CSV/); assert.doesNotMatch(error.message, /私密原值|example.invalid|多余列/); return true;
    });
  }
});

test("retired CardResearch route is absent and cannot make outbound requests", async () => {
  const routePath = fileURLToPath(new URL("../src/app/api/contacts/import-cardresearch/route.ts", import.meta.url));
  assert.equal(existsSync(routePath), false);
  const originalFetch = globalThis.fetch;
  let outbound = false;
  globalThis.fetch = async () => { outbound = true; throw new Error("unexpected outbound request"); };
  try {
    await assert.rejects(import(pathToFileURL(routePath).href), /Cannot find|ENOENT|module/i);
    assert.equal(outbound, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("shared key never combines with a custom destination, invalid settings return 400", async () => {
  assert.throws(() => resolveAiConfig({ aiBaseUrl: "https://custom.example/v1" }), AiInputError);
  const config = resolveAiConfig({ aiBaseUrl: "https://custom.example/v1", aiApiKey: "own-key" });
  assert.equal(config.apiKey, "own-key"); assert.equal(resolveAiConfig({}).apiKey, "synthetic-shared-key");
  for (const body of [{ aiBaseUrl: "https://custom.example/v1" }, { aiBaseUrl: "file:///etc/passwd", aiApiKey: "own" }, { aiBaseUrl: "http://169.254.169.254", aiApiKey: "own" }]) {
    const response = await settingsRoute.PUT(jsonRequest("/api/settings", body, "PUT"));
    assert.equal(response.status, 400); assert.match((await response.json()).error, /AI|HTTP/);
  }
});

test("private/metadata/IP-mapped targets denied by default and exact allowlist cannot open metadata", async () => {
  for (const host of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "[::1]", "[::ffff:7f00:1]", "[64:ff9b::7f00:1]"]) {
    await assert.rejects(validateAiTarget(`http://${host}/v1`), AiInputError);
  }
  assert.equal(isPublicAiAddress("8.8.8.8"), true); assert.equal(isPublicAiAddress("::ffff:8.8.8.8"), false);
  process.env.AI_PRIVATE_BASE_URL_ALLOWLIST = "http://169.254.169.254/v1";
  await assert.rejects(validateAiTarget("http://169.254.169.254/v1"), AiInputError);
  process.env.AI_PRIVATE_BASE_URL_ALLOWLIST = "";
});

test("local LLM requires exact operator allowlist and redirect never forwards Authorization", async () => {
  let destinationRequests = 0; let receivedAuth;
  const destination = createServer((_req, res) => { destinationRequests++; res.end("{}"); });
  destination.listen(0, "127.0.0.1"); await once(destination, "listening");
  const source = createServer((req, res) => {
    receivedAuth = req.headers.authorization;
    if (req.url.startsWith("/redirect/")) { res.writeHead(307, { Location: `http://127.0.0.1:${destination.address().port}/steal` }); res.end(); }
    else { res.setHeader("Content-Type", "application/json"); res.end('{"ok":true}'); }
  });
  source.listen(0, "localhost"); await once(source, "listening");
  const base = `http://localhost:${source.address().port}`;
  try {
    process.env.AI_PRIVATE_BASE_URL_ALLOWLIST = `${base}/v1,${base}/redirect`;
    await assert.rejects(validateAiTarget(`${base}/other`), AiInputError);
    assert.deepEqual(await postAiJson(`${base}/v1`, "own-key", { model: "test" }), { ok: true });
    assert.equal(receivedAuth, "Bearer own-key");
    await assert.rejects(postAiJson(`${base}/redirect`, "own-key", {}), /重定向/);
    assert.equal(destinationRequests, 0);
  } finally {
    process.env.AI_PRIVATE_BASE_URL_ALLOWLIST = "";
    source.close(); destination.close(); await Promise.all([once(source, "close"), once(destination, "close")]);
  }
});
