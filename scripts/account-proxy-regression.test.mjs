import assert from "node:assert/strict";
import { test } from "node:test";
process.env.CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 31).toString("base64");
process.env.JWT_SECRET = "synthetic-proxy-config-signature-at-least-32";

await test("proxy storage encrypts credentials, returns safe metadata and binds encryption to owner and purpose", async () => {
  const { storeAccountProxy, publicAccountProxy, resolveAccountProxy } = await import("../src/lib/account-proxy.ts");
  const secret = "synthetic-proxy-password";
  const config = storeAccountProxy({ protocol: "socks5", host: "127.0.0.1", port: 1080, username: "synthetic-user", password: secret }, "owner");
  assert.equal(config.includes(secret), false);
  const account = { userId: "owner", proxyConfig: config };
  assert.deepEqual(publicAccountProxy(account), { protocol: "socks5", host: "127.0.0.1", port: 1080, username: "synthetic-user", hasPassword: true });
  assert.equal(resolveAccountProxy(account).password, secret);
  assert.throws(() => resolveAccountProxy({ ...account, userId: "foreign" }));
  const { decryptCredential } = await import("../src/lib/credentials.ts");
  assert.throws(() => decryptCredential(JSON.parse(config).password, { userId: "owner", purpose: "smtp" }));
});
await test("editing proxy preserves blank secrets only for the same endpoint and identity", async () => {
  const { storeAccountProxy, resolveAccountProxy } = await import("../src/lib/account-proxy.ts");
  const proxy = { protocol: "http", host: "proxy.example.invalid", port: 3128, username: "synthetic-user" };
  const prior = storeAccountProxy({ ...proxy, password: "private-synthetic" }, "owner");
  assert.equal(storeAccountProxy({ ...proxy, password: "" }, "owner", prior), prior);
  assert.throws(() => storeAccountProxy({ ...proxy, host: "changed.example.invalid" }, "owner", prior), /重新|密码/);
  assert.throws(() => storeAccountProxy({ ...proxy, username: "changed" }, "owner", prior), /重新|密码/);
  const replaced = storeAccountProxy({ ...proxy, host: "changed.example.invalid", password: "new-synthetic" }, "owner", prior);
  assert.equal(resolveAccountProxy({ userId: "owner", proxyConfig: replaced }).password, "new-synthetic");
  assert.equal(storeAccountProxy(null, "owner", prior), null);
  const noAuth = storeAccountProxy({ ...proxy, username: "", clearPassword: true }, "owner", prior);
  assert.equal(resolveAccountProxy({ userId: "owner", proxyConfig: noAuth }).password, undefined);
});
await test("proxy input refuses credential URLs, unsupported protocols, invalid ports and raw storage injection", async () => {
  const { storeAccountProxy } = await import("../src/lib/account-proxy.ts");
  const base = { protocol: "http", host: "proxy.example.invalid", port: 3128 };
  for (const proxy of [{ ...base, protocol: "https" }, { ...base, host: "http://user:password@proxy.invalid" }, { ...base, host: "bad\r\nheader.invalid" }, { ...base, port: 0 }, { ...base, port: "3128" }, { ...base, password: "no-user" }, { ...base, username: "no-password" }, { ...base, unknown: "injected" }]) assert.throws(() => storeAccountProxy(proxy, "owner"));
  assert.throws(() => storeAccountProxy({ ...base, protocol: "socks5", username: "x".repeat(256), password: "synthetic" }, "owner"));
});
await test("proxy changes invalidate connection fingerprints and public account output never exposes raw stored configuration", async () => {
  const { storeAccountProxy } = await import("../src/lib/account-proxy.ts");
  const { connectionFingerprint } = await import("../src/lib/account-check.ts");
  const { publicAccount } = await import("../src/lib/account-usage.ts");
  const account = { id: "a", userId: "owner", email: "a@example.invalid", host: "smtp.example.invalid", port: 465, secure: true, authUser: "smtp-user", authPass: "smtp-private", todaySent: 0, todaySentDate: null };
  assert.equal(connectionFingerprint(account), connectionFingerprint({ ...account, proxyConfig: null }));
  const proxyConfig = storeAccountProxy({ protocol: "http", host: "proxy.example.invalid", port: 3128, username: "proxy-user", password: "proxy-private" }, "owner");
  assert.notEqual(connectionFingerprint(account), connectionFingerprint({ ...account, proxyConfig }));
  const safe = publicAccount({ ...account, proxyConfig });
  assert.equal(Object.hasOwn(safe, "proxyConfig"), false); assert.equal(Object.hasOwn(safe, "authPass"), false);
  assert.equal(safe.proxy.hasPassword, true); assert.equal(JSON.stringify(safe).includes("proxy-private"), false); assert.equal(JSON.stringify(safe).includes("enc:v1:"), false);
});
