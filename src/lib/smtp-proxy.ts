import { createConnection, isIP, type Socket } from "node:net";
import { domainToASCII } from "node:url";

export type ProxyConnection = { protocol: "http" | "socks5"; host: string; port: number; username?: string; password?: string };
const MAX_HANDSHAKE_BYTES = 16 * 1024;
const PROXY_HANDSHAKE_MS = 20000;
const NETWORK_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "ECONNABORTED", "EPIPE"]);
function proxyError(code: string) {
  return Object.assign(new Error(code === "EPROXYAUTH" ? "代理认证失败" : code === "EPROXYCONFIG" ? "代理配置无效" : code === "EPROXYTIMEOUT" ? "代理连接超时" : "代理连接失败"), { code, phase: "PROXY" });
}
function hostname(value: string): string {
  const host = typeof value === "string" && value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
  if (typeof host !== "string" || !host || /[\s\x00-\x1f\x7f/@?#\\]/.test(host)) throw proxyError("EPROXYCONFIG");
  if (isIP(host)) return host;
  const ascii = domainToASCII(host);
  if (!ascii || ascii.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.?$/i.test(ascii)) throw proxyError("EPROXYCONFIG");
  return ascii;
}
function validPort(port: number) { return Number.isInteger(port) && port > 0 && port <= 65535; }
function ipv6Bytes(host: string): Buffer {
  let normalized = host;
  if (normalized.includes(".")) {
    const colon = normalized.lastIndexOf(":");
    const octets = normalized.slice(colon + 1).split(".").map(Number);
    normalized = normalized.slice(0, colon + 1) + ((octets[0] << 8) | octets[1]).toString(16) + ":" + ((octets[2] << 8) | octets[3]).toString(16);
  }
  const halves = normalized.split("::");
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves[1] ? halves[1].split(":") : [];
  const words = halves.length === 2 ? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right] : left;
  const result = Buffer.alloc(16); words.forEach((word, index) => result.writeUInt16BE(parseInt(word, 16), index * 2)); return result;
}
function socksDestination(host: string, port: number): Buffer {
  const kind = isIP(host);
  const address = kind === 4 ? Buffer.from(host.split(".").map(Number)) : kind === 6 ? ipv6Bytes(host) : Buffer.concat([Buffer.from([Buffer.byteLength(host)]), Buffer.from(host)]);
  const suffix = Buffer.alloc(2); suffix.writeUInt16BE(port);
  return Buffer.concat([Buffer.from([5, 1, 0, kind === 4 ? 1 : kind === 6 ? 4 : 3]), address, suffix]);
}

/** Opens only the selected proxy, never a direct SMTP fallback. The caller owns the returned paused socket. */
export async function openSmtpProxyTunnel(proxy: ProxyConnection, target: { host: string; port: number }, onSocket: (socket: Socket) => void): Promise<Socket> {
  if (!proxy || !["http", "socks5"].includes(proxy.protocol) || !validPort(proxy.port) || !validPort(target.port)) throw proxyError("EPROXYCONFIG");
  const proxyHost = hostname(proxy.host), targetHost = hostname(target.host);
  const authenticated = proxy.username !== undefined || proxy.password !== undefined;
  if ((proxy.username !== undefined && typeof proxy.username !== "string") || (proxy.password !== undefined && typeof proxy.password !== "string")) throw proxyError("EPROXYCONFIG");
  const username = Buffer.from(proxy.username || ""), password = Buffer.from(proxy.password || "");
  if (authenticated && (!username.length || !password.length || username.length > (proxy.protocol === "socks5" ? 255 : 4096) || password.length > (proxy.protocol === "socks5" ? 255 : 4096) || /[\x00-\x1f\x7f]/.test((proxy.username || "") + (proxy.password || "")) || (proxy.protocol === "http" && proxy.username!.includes(":")))) throw proxyError("EPROXYCONFIG");
  const authority = `${isIP(targetHost) === 6 ? `[${targetHost}]` : targetHost}:${target.port}`;
  return new Promise<Socket>((resolve, reject) => {
    const socket = createConnection({ host: proxyHost, port: proxy.port });
    // Bridge the brief hand-off to Nodemailer without swallowing its own error listeners.
    const guard = () => {};
    socket.on("error", guard); socket.once("close", () => socket.removeListener("error", guard));
    let done = false, buffer = Buffer.alloc(0), stage: "http" | "method" | "auth" | "reply" = proxy.protocol === "http" ? "http" : "method";
    const timer = setTimeout(() => fail(proxyError("EPROXYTIMEOUT")), PROXY_HANDSHAKE_MS);
    const cleanup = () => {
      clearTimeout(timer); socket.removeListener("data", onData); socket.removeListener("connect", onConnect);
      socket.removeListener("error", onError); socket.removeListener("close", onClose); socket.removeListener("end", onClose); socket.removeListener("timeout", onTimeout);
    };
    const fail = (error: Error) => { if (done) return; done = true; cleanup(); socket.destroy(); reject(error); };
    const success = () => {
      if (done) return; done = true; socket.pause(); cleanup();
      if (buffer.length) socket.unshift(buffer); buffer = Buffer.alloc(0); resolve(socket);
    };
    const onError = (error: NodeJS.ErrnoException) => fail(proxyError(NETWORK_CODES.has(error.code || "") ? error.code! : "EPROXYCONNECT"));
    const onClose = () => fail(proxyError("ECONNRESET"));
    const onTimeout = () => fail(proxyError("ETIMEDOUT"));
    const onConnect = () => {
      if (done) return;
      if (proxy.protocol === "http") socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${authenticated ? `Proxy-Authorization: Basic ${Buffer.concat([username, Buffer.from(":"), password]).toString("base64")}\r\n` : ""}\r\n`);
      else socket.write(Buffer.from([5, 1, authenticated ? 2 : 0]));
    };
    const onData = (chunk: Buffer) => {
      if (done) return;
      // Do not accumulate unbounded or slow-drip headers; the timer is never reset by data.
      if (buffer.length + chunk.length > MAX_HANDSHAKE_BYTES) { fail(proxyError("EPROXYCONNECT")); return; }
      buffer = Buffer.concat([buffer, chunk]);
      while (!done) {
        if (stage === "http") {
          const end = buffer.indexOf("\r\n\r\n"); if (end < 0) return;
          const match = buffer.subarray(0, end).toString("latin1").split("\r\n", 1)[0].match(/^HTTP\/1\.[01] ([0-9]{3})(?:[ \t][^\r\n]*)?$/);
          if (!match || Number(match[1]) !== 200) { fail(proxyError(match?.[1] === "407" ? "EPROXYAUTH" : "EPROXYCONNECT")); return; }
          buffer = buffer.subarray(end + 4); success(); return;
        }
        if (stage === "method") {
          if (buffer.length < 2) return;
          const method = buffer[1];
          if (buffer[0] !== 5 || method !== (authenticated ? 2 : 0)) { fail(proxyError("EPROXYAUTH")); return; }
          buffer = buffer.subarray(2);
          if (authenticated) { stage = "auth"; socket.write(Buffer.concat([Buffer.from([1, username.length]), username, Buffer.from([password.length]), password])); }
          else { stage = "reply"; socket.write(socksDestination(targetHost, target.port)); }
        } else if (stage === "auth") {
          if (buffer.length < 2) return;
          if (buffer[0] !== 1 || buffer[1] !== 0) { fail(proxyError("EPROXYAUTH")); return; }
          buffer = buffer.subarray(2); stage = "reply"; socket.write(socksDestination(targetHost, target.port));
        } else {
          if (buffer.length < 4) return;
          if (buffer[0] !== 5 || buffer[1] !== 0 || buffer[2] !== 0 || ![1, 3, 4].includes(buffer[3])) { fail(proxyError("EPROXYCONNECT")); return; }
          if (buffer[3] === 3 && buffer.length < 5) return;
          const addressLength = buffer[3] === 1 ? 4 : buffer[3] === 4 ? 16 : 1 + buffer[4];
          if (buffer[3] === 3 && !buffer[4]) { fail(proxyError("EPROXYCONNECT")); return; }
          const length = 4 + addressLength + 2; if (buffer.length < length) return;
          buffer = buffer.subarray(length); success(); return;
        }
      }
    };
    socket.on("data", onData); socket.once("connect", onConnect); socket.once("error", onError);
    socket.once("close", onClose); socket.once("end", onClose); socket.once("timeout", onTimeout);
    try { onSocket(socket); if (socket.destroyed) fail(proxyError("ECONNRESET")); }
    catch { fail(proxyError("EPROXYCONNECT")); }
  });
}
