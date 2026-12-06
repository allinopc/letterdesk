import nodemailer, { type SendMailOptions, type SentMessageInfo } from "nodemailer";
import type { Account } from "@/generated/prisma/client";
import type { ApprovedAttachment } from "./attachments";
import { CredentialError, decryptCredential } from "./credentials";
import { createConnection, isIP, type Socket } from "node:net";
import { resolveAccountProxy } from "./account-proxy";
import { openSmtpProxyTunnel, type ProxyConnection } from "./smtp-proxy";
import { domainToASCII } from "node:url";

export type SmtpDeliveryStatus = "success" | "failed" | "unknown";
export type SmtpPhase = "PREFLIGHT" | "PROXY" | "CONNECT" | "GREETING" | "EHLO" | "TLS" | "AUTH" | "MAIL_FROM" | "RCPT_TO" | "DATA" | "VERIFY" | "UNKNOWN";
export interface SmtpDiagnostic {
  phase: SmtpPhase;
  code?: string;
  responseCode?: number;
  response?: string;
  messageId?: string;
}
export interface SendResult {
  success: boolean;
  status: SmtpDeliveryStatus;
  error?: string;
  uncertain: boolean;
  smtp: SmtpDiagnostic;
}

// Background sends allow slow final acceptance (RFC 5321 §4.5.3.2.6), while remaining bounded.
export const SMTP_SEND_DEADLINE_MS = 20 * 60 * 1000;
export const SMTP_SOCKET_TIMEOUT_MS = 10 * 60 * 1000;
type SmtpConnection = Pick<Account, "userId" | "host" | "port" | "secure" | "authUser" | "authPass"> & { proxyConfig?: string | null };
function commandPhase(command: unknown): SmtpPhase {
  if (typeof command !== "string") return "UNKNOWN";
  const value = command.slice(0, 20).toUpperCase();
  if (/^AUTH\b/.test(value)) return "AUTH";
  if (/^(EHLO|HELO)\b/.test(value)) return "EHLO";
  if (/^STARTTLS\b/.test(value)) return "TLS";
  if (/^MAIL FROM\b/.test(value)) return "MAIL_FROM";
  if (/^RCPT TO\b/.test(value)) return "RCPT_TO";
  if (/^DATA\b/.test(value)) return "DATA";
  if (/^(CONN|CONNECT)\b/.test(value)) return "CONNECT";
  if (/^GREETING\b/.test(value)) return "GREETING";
  return "UNKNOWN";
}

/** Consume only transaction events. No credentials, commands, responses or MIME are logged. */
function smtpProgress() {
  let phase: SmtpPhase = "CONNECT";
  let bodyStarted = false;
  const pending: Array<{ phase: SmtpPhase; final?: boolean }> = [];
  const observe = (entry: { tnx?: string }, message: unknown) => {
    if (entry?.tnx === "client") {
      const next = commandPhase(message);
      if (next !== "UNKNOWN") {
        phase = next;
        if (next === "AUTH") pending.length = 0;
        pending.push({ phase: next });
      }
    } else if (entry?.tnx === "server" && typeof message === "string") {
      const reply = message.slice(0, 4).match(/^(\d{3})[ -]/);
      if (!reply) return;
      const code = Number(reply[1]);
      // AUTH challenge replies have their own continuation; there is no credential inspection.
      if (pending[0]?.phase === "AUTH" && code === 334) return;
      const current = pending.shift();
      if (current) {
        phase = current.phase;
        if (current.phase === "DATA" && !current.final && code >= 200 && code < 400) {
          bodyStarted = true;
          pending.unshift({ phase: "DATA", final: true });
        }
      } else if (phase === "CONNECT") phase = "GREETING";
    }
  };
  const noop = () => {};
  return {
    get phase() { return phase; },
    get bodyStarted() { return bodyStarted; },
    proxy() { phase = "PROXY"; },
    connected(secure: boolean) { phase = secure ? "TLS" : "GREETING"; },
    logger: { trace: noop, debug: observe, info: noop, warn: noop, error: noop, fatal: noop },
  };
}

/** Absolute deadline also destroys a slow-drip socket; it does not invent an SMTP stage. */
export function createSmtpDeadline(timeoutMs = 40000, progress?: ReturnType<typeof smtpProgress>, proxy?: ProxyConnection | null) {
  let socket: Socket | undefined;
  let expired = false;
  let rejectDeadline: (reason: Error) => void;
  let proxyPending = Boolean(proxy);
  const timeoutError = () => Object.assign(new Error(proxyPending ? "代理连接超时" : "SMTP absolute deadline exceeded"), { code: proxyPending ? "EPROXYTIMEOUT" : "ETIMEDOUT", ...(proxyPending ? { phase: "PROXY" } : {}) });
  const deadline = new Promise<never>((_resolve, reject) => { rejectDeadline = reject; });
  const timer = setTimeout(() => { expired = true; rejectDeadline(timeoutError()); socket?.destroy(); }, timeoutMs);
  return {
    deadline,
    getSocket(options: { host?: string; port?: number; secure?: boolean }, callback: (error: Error | null, value?: { connection: Socket }) => void) {
      if (expired) { callback(timeoutError()); return; }
      let called = false;
      const finish = (error: Error | null) => {
        if (called) return;
        called = true;
        if (error) callback(error); else callback(null, { connection: socket! });
      };
      if (proxy) {
        progress?.proxy();
        void openSmtpProxyTunnel(proxy, { host: options.host || "localhost", port: Number(options.port) || 587 }, value => {
          socket = value;
          if (expired) value.destroy();
        }).then(value => {
          if (expired) { value.destroy(); finish(timeoutError()); return; }
          proxyPending = false;
          progress?.connected(Boolean(options.secure)); finish(null);
          // Nodemailer resumes the paused tunnel after installing its SMTP/TLS listeners.
        }, error => finish(error));
        return;
      }
      socket = createConnection({ host: options.host || "localhost", port: Number(options.port) || 587 });
      socket.once("connect", () => { progress?.connected(Boolean(options.secure)); finish(expired ? timeoutError() : null); });
      socket.once("error", finish);
      socket.once("close", () => { if (!called) finish(Object.assign(new Error("SMTP socket closed before connect"), { code: "ECONNECTION" })); });
    },
    close() { clearTimeout(timer); socket?.destroy(); },
  };
}

const ERROR_CODES = new Set(["EPROXYAUTH", "EPROXYCONNECT", "EPROXYCONFIG", "EPROXYTIMEOUT", "EAUTH", "EDNS", "ECONNECTION", "ECONNREFUSED", "ENOTFOUND", "EENVELOPE", "ETLS", "ETIMEDOUT", "ECONNRESET", "ESOCKET", "EPROTOCOL", "EMESSAGE", "EMISSINGPARAM", "EMISSINGNAME", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "ECONNABORTED", "EPIPE", "ESIZE", "ESTREAM", "ERR_TLS_CERT_ALTNAME_INVALID", "CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"]);
function safeSmtpResponse(value: unknown, secrets: string[] = []): string | undefined {
  if (typeof value !== "string") return undefined;
  let safe = value.slice(0, 2048);
  for (const secret of secrets.filter(Boolean)) {
    for (const candidate of [secret, Buffer.from(secret).toString("base64")]) safe = safe.split(candidate).join("[redacted]");
  }
  safe = safe.replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s{2,}/g, " ").trim()
    .replace(/<[^>]*>/g, "[address]").replace(/[^\s<>]+@[^\s<>]+/g, "[address]")
    .replace(/\b(?:AUTH|password|passwd|token|secret|authorization)\b.*$/i, "[redacted]")
    .replace(/\b[A-Za-z0-9_+/=-]{24,}\b/g, "[redacted]");
  return safe.slice(0, 240) || undefined;
}
function responseCode(value: unknown): number | undefined {
  const code = typeof value === "number" ? value : typeof value === "string" ? Number(value.match(/^(\d{3})(?:[ -]|$)/)?.[1]) : NaN;
  return Number.isInteger(code) && code >= 200 && code <= 599 ? code : undefined;
}
function failureMessage(code: string, phase: SmtpPhase, smtpCode: number | undefined, unknown: boolean): string {
  if (unknown) return "SMTP最终结果未确认，可能已接收；请凭记录核对服务器，勿自动重发";
  if (code === "EPROXYAUTH") return "发信代理认证失败，请检查代理用户名与密码";
  if (code === "EPROXYCONFIG") return "发信代理配置无效，请检查协议、地址、端口与凭据";
  if (phase === "PROXY") return code === "EPROXYTIMEOUT" || code === "ETIMEDOUT" ? "发信代理连接超时，请检查代理出口与网络" : "发信代理连接失败，请检查代理出口与网络";
  if (code === "EAUTH" || phase === "AUTH") return "SMTP认证失败，请检查授权码、认证用户及邮箱SMTP开通状态";
  if (phase === "TLS" || code === "ETLS" || /CERT|TLS|SIGNATURE/.test(code)) return "SMTP加密连接失败，请检查端口、TLS模式及服务器证书";
  if (smtpCode && smtpCode < 500) return "SMTP临时拒绝（4xx），本次未接受；请根据响应检查限流、配额或服务状态";
  if (phase === "RCPT_TO") return "SMTP拒绝收件地址，请根据响应检查地址、收件策略或中继权限";
  if (phase === "MAIL_FROM") return "SMTP拒绝发件地址，请检查发件身份及中继权限";
  if (phase === "DATA") return "SMTP在邮件内容阶段明确拒绝，请根据响应检查内容、大小或服务端策略";
  if (code === "ETIMEDOUT") return "SMTP在提交内容前超时，邮件未提交；请检查网络和服务器";
  if (["EDNS", "ENOTFOUND", "EAI_AGAIN"].includes(code)) return "SMTP服务器域名解析失败，请检查服务器地址和网络DNS";
  return "SMTP连接或准备失败，请根据阶段和错误码检查配置与服务状态";
}
function smtpFailure(error: unknown, progress: ReturnType<typeof smtpProgress>, secrets: string[], verification = false): SendResult {
  const value = error && typeof error === "object" ? error as { code?: unknown; originalCode?: unknown; phase?: unknown; command?: unknown; responseCode?: unknown; response?: unknown } : {};
  const code = typeof value.code === "string" && ERROR_CODES.has(value.code) ? value.code : "SMTP_ERROR";
  const smtpCode = responseCode(value.responseCode) || responseCode(value.response);
  const negative = Boolean(smtpCode && smtpCode >= 400);
  const reported = commandPhase(value.command);
  // Nodemailer uses CONN on peer close even after DATA. Observed progress takes precedence.
  const phase: SmtpPhase = value.phase === "PROXY" || code.startsWith("EPROXY") ? "PROXY" : negative && reported !== "UNKNOWN" ? reported : progress.bodyStarted ? "DATA" : progress.phase !== "CONNECT" ? progress.phase : reported !== "UNKNOWN" ? reported : code === "EAUTH" ? "AUTH" : code === "ETLS" ? "TLS" : "CONNECT";
  const unknown = !verification && phase !== "PROXY" && !negative && (progress.bodyStarted || reported === "DATA" || (progress.phase === "CONNECT" && reported === "UNKNOWN" && !["EAUTH", "EDNS", "ENOTFOUND", "ECONNREFUSED", "ETLS", "EENVELOPE", "EMESSAGE", "ECONNECTION", "EAI_AGAIN", "ETIMEDOUT"].includes(code)));
  const response = phase === "PROXY" ? undefined : safeSmtpResponse(value.response, secrets);
  const systemCode = typeof value.originalCode === "string" && (ERROR_CODES.has(value.originalCode) || /^ERR_(?:TLS|SSL)_[A-Z0-9_]{1,60}$/.test(value.originalCode)) ? value.originalCode : undefined;
  const diagnosticCode = systemCode && systemCode !== code ? `${code}/${systemCode}` : code;
  return { success: false, status: unknown ? "unknown" : "failed", uncertain: unknown, error: failureMessage(systemCode || code, phase, smtpCode, unknown), smtp: { phase, code: diagnosticCode, ...(negative ? { responseCode: smtpCode } : {}), ...(response ? { response } : {}) } };
}
function normalizedAddress(address: string): string {
  const at = address.lastIndexOf("@");
  return at < 0 ? "" : address.slice(0, at).toLowerCase() + "@" + domainToASCII(address.slice(at + 1)).toLowerCase();
}
function safeMessageId(value: unknown): string | undefined {
  return typeof value === "string" && /^<[^<>\s\x00-\x1f]{1,176}>$/.test(value) ? value : undefined;
}
export function classifySmtpAcceptance(info: SentMessageInfo | undefined, recipient: string, secrets: string[] = []): SendResult {
  const normalized = normalizedAddress(recipient);
  const matches = (entry: unknown) => typeof entry === "string" && normalizedAddress(entry.trim()) === normalized;
  const accepted = Array.isArray(info?.accepted) && info.accepted.some(matches);
  const rejected = Array.isArray(info?.rejected) && info.rejected.some(matches);
  const smtpCode = responseCode(info?.response);
  const response = safeSmtpResponse(info?.response, secrets);
  const messageId = safeMessageId(info?.messageId);
  const negative = Boolean(smtpCode && smtpCode >= 400);
  if (accepted && !rejected && smtpCode && smtpCode < 300 && messageId) {
    return { success: true, status: "success", uncertain: false, smtp: { phase: "DATA", responseCode: smtpCode, messageId, ...(response ? { response } : {}) } };
  }
  // Missing or contradictory evidence cannot prove that no send occurred.
  const failed = (rejected && !accepted) || negative;
  return { success: false, status: failed ? "failed" : "unknown", uncertain: !failed,
    error: failed ? failureMessage(rejected ? "EENVELOPE" : "EMESSAGE", rejected ? "RCPT_TO" : "DATA", smtpCode, false) : "缺少或冲突的SMTP接受证据，需核对服务器，勿自动重发",
    smtp: { phase: rejected ? "RCPT_TO" : "DATA", code: rejected ? "EENVELOPE" : negative ? "EMESSAGE" : "SMTP_ACCEPTANCE_UNCONFIRMED", ...(negative ? { responseCode: smtpCode } : {}), ...(messageId ? { messageId } : {}), ...(response ? { response } : {}) } };
}

function proxySecrets(proxy?: ProxyConnection | null): string[] {
  return proxy ? [proxy.username || "", proxy.password || "", `${proxy.username || ""}:${proxy.password || ""}`, `\0${proxy.username || ""}\0${proxy.password || ""}`] : [];
}
function smtpTlsOptions(host: string) {
  const ascii = domainToASCII(host);
  return !isIP(host) && ascii ? { tls: { servername: ascii } } : {};
}

export async function sendEmail(account: Account, to: string, subject: string, html: string, text?: string, replyTo?: string, attachments?: ApprovedAttachment[]): Promise<SendResult> {
  const progress = smtpProgress();
  let deadline: ReturnType<typeof createSmtpDeadline> | undefined;
  let transporter: ReturnType<typeof nodemailer.createTransport> | undefined;
  let authPass = "";
  let proxy: ProxyConnection | null = null;
  try {
    if (typeof to !== "string" || !/^[^\s@<>()\[\],;:"\\]+@[^\s@<>()\[\],;:"\\]+\.[^\s@<>()\[\],;:"\\]+$/.test(to.trim())) {
      return { success: false, status: "failed", uncertain: false, error: "每封邮件必须包含一个有效的收件邮箱", smtp: { phase: "PREFLIGHT", code: "RECIPIENT_INVALID" } };
    }
    const recipient = to.trim();
    authPass = decryptCredential(account.authPass, { userId: account.userId, purpose: "smtp" });
    if ((account as SmtpConnection).proxyConfig) progress.proxy();
    proxy = resolveAccountProxy(account);
    deadline = createSmtpDeadline(SMTP_SEND_DEADLINE_MS, progress, proxy);
    transporter = nodemailer.createTransport({
      disableFileAccess: true, disableUrlAccess: true,
      host: account.host, port: account.port, secure: account.secure,
      getSocket: deadline.getSocket, auth: { user: account.authUser, pass: authPass },
      connectionTimeout: 30000, greetingTimeout: 300000, socketTimeout: SMTP_SOCKET_TIMEOUT_MS,
      ...smtpTlsOptions(account.host),
      logger: progress.logger, transactionLog: true, debug: false,
    });
    const mailOptions: SendMailOptions = {
      from: { name: account.name, address: account.email }, to: [{ address: recipient, name: "" }],
      envelope: { from: account.email, to: [recipient] }, subject, html, text,
      ...(replyTo || account.replyTo ? { replyTo: replyTo || account.replyTo! } : {}),
      disableFileAccess: true, disableUrlAccess: true,
      ...(attachments?.length ? { attachments: attachments.map(({ filename, content }) => ({ filename, content })) } : {}),
    };
    const info = await Promise.race([transporter.sendMail(mailOptions), deadline.deadline]);
    return classifySmtpAcceptance(info, recipient, [authPass, account.authUser, recipient, ...proxySecrets(proxy)]);
  } catch (error: unknown) {
    if (error instanceof CredentialError && progress.phase === "PROXY" && error.status === 400) return smtpFailure({ code: "EPROXYCONFIG", phase: "PROXY" }, progress, []);
    if (error instanceof CredentialError) return { success: false, status: "failed", uncertain: false, error: "SMTP凭据不可用，请检查加密密钥或重新配置授权码", smtp: { phase: "PREFLIGHT", code: "CREDENTIAL_UNAVAILABLE" } };
    return smtpFailure(error, progress, [authPass, account.authUser, to, ...proxySecrets(proxy)]);
  } finally { deadline?.close(); transporter?.close?.(); }
}

/** Verify connection/authentication only; it never proves acceptance of any email. */
export async function testConnection(account: SmtpConnection): Promise<SendResult> {
  const progress = smtpProgress();
  let deadline: ReturnType<typeof createSmtpDeadline> | undefined;
  let transporter: ReturnType<typeof nodemailer.createTransport> | undefined;
  let authPass = "";
  let proxy: ProxyConnection | null = null;
  try {
    authPass = decryptCredential(account.authPass, { userId: account.userId, purpose: "smtp" });
    if (account.proxyConfig) progress.proxy();
    proxy = resolveAccountProxy(account);
    deadline = createSmtpDeadline(20000, progress, proxy);
    transporter = nodemailer.createTransport({
      disableFileAccess: true, disableUrlAccess: true,
      host: account.host, port: account.port, secure: account.secure, getSocket: deadline.getSocket,
      auth: { user: account.authUser, pass: authPass }, connectionTimeout: 15000, greetingTimeout: 10000, socketTimeout: 15000,
      ...smtpTlsOptions(account.host),
      logger: progress.logger, transactionLog: true, debug: false,
    });
    await Promise.race([transporter.verify(), deadline.deadline]);
    return { success: true, status: "success", uncertain: false, smtp: { phase: "VERIFY" } };
  } catch (error: unknown) {
    if (error instanceof CredentialError && progress.phase === "PROXY" && error.status === 400) return smtpFailure({ code: "EPROXYCONFIG", phase: "PROXY" }, progress, [], true);
    if (error instanceof CredentialError) throw error;
    return smtpFailure(error, progress, [authPass, account.authUser, ...proxySecrets(proxy)], true);
  } finally { deadline?.close(); transporter?.close?.(); }
}
