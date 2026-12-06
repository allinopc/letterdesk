import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:net";

await test("downloaded account examples match parser units and contain only synthetic disabled data", async () => {
  const { accountBatchTemplate } = await import("../src/lib/account-batch-template.ts");
  const { parseAccountBatchText } = await import("../src/lib/account-batch-parser.ts");
  const { prepareBatchRows } = await import("../src/lib/account-batch.ts");
  const blank = accountBatchTemplate("blank"); assert.ok(blank.startsWith("\uFEFF")); assert.equal(blank.trim().split(/\r?\n/).length, 1);
  const example = await parseAccountBatchText(accountBatchTemplate("example"), "csv"); assert.deepEqual(example.issues, []);
  const ready = prepareBatchRows({ rows: example.rows }); assert.deepEqual(ready.topLevelErrors, []); assert.equal(ready.rows[0].errors.length, 0);
  assert.equal(ready.rows[0].resolved.enabled, false); assert.equal(ready.rows[0].resolved.sendInterval, 3000); assert.ok(ready.rows[0].resolved.email.endsWith("@qq.com") || ready.rows[0].resolved.email.endsWith("@163.com"));
});

await test("connection diagnostics bind the exact SMTP configuration and never expose credentials", async () => {
  process.env.JWT_SECRET = "synthetic-check-hmac-secret-at-least-32-chars";
  const { connectionFingerprint, safeConnectionCheck, currentConnectionCheck } = await import("../src/lib/account-check.ts");
  const account = { id: "a", userId: "u", email: "sender@example.invalid", host: "smtp.example.invalid", port: 465, secure: true, authUser: "private-user", authPass: "very-private-encrypted-password" };
  const diagnostic = safeConnectionCheck(account, { success: false, status: "failed", uncertain: false, error: account.authPass, smtp: { phase: "AUTH", code: "EAUTH", response: account.authPass } }, new Date("2026-12-04T12:00:00Z"));
  assert.equal(JSON.stringify(diagnostic).includes(account.authPass), false); assert.equal(JSON.stringify(diagnostic).includes(account.authUser), false);
  assert.equal(diagnostic.state, "failed"); assert.equal(currentConnectionCheck(account, diagnostic).state, "failed");
  assert.equal(currentConnectionCheck({ ...account, host: "changed.example.invalid" }, diagnostic).state, "stale");
  assert.equal(connectionFingerprint({ ...account, name: "changed" }), connectionFingerprint(account));
});

await test("SMTP verification authenticates against an isolated server without MAIL, RCPT or DATA", async () => {
  const commands = [], sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket); socket.on("close", () => sockets.delete(socket)); socket.write("220 isolated ESMTP\r\n"); let buffer = "", auth = false;
    socket.on("data", chunk => { buffer += chunk; let end; while ((end = buffer.indexOf("\r\n")) >= 0) { const line = buffer.slice(0, end); buffer = buffer.slice(end + 2); commands.push(line.split(" ")[0]); if (line.startsWith("EHLO")) socket.write("250-isolated\r\n250 AUTH PLAIN\r\n"); else if (line.startsWith("AUTH PLAIN")) { auth = true; socket.write("235 2.7.0 accepted\r\n"); } else if (line === "QUIT") socket.end("221 Bye\r\n"); else socket.write(auth ? "250 OK\r\n" : "500 unexpected\r\n"); } });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    process.env.CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    const { encryptCredential } = await import("../src/lib/credentials.ts"); const { testConnection } = await import("../src/lib/mailer.ts");
    const result = await testConnection({ userId: "isolated", host: "127.0.0.1", port: server.address().port, secure: false, authUser: "synthetic", authPass: encryptCredential("synthetic-code", { userId: "isolated", purpose: "smtp" }) });
    assert.equal(result.success, true); assert.ok(commands.includes("AUTH")); assert.equal(commands.some(command => ["MAIL", "RCPT", "DATA"].includes(command)), false);
  } finally { for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); }
});
