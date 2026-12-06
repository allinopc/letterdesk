import { domainToASCII } from "node:url";
import { isIP } from "node:net";
import { CredentialError, decryptCredential, encryptCredential } from "./credentials";

export type AccountProxyInput = { protocol: "http" | "socks5"; host: string; port: number; username?: string; password?: string; clearPassword?: boolean };
export type PublicAccountProxy = { protocol: "http" | "socks5"; host: string; port: number; username: string; hasPassword: boolean };
export type ResolvedAccountProxy = { protocol: "http" | "socks5"; host: string; port: number; username?: string; password?: string };
type StoredProxy = { version: 1; protocol: "http" | "socks5"; host: string; port: number; username: string; password: string };
type ProxyAccount = { userId?: string; proxyConfig?: string | null };
const invalid = (message = "代理配置无效，请核对协议、主机/IP、端口和认证信息") => new CredentialError(message, 400);
function normalizeProxyHost(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 253 || /[\s\x00-\x1f\x7f/@\\?#]/.test(value.trim())) throw invalid("代理主机需为域名或IP，不含协议、端口或认证URL");
  let host = value.trim();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (isIP(host)) return host.toLowerCase();
  host = domainToASCII(host).toLowerCase();
  if (!host || host.length > 253 || !host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) throw invalid("代理主机格式无效，请填写域名或IP");
  return host;
}
export function validateAccountProxyInput(value: unknown): asserts value is AccountProxyInput | null {
  if (value === null) return;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some(key => !["protocol", "host", "port", "username", "password", "clearPassword"].includes(key))) throw invalid("代理包含不支持的字段");
  if (input.protocol !== "http" && input.protocol !== "socks5") throw invalid("代理协议仅支持HTTP CONNECT或SOCKS5");
  normalizeProxyHost(input.host);
  if (typeof input.port !== "number" || !Number.isInteger(input.port) || input.port < 1 || input.port > 65535) throw invalid("代理端口必须为1–65535的整数");
  for (const key of ["username", "password"]) {
    const field = input[key];
    if (field !== undefined && (typeof field !== "string" || /[\x00-\x1f\x7f]/.test(field) || Buffer.byteLength(field, "utf8") > (input.protocol === "socks5" ? 255 : 4096))) throw invalid("代理认证信息格式无效或长度超限");
  }
  if (typeof input.username === "string" && input.protocol === "http" && input.username.includes(":")) throw invalid("HTTP代理用户名不能包含冒号");
  if (typeof input.password === "string" && /^enc:/i.test(input.password)) throw invalid("代理密码请填写新的明文值，不得提交加密存储内容");
  if (input.clearPassword !== undefined && typeof input.clearPassword !== "boolean") throw invalid("清除代理认证参数无效");
  if (input.clearPassword === true && (input.username || input.password)) throw invalid("清除代理认证时请同时清空用户名和密码");
}
function readStored(config?: string | null): StoredProxy | null {
  if (!config) return null;
  let value: unknown;
  try { value = JSON.parse(config); } catch { throw invalid("已保存的代理配置格式错误，请重新配置或明确移除"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid("已保存的代理配置格式错误");
  const stored = value as StoredProxy;
  if (stored.version !== 1 || typeof stored.password !== "string" || (stored.password && !stored.password.startsWith("enc:v1:"))) throw invalid("已保存的代理认证格式错误，请重新配置");
  validateAccountProxyInput({ protocol: stored.protocol, host: stored.host, port: stored.port, username: stored.username });
  if (!stored.username && stored.password) throw invalid("已保存的代理认证格式错误");
  return stored;
}
export function storeAccountProxy(input: unknown, userId: string, previous?: string | null): string | null {
  validateAccountProxyInput(input);
  if (input === null) return null;
  const host = normalizeProxyHost(input.host), username = input.username || "";
  const prior = readStored(previous);
  const sameIdentity = prior?.protocol === input.protocol && prior.host === host && prior.port === input.port && prior.username === username;
  if (!username && input.password) throw invalid("填写代理密码时必须同时填写代理用户名");
  let password = "";
  if (username) {
    if (input.password) password = encryptCredential(input.password, { userId, purpose: "proxy" });
    else if (sameIdentity && prior?.password) password = prior.password;
    else throw invalid("代理地址或认证用户发生变化，请重新填写代理密码");
  }
  if (sameIdentity && !input.password && prior?.password === password) return previous!;
  return JSON.stringify({ version: 1, protocol: input.protocol, host, port: input.port, username, password } satisfies StoredProxy);
}
export function publicAccountProxy(account: ProxyAccount): PublicAccountProxy | null {
  const stored = readStored(account.proxyConfig);
  return stored ? { protocol: stored.protocol, host: stored.host, port: stored.port, username: stored.username, hasPassword: Boolean(stored.password) } : null;
}
export function resolveAccountProxy(account: ProxyAccount): ResolvedAccountProxy | null {
  const stored = readStored(account.proxyConfig);
  if (!stored) return null;
  if (stored.password && !account.userId) throw invalid("代理凭据所属用户不能为空");
  return { protocol: stored.protocol, host: stored.host, port: stored.port, ...(stored.username ? { username: stored.username, password: decryptCredential(stored.password, { userId: account.userId!, purpose: "proxy" }) } : {}) };
}
