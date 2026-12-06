import { createHash, createHmac } from "node:crypto";
import type { Account, PrismaClient } from "@/generated/prisma/client";
import type { SendResult } from "./mailer";
import { testConnection } from "./mailer";
import { CredentialError, decryptCredential } from "./credentials";
import { transaction } from "./send-queue/types";
import { assertAccountProxyEnabled } from "./proxy-library";
import { scheduleAccountCheck } from "./account-check-policy";

type ConnectionAccount = Pick<Account, "id" | "userId" | "email" | "host" | "port" | "secure" | "authUser" | "authPass"> & { proxyConfig?: string | null };
export type ConnectionCheck = { state: "none" | "passed" | "failed" | "unknown" | "stale"; checkedAt: string | null; code: string | null; phase: string | null; message: string; autoDisabled?: boolean; autoEnabled?: boolean };
type StoredCheck = ConnectionCheck & { fingerprint: string; startedAt?: string; lockUntil?: string };
export class AccountCheckError extends Error { constructor(message: string, public status = 400) { super(message); } }
const ACTION = "smtp_connection_check";
const CODES = new Set(["EPROXYAUTH", "EPROXYCONNECT", "EPROXYCONFIG", "EPROXYTIMEOUT", "EAUTH", "EDNS", "ECONNECTION", "ECONNREFUSED", "ENOTFOUND", "ETLS", "ETIMEDOUT", "ECONNRESET", "ESOCKET", "EPIPE", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "CREDENTIAL_UNAVAILABLE", "ERR_TLS_CERT_ALTNAME_INVALID", "CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"]);
const PHASES = new Set(["PREFLIGHT", "PROXY", "CONNECT", "GREETING", "EHLO", "TLS", "AUTH", "VERIFY", "UNKNOWN"]);
export function connectionFingerprint(account: ConnectionAccount): string {
  const key = process.env.JWT_SECRET || process.env.CREDENTIAL_ENCRYPTION_KEY;
  if (!key || key.length < 32) throw new AccountCheckError("检测记录保护密钥不可用，请联系管理员", 503);
  return createHmac("sha256", key).update(JSON.stringify([account.id, account.userId, account.email, account.host, account.port, account.secure, account.authUser, account.authPass, ...(account.proxyConfig ? [account.proxyConfig] : [])])).digest("hex");
}
function recordId(userId: string, id: string) { return "smtpcheck_" + createHash("sha256").update(userId + "\0" + id).digest("hex").slice(0, 40); }
export function safeConnectionCheck(account: ConnectionAccount, result: SendResult, now = new Date()): StoredCheck {
  const code = result.smtp.code?.split("/").reverse().find(part => CODES.has(part)) || null;
  const phase = PHASES.has(result.smtp.phase) ? result.smtp.phase : "UNKNOWN";
  const uncertainCodes = new Set(["EPROXYTIMEOUT", "EPROXYCONNECT", "ETIMEDOUT", "ECONNRESET", "ECONNECTION", "ESOCKET", "EPIPE", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"]);
  const temporaryReply = Boolean(result.smtp.responseCode && result.smtp.responseCode >= 400 && result.smtp.responseCode < 500);
  const definitive = !result.uncertain && !temporaryReply && !uncertainCodes.has(code || "") && (Boolean(code && ["EPROXYAUTH", "EPROXYCONFIG", "EAUTH", "ENOTFOUND", "EDNS", "ECONNREFUSED", "ETLS", "ERR_TLS_CERT_ALTNAME_INVALID", "CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"].includes(code)) || Boolean(result.smtp.responseCode && result.smtp.responseCode >= 500));
  const state = result.success ? "passed" : definitive ? "failed" : "unknown";
  const message = state === "passed" ? "SMTP连接与认证已通过；未发送邮件，不代表特定发件地址获准发送或最终送达" : phase === "PROXY" ? state === "unknown" ? "发信代理连接未确认，账号保持原状态；请核对代理和网络后重测，不会改为直连" : code === "EPROXYAUTH" ? "发信代理认证失败，请核对代理用户名和密码；不会改为直连" : "发信代理配置或连接失败，请核对协议、地址与端口；不会改为直连" : state === "unknown" ? "检测超时或结果未确认，请核对网络后手动重测" : code === "EAUTH" ? "SMTP认证失败，请核对认证用户名、授权码及邮箱SMTP开通状态" : code === "CREDENTIAL_UNAVAILABLE" ? "保存的凭据暂不可用，请核对加密配置或重新填写授权码" : phase === "TLS" || /TLS|CERT|SIGNATURE/.test(code || "") ? "TLS连接或证书校验失败，请核对主机、端口和加密配置" : "SMTP连接或认证未通过，请核对主机、端口、网络与认证设置";
  return { state, checkedAt: now.toISOString(), code, phase, message, fingerprint: connectionFingerprint(account) };
}
export function currentConnectionCheck(account: ConnectionAccount, stored: StoredCheck | null): ConnectionCheck {
  const empty: ConnectionCheck = { state: "none", checkedAt: null, code: null, phase: null, message: "尚无已完成的连接认证检测，不会自动推断账号可用" };
  if (!stored || !["passed", "failed", "unknown"].includes(stored.state)) return empty;
  if (stored.fingerprint !== connectionFingerprint(account)) return { state: "stale", checkedAt: stored.checkedAt, code: null, phase: null, message: "连接或认证配置已变化，上次检测不再适用，请重新检测" };
  return { state: stored.state, checkedAt: stored.checkedAt, code: stored.code, phase: stored.phase, message: stored.message, ...(stored.autoDisabled ? { autoDisabled: true } : {}), ...(stored.autoEnabled ? { autoEnabled: true } : {}) };
}
function readStored(detail: string | null): StoredCheck | null {
  try {
    const data = JSON.parse(detail || "null");
    if (!data || typeof data.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(data.fingerprint)) return null;
    if (data.checkedAt !== null && (typeof data.checkedAt !== "string" || !Number.isFinite(Date.parse(data.checkedAt)))) return null;
    return data as StoredCheck;
  } catch { return null; }
}
export async function accountConnectionChecks(db: PrismaClient, userId: string, accounts: ConnectionAccount[]) {
  if (!accounts.length) return new Map<string, ConnectionCheck>();
  const rows = await db.auditLog.findMany({ where: { userId, action: ACTION, id: { in: accounts.map(account => recordId(userId, account.id)) } }, select: { id: true, detail: true } });
  const byId = new Map(rows.map(row => [row.id, readStored(row.detail)]));
  return new Map(accounts.map(account => [account.id, currentConnectionCheck(account, byId.get(recordId(userId, account.id)) || null)]));
}
export async function accountSuccessfulSendTimes(db: PrismaClient, userId: string, accounts: Pick<Account, "email">[]) {
  const emails = [...new Set(accounts.map(account => account.email))];
  const times = new Map<string, string | null>();
  // Query the retained ledger in bounded batches, including archived successes.
  for (let start = 0; start < emails.length; start += 200) {
    const rows = await db.sendRecord.groupBy({
      by: ["accountEmail"],
      where: { userId, status: "success", accountEmail: { in: emails.slice(start, start + 200) } },
      _max: { sentAt: true },
    });
    for (const row of rows) if (row.accountEmail) times.set(row.accountEmail, row._max.sentAt?.toISOString() ?? null);
  }
  return times;
}
export async function enableCheckedAccount(db: PrismaClient, userId: string, id: string) {
  return transaction(db, async tx => {
    await tx.user.update({ where: { id: userId }, data: { id: userId } });
    const account = await tx.account.findUnique({ where: { id, userId } });
    if (!account) throw new AccountCheckError("发件账号不存在", 404);
    if (account.sendOwner && account.sendLeaseUntil && account.sendLeaseUntil > new Date()) throw new AccountCheckError("该账号有在途发送，请等待结束后修改", 409);
    await assertAccountProxyEnabled(tx, userId, account.proxyId);
    const record = await tx.auditLog.findUnique({ where: { id: recordId(userId, id) } });
    const stored = record ? readStored(record.detail) : null;
    if (stored?.lockUntil && Date.parse(stored.lockUntil) > Date.now()) throw new AccountCheckError("该账号仍在检测，暂不启用，请等待最新结果", 409);
    if (!record || record.userId !== userId || record.action !== ACTION || currentConnectionCheck(account, stored).state !== "passed") throw new AccountCheckError("该账号未通过当前配置检测，已跳过启用；请先检测", 409);
    const changed = await tx.account.updateMany({
      where: { id, userId, enabled: account.enabled, disabledByCheck: account.disabledByCheck, quotaVersion: account.quotaVersion, email: account.email, host: account.host, port: account.port, secure: account.secure, authUser: account.authUser, authPass: account.authPass, proxyConfig: account.proxyConfig ?? null, OR: [{ sendOwner: null }, { sendLeaseUntil: { lte: new Date() } }] },
      data: { enabled: true, disabledByCheck: false, ...(account.enabled ? {} : { quotaVersion: { increment: 1 } }) },
    });
    if (!changed.count) throw new AccountCheckError("账号状态已变化，请刷新核对后再启用", 409);
    await scheduleAccountCheck(tx, userId, id);
    return tx.account.findUniqueOrThrow({ where: { id, userId } });
  });
}

export async function checkSavedAccount(db: PrismaClient, userId: string, id: string, options: { automatic?: boolean } = {}) {
  const automatic = options.automatic === true;
  const account = await db.account.findUnique({ where: { id, userId } });
  if (!account) throw new AccountCheckError("发件账号不存在", 404);
  if (account.sendOwner && account.sendLeaseUntil && account.sendLeaseUntil > new Date()) throw new AccountCheckError("该账号有在途发送，请等待结束后检测", 409);
  // Fail credential preparation before acquiring the probe lease or opening a socket.
  decryptCredential(account.authPass, { userId, purpose: "smtp" });
  const fingerprint = connectionFingerprint(account), key = recordId(userId, id), now = new Date();
  const initialQuotaVersion = account.quotaVersion;
  await transaction(db, async tx => {
    await tx.user.update({ where: { id: userId }, data: { id: userId } });
    const latest = await tx.account.findUnique({ where: { id, userId } });
    if (!latest || connectionFingerprint(latest) !== fingerprint) throw new AccountCheckError("账号配置已变化，请刷新后检测", 409);
    if (latest.sendOwner && latest.sendLeaseUntil && latest.sendLeaseUntil > new Date()) throw new AccountCheckError("账号有在途发送，请稍后检测", 409);
    if (automatic) {
      const policy = await tx.accountCheckSettings.findUnique({ where: { userId } });
      if (!policy?.periodicEnabled || (!latest.enabled && !latest.disabledByCheck)) throw new AccountCheckError("账号检测周期已关闭或账号已手动停用", 409);
    }
    await assertAccountProxyEnabled(tx, userId, latest.proxyId);
    const records = await tx.auditLog.findMany({ where: { userId, action: ACTION }, select: { id: true, detail: true } });
    const prior = records.find(row => row.id === key), stored = prior ? readStored(prior.detail) : null;
    if (stored?.lockUntil && Date.parse(stored.lockUntil) > now.getTime()) throw new AccountCheckError("该账号正在检测，请等待当前结果", 409);
    if (stored?.startedAt && now.getTime() - Date.parse(stored.startedAt) < 30000) throw new AccountCheckError("该账号刚刚检测过，请30秒后再试", 429);
    if (records.filter(row => { const data = readStored(row.detail); return data?.lockUntil && Date.parse(data.lockUntil) > now.getTime(); }).length >= 2) throw new AccountCheckError("已有两个账号正在检测，请稍后再试", 429);
    const claim = { ...(stored || { state: "none", checkedAt: null, code: null, phase: null, message: "尚无检测结果", fingerprint }), startedAt: now.toISOString(), lockUntil: new Date(now.getTime() + 30000).toISOString() };
    await tx.auditLog.upsert({ where: { id: key }, create: { id: key, userId, action: ACTION, detail: JSON.stringify(claim) }, update: { detail: JSON.stringify(claim) } });
  });
  let result: SendResult;
  try { result = await testConnection(account); }
  catch (error) {
    if (error instanceof CredentialError) {
      const safe = safeConnectionCheck(account, { success: false, status: "failed", uncertain: false, smtp: { phase: "PREFLIGHT", code: "CREDENTIAL_UNAVAILABLE" } });
      await db.auditLog.update({ where: { id: key }, data: { detail: JSON.stringify({ ...safe, startedAt: now.toISOString() }), level: "warning" } });
      throw error;
    }
    result = { success: false, status: "unknown", uncertain: true, smtp: { phase: "UNKNOWN" } };
  }
  const stored = safeConnectionCheck(account, result);
  const completed = await transaction(db, async tx => {
    await tx.user.update({ where: { id: userId }, data: { id: userId } });
    let current = await tx.account.findUnique({ where: { id, userId } });
    const claim = await tx.auditLog.findUnique({ where: { id: key } });
    if (!claim || readStored(claim.detail)?.startedAt !== now.toISOString()) throw new AccountCheckError("检测记录已由更新的请求接管，请刷新查看最新状态", 409);
    let autoDisabled = false, autoEnabled = false;
    const latestPolicy = await tx.accountCheckSettings.findUnique({ where: { userId } });
    const automationStillEnabled = !automatic || latestPolicy?.periodicEnabled === true;
    const sameTestedConfig = Boolean(current && connectionFingerprint(current) === fingerprint && current.quotaVersion === initialQuotaVersion);
    const hasLease = Boolean(current?.sendOwner && current.sendLeaseUntil && current.sendLeaseUntil > new Date());
    if (automationStillEnabled && sameTestedConfig && !hasLease && stored.state === "failed" && current!.enabled) {
      const changed = await tx.account.updateMany({ where: { id, userId, enabled: true, quotaVersion: initialQuotaVersion, email: account.email, host: account.host, port: account.port, secure: account.secure, authUser: account.authUser, authPass: account.authPass, proxyConfig: account.proxyConfig ?? null, OR: [{ sendOwner: null }, { sendLeaseUntil: { lte: new Date() } }] }, data: { enabled: false, disabledByCheck: true, quotaVersion: { increment: 1 } } });
      autoDisabled = changed.count === 1;
      current = await tx.account.findUnique({ where: { id, userId } });
    } else if (automationStillEnabled && sameTestedConfig && !hasLease && stored.state === "passed" && current!.enabled === false) {
      const policy = await tx.accountCheckSettings.findUnique({ where: { userId } });
      if ((policy?.autoEnableOnPass ?? true) && (current!.disabledByCheck || !automatic)) {
        await assertAccountProxyEnabled(tx, userId, current!.proxyId);
        const changed = await tx.account.updateMany({ where: { id, userId, enabled: false, disabledByCheck: current!.disabledByCheck, quotaVersion: initialQuotaVersion, email: account.email, host: account.host, port: account.port, secure: account.secure, authUser: account.authUser, authPass: account.authPass, proxyConfig: account.proxyConfig ?? null, OR: [{ sendOwner: null }, { sendLeaseUntil: { lte: new Date() } }] }, data: { enabled: true, disabledByCheck: false, quotaVersion: { increment: 1 } } });
        autoEnabled = changed.count === 1;
        current = await tx.account.findUnique({ where: { id, userId } });
      }
    }
    if (current) await scheduleAccountCheck(tx, userId, id);
    if (autoDisabled) { stored.autoDisabled = true; stored.message += "；本次已自动停用账号，修复并检测通过后可自动启用"; }
    if (autoEnabled) { stored.autoEnabled = true; stored.message += "；检测通过，账号已自动启用"; }
    else if (!autoDisabled && current && current.enabled !== account.enabled && !sameTestedConfig) stored.message += "；账号状态在检测期间已更改，保留最新设置";
    await tx.auditLog.update({ where: { id: key }, data: { detail: JSON.stringify({ ...stored, startedAt: now.toISOString() }), level: stored.state === "passed" ? "info" : "warning" } });
    return { current, autoDisabled, autoEnabled };
  });
  const connectionCheck = completed.current ? currentConnectionCheck(completed.current, stored) : { ...currentConnectionCheck(account, null), state: "stale" as const, message: "账号已删除，此结果不再适用" };
  return { success: result.success && connectionCheck.state === "passed", status: connectionCheck.state === "passed" ? "success" : connectionCheck.state === "unknown" || connectionCheck.state === "stale" ? "unknown" : "failed", uncertain: connectionCheck.state === "unknown" || connectionCheck.state === "stale", smtp: { phase: stored.phase, code: stored.code }, ...(!result.success ? { error: stored.message } : {}), autoDisabled: completed.autoDisabled, autoEnabled: completed.autoEnabled, enabled: completed.current?.enabled, connectionCheck };
}
