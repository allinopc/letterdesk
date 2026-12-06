import { createHash } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import { assertAccountProxyEnabled } from "./proxy-library";
import { decryptCredential } from "./credentials";
import { resolveAccountProxy } from "./account-proxy";
import { quotaAvailability } from "./send-queue/quota";
import { dedupeKey } from "./send-queue/snapshot";
import { QueueError, transaction, type Payload } from "./send-queue/types";

export type TestMailInput = { requestId: string; accountId: string; to: string; subject: string; html: string; text?: string; replyTo?: string };
const emailPattern = /^[^\s@<>()\[\],;:"\\]+@[^\s@<>()\[\],;:"\\]+\.[^\s@<>()\[\],;:"\\]+$/;
export async function readTestMailRequest(request: Request): Promise<unknown> {
  if (!request.body) throw new QueueError("请提供测试邮件内容");
  const reader = request.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength; if (size > 512 * 1024) { await reader.cancel(); throw new QueueError("测试邮件请求最多512KiB", 413); } chunks.push(value); }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new QueueError("请求格式错误，请提交有效JSON"); }
}
function parseInput(value: unknown): TestMailInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new QueueError("测试邮件参数必须为对象");
  const input = value as TestMailInput;
  if (Object.keys(input).some(key => !["requestId", "accountId", "to", "subject", "html", "text", "replyTo"].includes(key))) throw new QueueError("测试邮件包含不支持的字段");
  if (typeof input.requestId !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(input.requestId)) throw new QueueError("需提供16–128位requestId；重试同一邮件请沿用原值");
  if (typeof input.accountId !== "string" || !input.accountId || input.accountId.length > 200) throw new QueueError("发件账号无效");
  if (typeof input.to !== "string" || input.to.length > 320 || !emailPattern.test(input.to.trim())) throw new QueueError("每次只能测试一个有效收件邮箱");
  if (typeof input.subject !== "string" || !input.subject.trim() || input.subject.length > 500 || /[\r\n\x00]/.test(input.subject)) throw new QueueError("主题不能为空，最多500字且不能含换行");
  if (typeof input.html !== "string" || !input.html.trim() || input.html.length > 250000 || /\x00/.test(input.html)) throw new QueueError("HTML内容不能为空且最多250000字符");
  if (input.text !== undefined && (typeof input.text !== "string" || input.text.length > 100000 || /\x00/.test(input.text))) throw new QueueError("纯文本格式错误或过长");
  if (input.replyTo !== undefined && (typeof input.replyTo !== "string" || input.replyTo.length > 320 || (input.replyTo && !emailPattern.test(input.replyTo.trim())))) throw new QueueError("回复地址无效");
  return { ...input, to: input.to.trim().toLowerCase(), ...(input.replyTo ? { replyTo: input.replyTo.trim() } : {}) };
}
export async function enqueueTestMail(db: PrismaClient, userId: string, value: unknown, now = new Date()) {
  const input = parseInput(value);
  const taskId = "testmail_" + createHash("sha256").update(userId + "\0" + input.requestId).digest("hex").slice(0, 40);
  const payload: Payload = { subject: input.subject, html: input.html, text: input.text ?? "", footerHtml: "", unsubscribeLink: false, attachments: [], ...(input.replyTo ? { replyTo: input.replyTo } : {}) };
  const snapshot = JSON.stringify(payload), recordId = "testrecord_" + createHash("sha256").update(taskId).digest("hex").slice(0, 40);
  return transaction(db, async tx => {
    await tx.user.update({ where: { id: userId }, data: { id: userId } });
    const existing = await tx.task.findUnique({ where: { id: taskId, userId } });
    if (existing) {
      const record = await tx.sendRecord.findUnique({ where: { id: recordId, userId } });
      if (!record || record.contactEmail !== input.to || record.payload !== snapshot || existing.accountIds !== JSON.stringify([input.accountId])) throw new QueueError("此requestId已用于不同测试邮件，请核对原请求", 409);
      return { taskId, recordId, status: record.status, taskStatus: existing.status, replayed: true };
    }
    const receiptId = "testmail_request_" + createHash("sha256").update(taskId).digest("hex").slice(0, 40);
    if (await tx.auditLog.findUnique({ where: { id: receiptId } })) throw new QueueError("原测试任务已被删除，此requestId不能重新发送；请先核对原投递结果", 409);
    const account = await tx.account.findUnique({ where: { id: input.accountId, userId } });
    if (!account) throw new QueueError("发件账号不存在", 404);
    if (!account.enabled) throw new QueueError("发件账号已停用，请修复并启用后再测试", 409);
    await assertAccountProxyEnabled(tx, userId, account.proxyId);
    decryptCredential(account.authPass, { userId, purpose: "smtp" }); resolveAccountProxy(account);
    if (account.sendOwner && account.sendLeaseUntil && account.sendLeaseUntil > now) throw new QueueError("该账号正在发送，请等待结束后测试", 409);
    const quota = quotaAvailability(account, now);
    if (quota.remaining <= 0 || quota.availableAt > now.getTime()) throw new QueueError("账号额度或发送间隔暂不允许测试，请稍后重试", 429);
    const domain = input.to.split("@")[1], blacklist = await tx.blacklist.findMany({ where: { userId }, select: { type: true, value: true } });
    if (blacklist.some(entry => entry.type === "email" ? entry.value.trim().toLowerCase() === input.to : entry.type === "domain" && entry.value.trim().toLowerCase() === domain)) throw new QueueError("收件人已在黑名单中，未创建测试发送", 409);
    if (await tx.task.count({ where: { userId, id: { startsWith: "testmail_" }, createdAt: { gt: new Date(now.getTime() - 60000) } } }) >= 5) throw new QueueError("测试邮件每分钟最多5次，请稍后再试", 429);
    await tx.auditLog.create({ data: { id: receiptId, userId, action: "test_mail_enqueued", detail: JSON.stringify({ taskId, recordId, fingerprint: createHash("sha256").update(snapshot + "\0" + input.to + "\0" + input.accountId).digest("hex") }) } });
    await tx.task.create({ data: { id: taskId, userId, name: `测试邮件 · ${input.subject.slice(0, 80)}`, status: "queued", accountIds: JSON.stringify([account.id]), strategy: "round-robin", sendInterval: Math.max(1000, account.sendInterval), maxThreads: 1, snapshotAt: now, totalCount: 1, nextRunAt: now } });
    await tx.sendRecord.create({ data: { id: recordId, userId, taskId, contactEmail: input.to, status: "queued", dedupeKey: dedupeKey(taskId, input.to), payload: snapshot, variablesSnapshot: "{}" } });
    return { taskId, recordId, status: "queued", taskStatus: "queued", replayed: false };
  });
}
