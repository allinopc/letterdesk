import assert from "node:assert/strict";
import { test } from "node:test";
import nodemailer from "nodemailer";
import { createServer as createTcpServer } from "node:net";
import { once } from "node:events";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeSendStatus, describeSendError, smtpReceiptSummary, sendReceiptFields, escapeSendLogCsvCell } from "../src/lib/send-queue/error-catalog.ts";
import { sendEmail, SMTP_SEND_DEADLINE_MS, SMTP_SOCKET_TIMEOUT_MS } from "../src/lib/mailer.ts";
import { createServer as createTlsServer, TLSSocket, createSecureContext } from "node:tls";

// Generate a short-lived TLS identity for this isolated test process only.
// No shared private key is stored in the repository or trusted by production.
function createEphemeralTlsFixture() {
  const directory = mkdtempSync(join(tmpdir(), "letterdesk-smtp-tls-"));
  const privateKeyPath = join(directory, "key.pem"), certificatePath = join(directory, "cert.pem");
  try {
    execFileSync("openssl", ["req", "-new", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", privateKeyPath, "-out", certificatePath, "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost", "-days", "1"], { stdio: "pipe", env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
    return { key: readFileSync(privateKeyPath), cert: readFileSync(certificatePath) };
  } catch {
    throw new Error("Generating the isolated SMTP TLS fixture requires OpenSSL on PATH.");
  } finally {
    for (const file of [privateKeyPath, certificatePath]) {
      try { unlinkSync(file); } catch (error) { if (!["ENOENT", "EBUSY", "EPERM"].includes(error.code)) throw error; }
    }
    try { rmdirSync(directory); } catch (error) { if (!["ENOENT", "EBUSY", "EPERM", "ENOTEMPTY"].includes(error.code)) throw error; }
  }
}
const { key: tlsKey, cert: tlsCert } = createEphemeralTlsFixture();

const key = Buffer.alloc(32, 31).toString("base64");
process.env.CREDENTIAL_ENCRYPTION_KEY = key;
const secret = "smtp-password-do-not-persist";
const account = { id: "smtp-test", userId: "owner", name: "Synthetic", email: "sender@example.invalid", host: "127.0.0.1", port: 2525, secure: false, authUser: "sender@example.invalid", authPass: "", replyTo: null };
const encrypted = await import("../src/lib/credentials.ts").then(({ encryptCredential }) => encryptCredential(secret, { userId: "owner", purpose: "smtp" }));
account.authPass = encrypted;
const originalCreate = nodemailer.createTransport;

await test("UI status and diagnostic formatting never turn queued, sending or unknown into failure or fabricated success", () => {
  for (const [status, label] of [["queued", "待发送"], ["sending", "发送中"], ["unknown", "结果未知，需核对"], ["failed", "失败"], ["pending", "历史待核对"]]) assert.equal(describeSendStatus({ status }).label, label);
  assert.match(describeSendStatus({ status: "success" }).label, /历史/);
  const success = { status: "success", smtpPhase: "DATA", smtpResponseCode: 250, smtpMessageId: "<synthetic@example.invalid>" };
  assert.equal(describeSendStatus(success).label, "SMTP已接受");
  assert.equal(describeSendError(success), null); assert.equal(smtpReceiptSummary({}), "历史记录未留回执");
  const failed = { status: "failed", smtpPhase: "AUTH", smtpCode: "EAUTH", smtpResponseCode: 535, smtpResponse: "535 5.7.8 Authentication denied" };
  assert.match(describeSendError(failed), /认证/); assert.ok(sendReceiptFields(failed).some(field => field.value === "535"));
  assert.equal(escapeSendLogCsvCell('a,"b"'), '"a,""b"""'); assert.equal(escapeSendLogCsvCell("=1+1"), '"\'=1+1"');
});

await test("success requires Nodemailer to confirm our exact recipient and final SMTP acceptance", async () => {
  for (const [info, expected] of [
    [{ accepted: ["to@example.invalid"], rejected: [], response: "250 2.0.0 queued as synthetic-id", messageId: "<synthetic@example.invalid>" }, "success"],
    [{ accepted: [], rejected: ["to@example.invalid"], response: "250 accepted other recipient", messageId: "<synthetic@example.invalid>" }, "failed"],
    // Missing acceptance for our target is incomplete evidence, not proof of rejection.
    [{ accepted: ["someone-else@example.invalid"], rejected: [], response: "250 queued", messageId: "<synthetic@example.invalid>" }, "unknown"],
    [{ accepted: ["to@example.invalid"], rejected: ["to@example.invalid"], response: "250 queued", messageId: "<synthetic@example.invalid>" }, "unknown"],
    [{ accepted: ["to@example.invalid"], rejected: ["another@example.invalid"], rejectedErrors: [{ responseCode: 451, response: "451 temporary failure", command: "RCPT TO" }], response: "250 queued other accepted recipient", messageId: "<synthetic@example.invalid>" }, "success"],
    [{ accepted: ["to@example.invalid"], rejected: [], response: "451 temporary failure", messageId: "<synthetic@example.invalid>" }, "failed"],
    [{ accepted: ["to@example.invalid"], rejected: [], response: "", messageId: "<synthetic@example.invalid>" }, "unknown"],
    [{ accepted: ["to@example.invalid"], rejected: [], response: "250 queued", messageId: "" }, "unknown"],
  ]) {
    nodemailer.createTransport = () => ({ async sendMail() { return info; }, close() {} });
    const result = await sendEmail(account, "to@example.invalid", "subject", "safe body");
    assert.equal(result.status, expected, JSON.stringify({ result, expected }));
    if (expected === "failed") assert.equal(result.uncertain, false);
    if (expected === "unknown") assert.equal(result.uncertain, true);
    if (expected === "success") assert.equal(result.smtp.responseCode, 250);
  }
});

await test("SMTP errors preserve safe protocol code and stage, but never echo credentials or SMTP AUTH lines", async () => {
  for (const [metadata, code, phase, expected] of [
    [{ code: "EAUTH", command: "AUTH", responseCode: 535, response: "535 5.7.8 Invalid credentials" }, "EAUTH", "AUTH", "failed"],
    [{ code: "EENVELOPE", command: "RCPT TO", responseCode: 550, response: "550 recipient rejected" }, "EENVELOPE", "RCPT_TO", "failed"],
    [{ code: "EMESSAGE", command: "DATA", responseCode: 554, response: "554 message rejected" }, "EMESSAGE", "DATA", "failed"],
    [{ code: "ECONNRESET", command: "DATA" }, "ECONNRESET", "DATA", "unknown"],
    [{ code: "ECONNREFUSED", command: "CONN" }, "ECONNREFUSED", "CONNECT", "failed"],
  ]) {
    nodemailer.createTransport = () => ({ async sendMail() { throw Object.assign(new Error(`private ${secret} AUTH PLAIN dXNlcjpzZWNyZXQ= to@example.invalid`), metadata); }, close() {} });
    const result = await sendEmail(account, "to@example.invalid", "subject", "safe body");
    assert.equal(result.status, expected, JSON.stringify(result));
    assert.equal(result.uncertain, expected === "unknown", JSON.stringify(result));
    assert.equal(result.smtp.code, code);
    assert.equal(result.smtp.phase, phase);
    const serialized = JSON.stringify(result);
    for (const forbidden of [secret, "dXNlcjpzZWNyZXQ=", "to@example.invalid", "private "]) assert.equal(serialized.includes(forbidden), false);
  }
});
nodemailer.createTransport = originalCreate;

await test("transport always uses one envelope recipient and never treats missing info as success", async () => {
  let calls = 0;
  nodemailer.createTransport = (options) => {
    assert.equal(options.debug, false); assert.equal(options.transactionLog, true);
    assert.ok(options.greetingTimeout >= 300000); assert.ok(options.socketTimeout >= 600000);
    assert.ok(SMTP_SEND_DEADLINE_MS > SMTP_SOCKET_TIMEOUT_MS);
    return { async sendMail(mail) { calls++; assert.deepEqual(mail.envelope.to, ["to@example.invalid"]); return undefined; }, close() {} };
  };
  try {
    const missing = await sendEmail(account, "to@example.invalid", "subject", "body");
    assert.equal(missing.status, "unknown");
    const multi = await sendEmail(account, "one@example.invalid,two@example.invalid", "subject", "body");
    assert.equal(multi.status, "failed"); assert.equal(multi.smtp.code, "RECIPIENT_INVALID"); assert.equal(calls, 1);
  } finally { nodemailer.createTransport = originalCreate; }
});

async function fakeSmtp({ mailCode = 250, rcptCode = 250, dataFinal = 250, disconnectAfterData = false, authCode = 235, disconnectAt = "", pipelining = false, silentGreeting = false, silentFinal = false, tlsMode = "", brokenPipeline = false } = {}) {
  let accepted = 0, rcptSeen = false, dataStarted = false;
  const peers = new Set();
  const onConnection = (connection) => {
    let socket = connection;
    peers.add(socket); socket.on("error", () => {}); socket.once("close", () => peers.delete(socket)); socket.setEncoding("utf8");
    if (disconnectAt === "GREETING") { socket.destroy(); return; }
    if (silentGreeting) return;
    socket.write("220 local.test ESMTP\r\n");
    let buffer = "", inData = false;
    const receive = chunk => {
      buffer += chunk; let end;
      while ((end = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            if (disconnectAfterData) { dataStarted = true; socket.destroy(); }
            else if (!silentFinal) { if (dataFinal >= 200 && dataFinal < 300) accepted++; socket.write(`${dataFinal} ${dataFinal === 250 ? "2.0.0 queued synthetic" : "5.7.1 rejected synthetic"}\r\n`); }
          }
        } else if (/^STARTTLS$/i.test(line)) {
          socket.write("220 Ready for TLS\r\n"); socket.removeListener("data", receive);
          socket = new TLSSocket(socket, { isServer: true, secureContext: createSecureContext({ key: tlsKey, cert: tlsCert }) });
          peers.add(socket); socket.on("error", () => {}); socket.once("close", () => peers.delete(socket)); socket.setEncoding("utf8"); socket.on("data", receive);
        } else if (/^(EHLO|HELO)/i.test(line)) socket.write(`250-local.test\r\n${tlsMode === "starttls" && !socket.encrypted ? "250-STARTTLS\r\n" : ""}${pipelining ? "250-PIPELINING\r\n" : ""}250 AUTH PLAIN\r\n`);
        else if (/^AUTH /i.test(line)) { if (disconnectAt === "AUTH") socket.destroy(); else socket.write(`${authCode} ${authCode === 235 ? "authenticated" : "5.7.8 authentication rejected"}\r\n`); }
        else if (/^MAIL FROM:/i.test(line)) { if (disconnectAt === "MAIL_FROM") socket.destroy(); else socket.write(`${mailCode} sender ${mailCode === 250 ? "ok" : "rejected"}\r\n`); }
        else if (/^RCPT TO:/i.test(line)) { rcptSeen = true; if (disconnectAt === "RCPT_TO") socket.destroy(); else socket.write(`${rcptCode} ${rcptCode === 250 ? "2.1.5 recipient ok" : "5.1.1 rejected"}\r\n`); }
        else if (/^DATA$/i.test(line)) { dataStarted = true; if (disconnectAt === "DATA_COMMAND") socket.destroy(); else if ((mailCode === 250 && rcptCode === 250) || brokenPipeline) { inData = true; socket.write("354 send message\r\n"); } else socket.write("503 no accepted recipients\r\n"); }
        else if (/^RSET$/i.test(line)) socket.write("250 reset\r\n");
        else if (/^QUIT$/i.test(line)) socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      }
    };
    socket.on("data", receive);
  };
  const server = tlsMode === "implicit" ? createTlsServer({ key: tlsKey, cert: tlsCert }, onConnection) : createTcpServer(onConnection);
  server.on("tlsClientError", () => {});
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  return { port: server.address().port, get accepted() { return accepted; }, get rcptSeen() { return rcptSeen; }, get dataStarted() { return dataStarted; }, async close() { for (const peer of peers) peer.destroy(); await new Promise(resolve => server.close(resolve)); } };
}

await test("real isolated SMTP RCPT rejection is failed and never enters DATA", async () => {
  const smtp = await fakeSmtp({ rcptCode: 550 });
  try {
    const result = await sendEmail({ ...account, port: smtp.port }, "to@example.invalid", "subject", "body");
    assert.equal(result.status, "failed", JSON.stringify(result)); assert.equal(result.smtp.phase, "RCPT_TO", JSON.stringify(result)); assert.equal(result.smtp.responseCode, 550, JSON.stringify(result)); assert.equal(result.smtp.response, "550 5.1.1 rejected", JSON.stringify(result));
    assert.equal(smtp.rcptSeen, true); assert.equal(smtp.dataStarted, false); assert.equal(smtp.accepted, 0);
  } finally { await smtp.close(); }
});

await test("real isolated SMTP final DATA rejection is failed with its SMTP code", async () => {
  const smtp = await fakeSmtp({ dataFinal: 554 });
  try {
    const result = await sendEmail({ ...account, port: smtp.port }, "to@example.invalid", "subject", "body");
    assert.equal(result.status, "failed", JSON.stringify(result)); assert.equal(result.smtp.phase, "DATA"); assert.equal(result.smtp.responseCode, 554); assert.equal(result.smtp.code, "EMESSAGE"); assert.ok(result.smtp.response?.includes("554"));
    assert.equal(smtp.dataStarted, true); assert.equal(smtp.accepted, 0);
  } finally { await smtp.close(); }
});

await test("real isolated SMTP final DATA acceptance is success with server message id", async () => {
  const smtp = await fakeSmtp();
  try {
    const result = await sendEmail({ ...account, port: smtp.port }, "to@example.invalid", "subject", "body");
    assert.equal(result.status, "success"); assert.equal(result.smtp.phase, "DATA"); assert.equal(result.smtp.responseCode, 250);
    assert.match(result.smtp.messageId, /^<[^>]+>$/); assert.equal(smtp.accepted, 1);
  } finally { await smtp.close(); }
});

await test("real isolated SMTP disconnect after DATA body is unknown, never a false failure", async () => {
  const smtp = await fakeSmtp({ disconnectAfterData: true });
  try {
    const result = await sendEmail({ ...account, port: smtp.port }, "to@example.invalid", "subject", "body");
    assert.equal(result.status, "unknown", JSON.stringify(result)); assert.equal(result.smtp.phase, "DATA"); assert.equal(result.uncertain, true);
  } finally { await smtp.close(); }
});

await test("real SMTP authentication and pre-DATA disconnects fail at their actual stage", async () => {
  for (const [options, phase, smtpCode] of [
    [{ authCode: 535 }, "AUTH", 535], [{ disconnectAt: "AUTH" }, "AUTH", undefined],
    [{ disconnectAt: "RCPT_TO" }, "RCPT_TO", undefined], [{ disconnectAt: "DATA_COMMAND" }, "DATA", undefined],
    [{ rcptCode: 450 }, "RCPT_TO", 450], [{ dataFinal: 451 }, "DATA", 451],
  ]) {
    const smtp = await fakeSmtp(options);
    try {
      const result = await sendEmail({ ...account, port: smtp.port }, "to@example.invalid", "subject", "body");
      assert.equal(result.status, "failed", JSON.stringify(result)); assert.equal(result.smtp.phase, phase);
      assert.equal(result.smtp.responseCode, smtpCode); assert.equal(smtp.accepted, 0);
    } finally { await smtp.close(); }
  }
});

await test("PIPELINING does not confuse RCPT replies with the final DATA acceptance", async () => {
  for (const disconnectAfterData of [false, true]) {
    const smtp = await fakeSmtp({ pipelining: true, disconnectAfterData });
    try {
      const result = await sendEmail({ ...account, port: smtp.port }, "to@example.invalid", "subject", "body");
      assert.equal(result.status, disconnectAfterData ? "unknown" : "success", JSON.stringify(result));
      assert.equal(result.smtp.phase, "DATA");
    } finally { await smtp.close(); }
  }
});

await test("even a broken PIPELINING server returning 354 cannot move an explicit MAIL/RCPT rejection to DATA", async () => {
  for (const [options, phase, code] of [[{ mailCode: 550, brokenPipeline: true, pipelining: true }, "MAIL_FROM", 550], [{ rcptCode: 451, brokenPipeline: true, pipelining: true }, "RCPT_TO", 451]]) {
    const smtp = await fakeSmtp(options);
    try {
      const result = await sendEmail({ ...account, port: smtp.port }, "to@example.invalid", "subject", "body");
      assert.equal(result.status, "failed", JSON.stringify(result)); assert.equal(result.smtp.phase, phase); assert.equal(result.smtp.responseCode, code);
    } finally { await smtp.close(); }
  }
});

await test("actual greeting and final-reply timeouts distinguish not-submitted from unknown", async () => {
  // Shorten only the transport timeouts, preserving the production progress observer and real sockets.
  nodemailer.createTransport = options => originalCreate({ ...options, greetingTimeout: 100, socketTimeout: 100 });
  try {
    for (const [options, expected, phase] of [[{ silentGreeting: true }, "failed", "GREETING"], [{ silentFinal: true }, "unknown", "DATA"]]) {
      const smtp = await fakeSmtp(options);
      try {
        const result = await sendEmail({ ...account, port: smtp.port }, "to@example.invalid", "subject", "body");
        assert.equal(result.status, expected, JSON.stringify(result)); assert.equal(result.smtp.phase, phase);
        assert.equal(result.smtp.code, "ETIMEDOUT"); assert.equal(result.smtp.responseCode, undefined);
      } finally { await smtp.close(); }
    }
  } finally { nodemailer.createTransport = originalCreate; }
});

await test("implicit TLS and STARTTLS preserve final SMTP acceptance and reject untrusted certificates", async () => {
  for (const tlsMode of ["implicit", "starttls"]) {
    const smtp = await fakeSmtp({ tlsMode });
    try {
      // Test-only CA trust: production transport continues to use the operating system trust store.
      nodemailer.createTransport = options => originalCreate({ ...options, tls: { ca: tlsCert, servername: "localhost" } });
      const accepted = await sendEmail({ ...account, port: smtp.port, secure: tlsMode === "implicit" }, "to@example.invalid", "TLS subject", "body");
      assert.equal(accepted.status, "success", JSON.stringify(accepted)); assert.equal(accepted.smtp.responseCode, 250);
      nodemailer.createTransport = originalCreate;
      const refused = await sendEmail({ ...account, port: smtp.port, secure: tlsMode === "implicit" }, "to@example.invalid", "TLS subject", "body");
      assert.equal(refused.status, "failed", JSON.stringify(refused)); assert.equal(refused.smtp.phase, "TLS");
    } finally { nodemailer.createTransport = originalCreate; await smtp.close(); }
  }
});

await test("server responses are bounded and never retain raw secrets or authentication content", async () => {
  nodemailer.createTransport = () => ({ async sendMail() { throw Object.assign(new Error("do not persist"), { code: "EAUTH", command: "AUTH PLAIN", responseCode: 535, response: `535 5.7.8 ${secret} to@example.invalid AUTH PLAIN dXNlcjpzZWNyZXQ= ${"x".repeat(500)}` }); }, close() {} });
  try {
    const result = await sendEmail(account, "to@example.invalid", "subject", "body");
    const serialized = JSON.stringify(result);
    for (const value of [secret, "to@example.invalid", "dXNlcjpzZWNyZXQ="]) assert.equal(serialized.includes(value), false);
    assert.ok(result.smtp.response.length <= 240); assert.equal(result.smtp.responseCode, 535);
  } finally { nodemailer.createTransport = originalCreate; }
});

nodemailer.createTransport = originalCreate;
