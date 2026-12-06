import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer, createConnection } from "node:net";
import { once } from "node:events";
import { openSmtpProxyTunnel } from "../src/lib/smtp-proxy.ts";
import { sendEmail, testConnection, createSmtpDeadline } from "../src/lib/mailer.ts";
import { storeAccountProxy } from "../src/lib/account-proxy.ts";
import { encryptCredential } from "../src/lib/credentials.ts";
import nodemailer from "nodemailer";
import { readFileSync } from "node:fs";
import { createServer as createTlsServer, TLSSocket, createSecureContext } from "node:tls";

process.env.CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 64).toString("base64");
const smtpSecret = "synthetic-smtp-secret";
const syntheticAccount = { id: "proxy-smtp", userId: "proxy-owner", name: "Synthetic", email: "sender@example.invalid", host: "smtp.synthetic.invalid", port: 2525, secure: false, authUser: "sender@example.invalid", authPass: encryptCredential(smtpSecret, { userId: "proxy-owner", purpose: "smtp" }), replyTo: null };
const sockets = new Set();
async function localServer(handle) {
  const server = createServer(socket => {
    sockets.add(socket); socket.on("error", () => {}); socket.once("close", () => sockets.delete(socket)); handle(socket);
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  return { port: server.address().port, async close() { for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); } };
}
const proxyOptions = (port, protocol = "http", auth = false) => ({ protocol, host: "127.0.0.1", port, ...(auth ? { username: "proxy-user", password: "synthetic-proxy-secret" } : {}) });
const target = { host: "smtp.synthetic.invalid", port: 2525 };
function receive(socket, parse) {
  let buffer = Buffer.alloc(0);
  const handler = chunk => { buffer = Buffer.concat([buffer, chunk]); const used = parse(buffer); if (used) { buffer = buffer.subarray(used); } };
  socket.on("data", handler); return () => socket.removeListener("data", handler);
}
async function readGreeting(socket) {
  const received = once(socket, "data"); socket.resume(); return (await received)[0].toString();
}

await test("HTTP CONNECT fragments, IDNA authority and coalesced greeting preserve exact bytes", { timeout: 3000 }, async () => {
  let request = "";
  const proxy = await localServer(socket => receive(socket, data => {
    request += data.toString();
    if (!request.includes("\r\n\r\n")) return data.length;
    socket.write("HTTP/1.1 200 Connection");
    setImmediate(() => socket.write(" established\r\nX-Test: synthetic\r\n\r\n220 synthetic SMTP\r\n"));
    return data.length;
  }));
  try {
    let created;
    const socket = await openSmtpProxyTunnel(proxyOptions(proxy.port, "http", true), { host: "邮件.example", port: 587 }, value => { created = value; });
    assert.equal(socket, created);
    assert.match(request, /^CONNECT xn--5nq051n.example:587 HTTP\/1\.1\r\n/);
    assert.ok(request.includes(`Proxy-Authorization: Basic ${Buffer.from("proxy-user:synthetic-proxy-secret").toString("base64")}`));
    assert.equal(await readGreeting(socket), "220 synthetic SMTP\r\n"); socket.destroy();
  } finally { await proxy.close(); }
});

await test("HTTP IPv6 brackets, non-200 rejection, header bound and safe errors", { timeout: 3000 }, async () => {
  for (const [reply, code] of [["HTTP/1.1 407 denied synthetic-proxy-secret\r\n\r\n", "EPROXYAUTH"], ["HTTP/1.1 201 wrong\r\n\r\n", "EPROXYCONNECT"], ["X".repeat(16385), "EPROXYCONNECT"]]) {
    let request = "";
    const proxy = await localServer(socket => socket.once("data", data => { request = data.toString(); socket.write(reply); }));
    try {
      await assert.rejects(openSmtpProxyTunnel(proxyOptions(proxy.port), { host: "2001:db8::1", port: 465 }, () => {}), error => {
        assert.equal(error.code, code); assert.equal(error.message.includes("synthetic-proxy-secret"), false); return true;
      });
      assert.match(request, /^CONNECT \[2001:db8::1\]:465 /);
    } finally { await proxy.close(); }
  }
});

async function socksProxy({ auth = false, rejectAuth = false, selected, replyType = 1, connectPort, fragment = true } = {}) {
  const requests = [];
  const proxy = await localServer(socket => {
    let stage = "hello";
    receive(socket, buffer => {
      if (stage === "hello") {
        if (buffer.length < 2 + buffer[1]) return 0;
        const methods = [...buffer.subarray(2, 2 + buffer[1])]; requests.push({ methods });
        stage = auth ? "auth" : "request";
        socket.write(Buffer.from([5, selected ?? (auth ? 2 : 0)])); return 2 + buffer[1];
      }
      if (stage === "auth") {
        if (buffer.length < 2 + buffer[1] + 1) return 0;
        const end = 3 + buffer[1] + buffer[2 + buffer[1]]; if (buffer.length < end) return 0;
        requests.push({ username: buffer.subarray(2, 2 + buffer[1]).toString(), password: buffer.subarray(3 + buffer[1], end).toString() });
        stage = "request"; socket.write(Buffer.from([1, rejectAuth ? 1 : 0])); return end;
      }
      if (stage === "request") {
        if (buffer.length < 5) return 0;
        const addressLength = buffer[3] === 1 ? 4 : buffer[3] === 4 ? 16 : 1 + buffer[4];
        const end = 4 + addressLength + 2; if (buffer.length < end) return 0;
        requests.push({ packet: Buffer.from(buffer.subarray(0, end)) }); stage = "connected";
        const bound = replyType === 1 ? Buffer.from([127, 0, 0, 1]) : replyType === 4 ? Buffer.alloc(16) : Buffer.from([3, 97, 98, 99]);
        const reply = Buffer.concat([Buffer.from([5, 0, 0, replyType]), bound, Buffer.from([0, 25])]);
        if (connectPort) {
          const upstream = createConnection({ host: "127.0.0.1", port: connectPort }); sockets.add(upstream); upstream.on("error", () => socket.destroy()); upstream.once("close", () => sockets.delete(upstream));
          upstream.once("connect", () => { socket.write(reply); socket.pipe(upstream); upstream.pipe(socket); });
          socket.once("close", () => upstream.destroy());
        } else if (fragment) {
          socket.write(reply.subarray(0, 3)); setImmediate(() => socket.write(Buffer.concat([reply.subarray(3), Buffer.from("220 socks SMTP\r\n")])));
        } else socket.write(reply);
        return end;
      }
      return buffer.length;
    });
  });
  return { ...proxy, requests };
}

await test("SOCKS5 auth, fragmented replies of every address type and preserved greeting", { timeout: 3000 }, async () => {
  for (const replyType of [1, 3, 4]) {
    const proxy = await socksProxy({ auth: true, replyType });
    try {
      const socket = await openSmtpProxyTunnel(proxyOptions(proxy.port, "socks5", true), target, () => {});
      assert.deepEqual(proxy.requests[0].methods, [2]);
      assert.deepEqual(proxy.requests[1], { username: "proxy-user", password: "synthetic-proxy-secret" });
      const packet = proxy.requests[2].packet;
      assert.equal(packet[3], 3); assert.equal(packet.subarray(5, 5 + packet[4]).toString(), target.host);
      assert.equal(packet.readUInt16BE(packet.length - 2), target.port);
      assert.equal(await readGreeting(socket), "220 socks SMTP\r\n"); socket.destroy();
    } finally { await proxy.close(); }
  }
});

await test("SOCKS5 IPv4 and IPv6 destination bytes, including embedded IPv4", { timeout: 3000 }, async () => {
  for (const [host, type, hex] of [["192.0.2.1", 1, "c0000201"], ["2001:db8::1", 4, "20010db8000000000000000000000001"], ["::ffff:192.0.2.1", 4, "00000000000000000000ffffc0000201"]]) {
    const proxy = await socksProxy();
    try {
      const socket = await openSmtpProxyTunnel(proxyOptions(proxy.port, "socks5"), { host, port: 465 }, () => {});
      const packet = proxy.requests[1].packet;
      assert.equal(packet[3], type); assert.equal(packet.subarray(4, -2).toString("hex"), hex); socket.destroy();
    } finally { await proxy.close(); }
  }
});

await test("SOCKS5 denies wrong auth, rejects downgrade and validates UTF-8 credential limits before connect", { timeout: 3000 }, async () => {
  for (const options of [{ auth: true, rejectAuth: true }, { selected: 0 }]) {
    const proxy = await socksProxy(options);
    try { await assert.rejects(openSmtpProxyTunnel(proxyOptions(proxy.port, "socks5", true), target, () => {}), { code: "EPROXYAUTH" }); }
    finally { await proxy.close(); }
  }
  let called = false;
  await assert.rejects(openSmtpProxyTunnel({ ...proxyOptions(1, "socks5", true), username: "中".repeat(86) }, target, () => { called = true; }), { code: "EPROXYCONFIG" });
  assert.equal(called, false);
});

async function smtpServer({ authCode = 235, disconnectAfterData = false, tlsMode = "", reflect = "" } = {}) {
  // Reuse the existing public synthetic key/cert fixture without executing its test module.
  const fixture = readFileSync(new URL("./smtp-diagnostics-regression.test.mjs", import.meta.url), "utf8");
  const key = fixture.match(/const tlsKey = `([\s\S]*?)`;/)[1];
  const cert = fixture.match(/const tlsCert = `([\s\S]*?)`;/)[1];
  let accepted = 0, seenSni;
  const handle = initial => {
    let socket = initial, buffer = "", inData = false;
    const watch = value => { sockets.add(value); value.on("error", () => {}); value.once("close", () => sockets.delete(value)); };
    watch(socket); socket.write("220 synthetic ESMTP\r\n");
    const consume = chunk => {
      buffer += chunk.toString(); let end;
      while ((end = buffer.indexOf("\r\n")) !== -1) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 2);
        if (inData) {
          if (line === ".") { inData = false; if (disconnectAfterData) socket.destroy(); else { accepted++; socket.write(`250 queued ${reflect}\r\n`); } }
        } else if (/^STARTTLS$/i.test(line)) {
          socket.write("220 upgrade\r\n"); socket.removeListener("data", consume);
          socket = new TLSSocket(socket, { isServer: true, secureContext: createSecureContext({ key, cert }) }); watch(socket);
          socket.once("secure", () => { seenSni = socket.servername; }); socket.on("data", consume);
        } else if (/^(EHLO|HELO)/i.test(line)) socket.write(`250-synthetic\r\n${tlsMode === "starttls" && !socket.encrypted ? "250-STARTTLS\r\n" : ""}250 AUTH PLAIN\r\n`);
        else if (/^AUTH /i.test(line)) socket.write(`${authCode} ${authCode === 235 ? "authenticated" : "authentication rejected"}\r\n`);
        else if (/^DATA$/i.test(line)) { inData = true; socket.write("354 send content\r\n"); }
        else if (/^QUIT$/i.test(line)) socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      }
    };
    socket.on("data", consume);
  };
  const server = tlsMode === "implicit" ? createTlsServer({ key, cert }, socket => { seenSni = socket.servername; handle(socket); }) : createServer(handle);
  server.on("tlsClientError", () => {}); server.listen(0, "127.0.0.1"); await once(server, "listening");
  return { port: server.address().port, cert, get accepted() { return accepted; }, get seenSni() { return seenSni; }, async close() { for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); } };
}
async function httpRelay(port, { reject = false } = {}) {
  const requests = [];
  const proxy = await localServer(socket => {
    let buffer = "";
    const consume = chunk => {
      buffer += chunk.toString(); if (!buffer.includes("\r\n\r\n")) return;
      socket.removeListener("data", consume); requests.push(buffer);
      const expected = Buffer.from("proxy-user:synthetic-proxy-secret").toString("base64");
      if (reject || !buffer.includes(`Proxy-Authorization: Basic ${expected}`)) { socket.end("HTTP/1.1 407 synthetic-proxy-secret\r\nProxy-Authenticate: Basic\r\n\r\n"); return; }
      const upstream = createConnection({ host: "127.0.0.1", port }); sockets.add(upstream); upstream.on("error", () => socket.destroy()); upstream.once("close", () => sockets.delete(upstream));
      upstream.once("connect", () => { socket.write("HTTP/1.1 200 established\r\n\r\n"); socket.pipe(upstream); upstream.pipe(socket); });
      socket.once("close", () => upstream.destroy());
    };
    socket.on("data", consume);
  });
  return { ...proxy, requests };
}
function withProxy(proxy, protocol = "http", overrides = {}) {
  return { ...syntheticAccount, ...overrides, proxyConfig: storeAccountProxy(proxyOptions(proxy.port, protocol, true), syntheticAccount.userId) };
}

await test("real verify and send use HTTP and SOCKS5 tunnels with proxy-side DNS and SMTP acceptance", { timeout: 5000 }, async () => {
  for (const protocol of ["http", "socks5"]) {
    const smtp = await smtpServer();
    const proxy = protocol === "http" ? await httpRelay(smtp.port) : await socksProxy({ auth: true, connectPort: smtp.port });
    try {
      const account = withProxy(proxy, protocol);
      const verified = await testConnection(account); assert.equal(verified.success, true, JSON.stringify(verified)); assert.equal(smtp.accepted, 0);
      const sent = await sendEmail(account, "recipient@example.invalid", "Synthetic tunnel test", "Synthetic body");
      assert.equal(sent.status, "success", JSON.stringify(sent)); assert.equal(sent.smtp.phase, "DATA"); assert.equal(smtp.accepted, 1);
      if (protocol === "http") { assert.equal(proxy.requests.length, 2); assert.match(proxy.requests[0], /^CONNECT smtp\.synthetic\.invalid:2525 /); }
      else { assert.equal(proxy.requests.filter(entry => entry.packet).length, 2); assert.equal(proxy.requests[2].packet.subarray(5, 5 + proxy.requests[2].packet[4]).toString(), syntheticAccount.host); }
    } finally { await proxy.close(); await smtp.close(); }
  }
});

await test("real proxy auth/config failures stay PROXY, never fallback, and never expose secrets", { timeout: 5000 }, async () => {
  for (const protocol of ["http", "socks5"]) {
    const smtp = await smtpServer();
    const proxy = protocol === "http" ? await httpRelay(smtp.port, { reject: true }) : await socksProxy({ auth: true, rejectAuth: true });
    try {
      for (const result of [await testConnection(withProxy(proxy, protocol)), await sendEmail(withProxy(proxy, protocol), "recipient@example.invalid", "test", "test")]) {
        assert.equal(result.status, "failed"); assert.equal(result.smtp.phase, "PROXY"); assert.equal(result.smtp.code, "EPROXYAUTH");
        for (const secret of [smtpSecret, "proxy-user", "synthetic-proxy-secret", Buffer.from("proxy-user:synthetic-proxy-secret").toString("base64")]) assert.equal(JSON.stringify(result).includes(secret), false);
        assert.equal(result.smtp.response, undefined);
      }
      assert.equal(smtp.accepted, 0);
    } finally { await proxy.close(); await smtp.close(); }
  }
  for (const result of [await testConnection({ ...syntheticAccount, proxyConfig: "invalid" }), await sendEmail({ ...syntheticAccount, proxyConfig: "invalid" }, "recipient@example.invalid", "test", "body")]) {
    assert.equal(result.smtp.phase, "PROXY"); assert.equal(result.smtp.code, "EPROXYCONFIG"); assert.equal(result.status, "failed");
  }
});

await test("SMTP AUTH and unknown DATA semantics remain intact after proxy handshake", { timeout: 5000 }, async () => {
  for (const [options, expected, phase] of [[{ authCode: 535 }, "failed", "AUTH"], [{ disconnectAfterData: true }, "unknown", "DATA"]]) {
    const smtp = await smtpServer(options), proxy = await httpRelay(smtp.port);
    try { const result = await sendEmail(withProxy(proxy), "recipient@example.invalid", "test", "body"); assert.equal(result.status, expected, JSON.stringify(result)); assert.equal(result.smtp.phase, phase); }
    finally { await proxy.close(); await smtp.close(); }
  }
});

await test("proxy credentials and combined base64 are redacted even when SMTP reflects them", { timeout: 5000 }, async () => {
  const reflected = ["proxy-user", "synthetic-proxy-secret", Buffer.from("proxy-user:synthetic-proxy-secret").toString("base64"), Buffer.from("\0proxy-user\0synthetic-proxy-secret").toString("base64")].join(" ");
  const smtp = await smtpServer({ reflect: reflected }), proxy = await httpRelay(smtp.port);
  try {
    const result = await sendEmail(withProxy(proxy), "recipient@example.invalid", "test", "body"); assert.equal(result.status, "success");
    for (const secret of reflected.split(" ")) assert.equal(JSON.stringify(result).includes(secret), false);
  } finally { await proxy.close(); await smtp.close(); }
});

await test("absolute deadline destroys slow-drip proxy handshake and cleans listeners", { timeout: 3000 }, async () => {
  let peer, peerClosed = false;
  const proxy = await localServer(socket => {
    peer = socket; socket.once("close", () => { peerClosed = true; });
    const interval = setInterval(() => socket.write("H"), 10); socket.once("close", () => clearInterval(interval));
  });
  const deadline = createSmtpDeadline(80, undefined, proxyOptions(proxy.port));
  let callbackSocket, callbackError;
  try {
    const started = Date.now();
    const connection = new Promise((resolve, reject) => deadline.getSocket(target, (error, value) => { callbackError = error; callbackSocket = value?.connection; if (error) reject(error); else resolve(value); }));
    await assert.rejects(Promise.race([connection, deadline.deadline]), { code: "EPROXYTIMEOUT" });
    assert.ok(Date.now() - started < 500); await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
    assert.equal(callbackSocket, undefined); assert.ok(!callbackError || callbackError.phase === "PROXY");
    // A reset/EPIPE is expected when the deadline intentionally destroys this slow-drip peer.
    if (!peerClosed) await new Promise(resolve => peer.once("close", resolve)); assert.equal(peerClosed, true);
  } finally { deadline.close(); await proxy.close(); }
});

await test("proxy handshake has its own fixed 20-second cap even with the long send deadline", { timeout: 3000 }, async () => {
  const originalSetTimeout = globalThis.setTimeout;
  const proxy = await localServer(socket => {
    const drip = setInterval(() => socket.write("H"), 5); socket.once("close", () => clearInterval(drip));
  });
  let tunnel, observedCap = false;
  try {
    globalThis.setTimeout = (callback, delay, ...args) => {
      if (delay === 20000) { observedCap = true; return originalSetTimeout(callback, 60, ...args); }
      return originalSetTimeout(callback, delay, ...args);
    };
    const opened = openSmtpProxyTunnel(proxyOptions(proxy.port), target, socket => { tunnel = socket; });
    globalThis.setTimeout = originalSetTimeout;
    await assert.rejects(opened, { code: "EPROXYTIMEOUT" });
    assert.equal(observedCap, true); assert.equal(tunnel.destroyed, true);
    for (const event of ["data", "connect", "timeout"]) assert.equal(tunnel.listenerCount(event), 0); // net.Socket keeps its own internal end listener.
  } finally { globalThis.setTimeout = originalSetTimeout; await proxy.close(); }
});

await test("post-tunnel SMTP silence uses the same absolute deadline and destroys the tunnel", { timeout: 3000 }, async () => {
  const proxy = await localServer(socket => socket.once("data", () => socket.write("HTTP/1.1 200 established\r\n\r\n")));
  const deadline = createSmtpDeadline(70, undefined, proxyOptions(proxy.port));
  let connection;
  try {
    connection = await new Promise((resolve, reject) => deadline.getSocket(target, (error, value) => error ? reject(error) : resolve(value.connection)));
    await assert.rejects(deadline.deadline, { code: "ETIMEDOUT" }); assert.equal(connection.destroyed, true);
    assert.equal(connection.listenerCount("data"), 0); assert.equal(connection.listenerCount("connect"), 0);
  } finally { deadline.close(); await proxy.close(); }
});

await test("proxy network close keeps a transient system code and safe PROXY diagnostic", { timeout: 3000 }, async () => {
  const proxy = await localServer(socket => socket.destroy());
  try {
    const result = await testConnection(withProxy(proxy)); assert.equal(result.status, "failed"); assert.equal(result.smtp.phase, "PROXY"); assert.equal(result.smtp.code, "ECONNRESET");
  } finally { await proxy.close(); }
});

await test("implicit TLS and STARTTLS use SMTP SNI, trust valid certificate, and reject wrong identity", { timeout: 8000 }, async () => {
  const originalCreate = nodemailer.createTransport;
  try {
    for (const tlsMode of ["implicit", "starttls"]) {
      const smtp = await smtpServer({ tlsMode }), proxy = await httpRelay(smtp.port);
      nodemailer.createTransport = options => { assert.notEqual(options.tls?.rejectUnauthorized, false); return originalCreate({ ...options, tls: { ...options.tls, ca: smtp.cert } }); };
      try {
        const verified = await testConnection(withProxy(proxy, "http", { host: "localhost", secure: tlsMode === "implicit" }));
        assert.equal(verified.status, "success", JSON.stringify(verified)); assert.equal(smtp.seenSni, "localhost");
        const sent = await sendEmail(withProxy(proxy, "http", { host: "localhost", secure: tlsMode === "implicit" }), "recipient@example.invalid", "TLS test", "body");
        assert.equal(sent.status, "success", JSON.stringify(sent)); assert.equal(smtp.accepted, 1);
        const mismatch = await testConnection(withProxy(proxy, "http", { host: "wrong.synthetic.invalid", secure: tlsMode === "implicit" }));
        assert.equal(mismatch.status, "failed"); assert.equal(mismatch.smtp.phase, "TLS"); assert.match(mismatch.smtp.code, /ETLS|CERT|TLS/);
        nodemailer.createTransport = originalCreate;
        const untrusted = await testConnection(withProxy(proxy, "http", { host: "localhost", secure: tlsMode === "implicit" }));
        assert.equal(untrusted.status, "failed"); assert.equal(untrusted.smtp.phase, "TLS"); assert.equal(smtp.accepted, 1);
      } finally { nodemailer.createTransport = originalCreate; await proxy.close(); await smtp.close(); }
    }
  } finally { nodemailer.createTransport = originalCreate; }
});
