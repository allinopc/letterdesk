import assert from "node:assert/strict";
import { test } from "node:test";
import nodemailer from "nodemailer";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { once } from "node:events";

const syntheticKey = Buffer.alloc(32, 11).toString("base64");
process.env.CREDENTIAL_ENCRYPTION_KEY = syntheticKey;
process.env.DEEPSEEK_API_KEY = "synthetic-shared-key";
const accounts = [];
const settings = [];
globalThis.__securityUser = { id: "A" };
const same = (left, right) => left instanceof Date && right instanceof Date ? left.getTime() === right.getTime() : left === right;
const matches = (row, where) => Object.entries(where).every(([key, value]) => {
  if (key === "OR") return value.some(part => matches(row, part));
  if (value && typeof value === "object" && !(value instanceof Date)) {
    if (Object.hasOwn(value, "lte")) return row[key] != null && row[key] <= value.lte;
    if (Object.hasOwn(value, "gt")) return row[key] != null && row[key] > value.gt;
  }
  return same(row[key], value);
});
const apply = (row, data) => { for (const [key, value] of Object.entries(data)) row[key] = value && typeof value === "object" && Object.hasOwn(value, "increment") ? (row[key] || 0) + value.increment : value; return row; };
const delegate = (rows) => ({
  async findUnique({ where }) { return rows.find((row) => matches(row, where)) || null; },
  async findUniqueOrThrow({ where }) { const row = rows.find(item => matches(item, where)); assert.ok(row); return row; },
  async findMany({ where = {}, cursor, skip = 0, take = 100 } = {}) {
    const filtered = rows.filter((row) => matches(row, where));
    const start = cursor ? filtered.findIndex((row) => row.id === cursor.id) + skip : 0;
    return filtered.slice(start, start + take);
  },
  async create({ data }) { const row = { id: String(rows.length + 1), enabled: true, quotaVersion: 0, updatedAt: new Date(), proxyId: null, proxyConfig: null, sendOwner: null, sendLeaseUntil: null, ...data }; rows.push(row); return row; },
  async update({ where, data }) { const row = rows.find((item) => matches(item, where)); assert.ok(row); apply(row, data); return row; },
  async updateMany({ where, data }) { const selected = rows.filter((item) => matches(item, where)); selected.forEach((row) => apply(row, data)); return { count: selected.length }; },
  async upsert({ where, create, update }) { const row = rows.find((item) => matches(item, where)); if (row) { Object.assign(row, update); return row; } return this.create({ data: create }); },
});
globalThis.__securityDb = { sendRecord: { async groupBy() { return []; } }, account: delegate(accounts), accountGroup: delegate([]), accountCheckSettings: delegate([]), setting: delegate(settings), auditLog: delegate([]), user: { async update() { return { id: "A" }; } }, async $transaction(work) { return work(globalThis.__securityDb); } };
const credentials = await import("../src/lib/credentials.ts");
const smtpContext = { userId: "A", purpose: "smtp" };
const { CredentialError } = credentials;
const encryptCredential = (value, context = smtpContext) => credentials.encryptCredential(value, context);
const decryptCredential = (value, context = smtpContext) => credentials.decryptCredential(value, context);
const credentialForStorage = (value, previous) => credentials.credentialForStorage(value, smtpContext, previous);
const accountsRoute = await import("../src/app/api/accounts/route.ts");
const accountRoute = await import("../src/app/api/accounts/[id]/route.ts");
const settingsRoute = await import("../src/app/api/settings/route.ts");
const { getAiConfig } = await import("../src/lib/ai.ts");
const { sendEmail, testConnection, createSmtpDeadline } = await import("../src/lib/mailer.ts");
const { migrateCredentials } = await import("../src/lib/credential-migration.ts");
const { NextRequest } = await import("next/server.js");
const request = (body, method = "PUT") => new NextRequest("http://localhost/api/test", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const params = { params: Promise.resolve({ id: "1" }) };
const secret = "synthetic-private-smtp-password";

test("AES-GCM uses randomized authenticated ciphertext and refuses wrong key/tampering", () => {
  const first = encryptCredential(secret); const second = encryptCredential(secret);
  assert.match(first, /^enc:v1:/); assert.notEqual(first, second); assert.equal(first.includes(secret), false);
  assert.equal(decryptCredential(first), secret);
  assert.throws(() => decryptCredential(first, { userId: "B", purpose: "smtp" }), CredentialError);
  assert.throws(() => decryptCredential(first, { userId: "A", purpose: "ai" }), CredentialError);
  const parts = first.split(":"); parts[3] = (parts[3][0] === "A" ? "B" : "A") + parts[3].slice(1);
  assert.throws(() => decryptCredential(parts.join(":")), CredentialError);
  process.env.CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 12).toString("base64");
  assert.throws(() => decryptCredential(first), CredentialError);
  process.env.CREDENTIAL_ENCRYPTION_KEY = syntheticKey;
  assert.throws(() => encryptCredential(first), (error) => error.status === 400);
  assert.equal(decryptCredential("legacy-synthetic-password"), "legacy-synthetic-password");
});

test("missing or malformed encryption key refuses nonempty writes with 503", async () => {
  for (const value of ["", "bad", Buffer.alloc(16).toString("base64")]) {
    process.env.CREDENTIAL_ENCRYPTION_KEY = value;
    assert.throws(() => encryptCredential(secret), (error) => error.status === 503);
    const response = await accountsRoute.POST(request({ name: "SMTP", email: "a@example.invalid", host: "smtp.invalid", authUser: "user", authPass: secret }, "POST"));
    assert.equal(response.status, 503); assert.equal(accounts.length, 0);
  }
  process.env.CREDENTIAL_ENCRYPTION_KEY = syntheticKey;
});

test("account API encrypts writes and never returns plaintext or ciphertext", async () => {
  const response = await accountsRoute.POST(request({ name: "SMTP", email: "a@example.invalid", host: "smtp.invalid", authUser: "user", authPass: secret }, "POST"));
  assert.equal(response.status, 201);
  const safe = await response.json(); assert.equal(safe.hasAuthPass, true); assert.equal("authPass" in safe, false);
  assert.equal(decryptCredential(accounts[0].authPass), secret);
  for (const res of [await accountsRoute.GET(), await accountRoute.GET(request({}), params)]) {
    const text = await res.text(); assert.equal(text.includes(secret), false); assert.equal(text.includes("enc:v1:"), false);
  }
  const old = accounts[0].authPass;
  for (const body of [{ name: "renamed" }, { authPass: "" }]) {
    assert.equal((await accountRoute.PUT(request(body), params)).status, 200); assert.equal(accounts[0].authPass, old);
  }
  assert.equal((await accountRoute.PUT(request({ authPass: old }), params)).status, 400);
  globalThis.__securityUser = { id: "B" };
  assert.equal((await accountRoute.GET(request({}), params)).status, 404);
  globalThis.__securityUser = { id: "A" };
});

test("account numeric and boolean inputs reject invalid POST/PUT values with 400", async () => {
  const base = { name: "SMTP", email: "a@example.invalid", host: "smtp.invalid", authUser: "user", authPass: secret };
  for (const invalid of [{ dailyLimit: -1 }, { hourlyLimit: 1.5 }, { sendInterval: 999 }, { sendInterval: 86400001 }, { weight: 0 }, { weight: 10001 }, { port: 0 }, { port: 65536 }, { secure: "true" }, { enabled: 0 }]) {
    assert.equal((await accountsRoute.POST(request({ ...base, ...invalid }, "POST"))).status, 400);
    assert.equal((await accountRoute.PUT(request(invalid), params)).status, 400);
  }
  assert.equal((await accountRoute.PUT(request({ dailyLimit: 0, hourlyLimit: 0, weight: 10000, sendInterval: 86400000, port: 65535, secure: false }), params)).status, 200);
  const previous = accounts[0].dailyLimit;
  await accountRoute.PUT(request({ name: "keep numeric" }), params); assert.equal(accounts[0].dailyLimit, previous);
});

test("SMTP clear requires disabled account and cannot silently enable missing credentials", async () => {
  assert.equal((await accountRoute.PUT(request({ clearAuthPass: true, enabled: "false" }), params)).status, 400);
  assert.equal((await accountRoute.PUT(request({ clearAuthPass: true }), params)).status, 400);
  assert.equal((await accountRoute.PUT(request({ clearAuthPass: true, enabled: false }), params)).status, 200);
  assert.equal(accounts[0].authPass, ""); assert.equal(accounts[0].enabled, false);
  assert.equal((await accountRoute.PUT(request({ enabled: true }), params)).status, 400);
  await accountRoute.PUT(request({ authPass: secret, enabled: true }), params);
});

test("mailer and connection test decrypt only server-side and do not echo SMTP error secrets", async () => {
  const original = nodemailer.createTransport;
  let captures = 0;
  nodemailer.createTransport = (options) => {
    assert.equal(options.auth.pass, secret); captures++;
    return { async sendMail() { return { accepted: ["to@example.invalid"], rejected: [], response: "250 2.0.0 accepted locally", messageId: "<synthetic@example.invalid>" }; }, async verify() {} };
  };
  try {
    assert.equal((await sendEmail(accounts[0], "to@example.invalid", "subject", "html")).success, true);
    assert.equal((await testConnection(accounts[0])).success, true); assert.equal(captures, 2);
    nodemailer.createTransport = () => { throw new Error(secret); };
    assert.equal((await testConnection(accounts[0])).error.includes(secret), false);
    process.env.CREDENTIAL_ENCRYPTION_KEY = "";
    await assert.rejects(testConnection(accounts[0]), (error) => error.status === 503);
    assert.equal((await accountRoute.POST(new NextRequest("http://localhost/api/accounts/1?action=test", { method: "POST" }), params)).status, 503);
  } finally { nodemailer.createTransport = original; process.env.CREDENTIAL_ENCRYPTION_KEY = syntheticKey; }
});

test("SMTP failures distinguish rejected mail from uncertain DATA without leaking errors", async () => {
  const original = nodemailer.createTransport;
  try {
    for (const [metadata, uncertain] of [
      [{ code: "EAUTH" }, false], [{ responseCode: 451, command: "DATA" }, false],
      [{ responseCode: 550 }, false], [{ code: "ECONNREFUSED", command: "CONN" }, false],
      [{ code: "ETIMEDOUT", command: "CONN" }, false],
      [{ code: "ETIMEDOUT", command: "DATA" }, true], [{ code: "ECONNRESET", command: "DATA" }, true], [{}, true],
    ]) {
      nodemailer.createTransport = () => ({ async sendMail() { throw Object.assign(new Error(secret), metadata); } });
      const result = await sendEmail(accounts[0], "to@example.invalid", "subject", "html");
      assert.equal(result.success, false); assert.equal(result.uncertain, uncertain); assert.equal(result.error.includes(secret), false);
    }
  } finally { nodemailer.createTransport = original; }
});

test("real local SMTP accepts a message through the bounded socket transport", async () => {
  let acceptedMessages = 0;
  const peers = new Set();
  const server = createTcpServer((socket) => {
    peers.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => peers.delete(socket));
    socket.setEncoding("utf8");
    socket.write("220 local.test ESMTP\r\n");
    let buffer = "";
    let dataMode = false;
    socket.on("data", (chunk) => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (dataMode) {
          if (line === ".") { dataMode = false; acceptedMessages++; socket.write("250 accepted locally\r\n"); }
        } else if (/^(EHLO|HELO)/i.test(line)) socket.write("250-local.test\r\n250 AUTH PLAIN\r\n");
        else if (/^AUTH /i.test(line)) socket.write("235 authenticated\r\n");
        else if (/^(MAIL FROM|RCPT TO|RSET)/i.test(line)) socket.write("250 OK\r\n");
        else if (/^DATA$/i.test(line)) { dataMode = true; socket.write("354 end with dot\r\n"); }
        else if (/^QUIT$/i.test(line)) socket.end("221 bye\r\n");
        else socket.write("250 OK\r\n");
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const result = await sendEmail({ ...accounts[0], host: "127.0.0.1", port: server.address().port, secure: false },
      "to@example.invalid", "Synthetic local test", "<p>Local only</p>", "Local only");
    assert.equal(result.success, true);
    assert.equal(acceptedMessages, 1);
  } finally {
    for (const socket of peers) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("absolute SMTP deadline destroys a real slow-drip socket", async () => {
  let accepted;
  const connected = new Promise((resolve) => { accepted = resolve; });
  const server = createTcpServer((socket) => {
    const interval = setInterval(() => socket.write("220-still waiting\r\n"), 5);
    socket.on("error", () => {});
    socket.once("close", () => clearInterval(interval));
    accepted(socket);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const guard = createSmtpDeadline(100);
  const timeoutResult = guard.deadline.catch((error) => error);
  try {
    const client = await new Promise((resolve, reject) => {
      guard.getSocket({ host: "127.0.0.1", port: server.address().port }, (error, value) => {
        if (error) reject(error); else resolve(value.connection);
      });
    });
    client.resume();
    const peer = await connected;
    const clientClosed = once(client, "close");
    const peerClosed = new Promise((resolve) => peer.once("close", resolve));
    const error = await timeoutResult;
    assert.equal(error.code, "ETIMEDOUT");
    await clientClosed;
    await peerClosed;
    assert.equal(client.destroyed, true);
  } finally {
    guard.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("settings merges existing encrypted key before custom URL validation and never exports key", async () => {
  const server = createServer((_req, res) => res.end("{}")); server.listen(0, "127.0.0.1"); await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/v1`;
  process.env.AI_PRIVATE_BASE_URL_ALLOWLIST = base;
  try {
    let response = await settingsRoute.PUT(request({ aiApiKey: "synthetic-own-ai", aiBaseUrl: base, theme: "light" }));
    assert.equal(response.status, 200); const publicData = await response.json(); assert.equal(publicData.hasAiApiKey, true); assert.equal("aiApiKey" in publicData, false);
    const before = JSON.parse(settings[0].data).aiApiKey; assert.match(before, /^enc:v1:/);
    assert.equal((await settingsRoute.PUT(request({ aiApiKey: "", theme: "dark" }))).status, 200);
    assert.equal(JSON.parse(settings[0].data).aiApiKey, before);
    assert.equal((await getAiConfig("A")).apiKey, "synthetic-own-ai");
    assert.equal((await getAiConfig("A")).baseUrl, base);
    const exported = await (await settingsRoute.GET()).text(); assert.equal(exported.includes("synthetic-own-ai"), false); assert.equal(exported.includes("enc:v1:"), false);
    process.env.CREDENTIAL_ENCRYPTION_KEY = "";
    assert.equal((await settingsRoute.PUT(request({ aiApiKey: "new-own-key" }))).status, 503);
    await assert.rejects(getAiConfig("A"), (error) => error.status === 503);
    process.env.CREDENTIAL_ENCRYPTION_KEY = syntheticKey;
    assert.equal((await settingsRoute.PUT(request({ aiApiKey: before }))).status, 400);
    assert.equal((await settingsRoute.PUT(request({ clearAiApiKey: true }))).status, 400);
    assert.equal((await settingsRoute.PUT(request({ clearAiApiKey: true, aiBaseUrl: "" }))).status, 200);
    assert.equal((await getAiConfig("A")).apiKey, "synthetic-shared-key");
    assert.equal((await settingsRoute.GET()).status, 200);
    assert.equal((await settingsRoute.PUT(request({ aiBaseUrl: base }))).status, 400);
  } finally { process.env.AI_PRIVATE_BASE_URL_ALLOWLIST = ""; server.close(); await once(server, "close"); }
});

test("retired AI introduction cannot generate text or issue an outbound request", async () => {
  const route = await import("../src/app/api/ai/intro-letter/route.ts");
  const oldFetch = globalThis.fetch; let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error("no outbound calls after retirement"); };
  try {
    const result = await route.POST();
    assert.equal(result.status, 410); assert.match((await result.json()).error, /移除/); assert.equal(calls, 0);
  } finally { globalThis.fetch = oldFetch; }
});

test("normal settings saves preserve retired encrypted AI configuration without network or decryption", async () => {
  const old = settings[0].data, originalFetch = globalThis.fetch; let calls = 0;
  const archived = "enc:v1:synthetic-retired-value-without-valid-key";
  settings[0].data = JSON.stringify({ theme: "light", aiApiKey: archived, aiBaseUrl: "http://legacy.example.invalid/v1", aiModel: "archived" });
  globalThis.fetch = async () => { calls++; throw new Error("retired feature must not make requests"); };
  try {
    const response = await settingsRoute.PUT(request({ theme: "dark" })); assert.equal(response.status, 200);
    const stored = JSON.parse(settings[0].data); assert.equal(stored.aiApiKey, archived); assert.equal(stored.aiBaseUrl, "http://legacy.example.invalid/v1"); assert.equal(stored.theme, "dark"); assert.equal(calls, 0);
  } finally { settings[0].data = old; globalThis.fetch = originalFetch; }
});

test("settings writes validate whitelisted public fields without exposing retired AI secrets", async () => {
  const before = settings[0].data;
  for (const body of [{ unexpected: "pollute" }, { spamWords: "not-an-array" }, { unsubscribeLink: "yes" }, { theme: "blue" }, { footerHtml: 7 }, { language: "en" }]) {
    assert.equal((await settingsRoute.PUT(request(body))).status, 400);
  }
  const allowed = await settingsRoute.PUT(request({ theme: "system", spamWords: ["synthetic-word"], unsubscribeLink: true, footerHtml: "<p>synthetic footer</p>" }));
  assert.equal(allowed.status, 200);
  const stored = JSON.parse(settings[0].data);
  assert.equal(stored.theme, "system"); assert.deepEqual(stored.spamWords, ["synthetic-word"]); assert.equal(stored.unsubscribeLink, true); assert.equal(stored.footerHtml, "<p>synthetic footer</p>");
  settings[0].data = before;
});

test("retired integration settings never reappear in responses or saved imports", async () => {
  const old = JSON.parse(settings[0].data);
  settings[0].data = JSON.stringify({ ...old, cardResearchUrl: "http://retired.example.invalid", customPreference: "keep-me" });
  const loaded = await (await settingsRoute.GET()).json();
  assert.equal("cardResearchUrl" in loaded, false);
  assert.equal(loaded.customPreference, "keep-me");
  const response = await settingsRoute.PUT(request({ cardResearchUrl: "http://do-not-connect.example.invalid", theme: "light" }));
  assert.equal(response.status, 200);
  assert.equal("cardResearchUrl" in await response.json(), false);
  const stored = JSON.parse(settings[0].data);
  assert.equal("cardResearchUrl" in stored, false);
  assert.equal(stored.customPreference, "keep-me");
});

test("legacy credential migration is dry-run by default, scoped CAS and idempotent", async () => {
  accounts.push({ id: "2", userId: "A", authPass: "legacy-account" });
  settings.push({ id: "2", userId: "B", data: JSON.stringify({ aiApiKey: "legacy-ai" }) });
  const dry = await migrateCredentials(globalThis.__securityDb); assert.equal(dry.applied, false); assert.equal(dry.accounts, 1); assert.equal(dry.settings, 1);
  assert.equal(accounts[1].authPass, "legacy-account");
  const applied = await migrateCredentials(globalThis.__securityDb, true); assert.equal(applied.accounts, 1); assert.equal(applied.settings, 1);
  assert.equal(decryptCredential(accounts[1].authPass), "legacy-account");
  const again = await migrateCredentials(globalThis.__securityDb, true); assert.equal(again.accounts, 0); assert.equal(again.settings, 0);
  assert.equal(credentialForStorage("", accounts[0].authPass), accounts[0].authPass);
});
