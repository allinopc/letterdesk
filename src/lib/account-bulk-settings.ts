import type { PrismaClient } from "@/generated/prisma/client";
import { transaction } from "./send-queue/types";
import { CredentialError } from "./credentials";
import { validateAccountInput } from "./account-input";
export const BULK_ACCOUNT_FIELDS = ["dailyLimit", "hourlyLimit", "sendInterval", "weight"] as const;
export type BulkAccountPatch = Partial<Record<typeof BULK_ACCOUNT_FIELDS[number], number>>;
export function parseBulkAccountSettings(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CredentialError("批量设置参数必须为对象", 400);
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some(key => !["ids", "patch"].includes(key))) throw new CredentialError("批量设置包含不支持的字段", 400);
  if (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > 1000 || body.ids.some(id => typeof id !== "string" || !id || id.length > 200) || new Set(body.ids).size !== body.ids.length) throw new CredentialError("请选择1–1000个不重复的发件账号", 400);
  if (!body.patch || typeof body.patch !== "object" || Array.isArray(body.patch)) throw new CredentialError("请选择要修改的参数", 400);
  const patch = body.patch as BulkAccountPatch;
  if (!Object.keys(patch).length || Object.keys(patch).some(key => !(BULK_ACCOUNT_FIELDS as readonly string[]).includes(key))) throw new CredentialError("只允许批量修改每日/每小时额度、发送间隔及权重", 400);
  validateAccountInput(patch);
  if (Object.values(patch).some(value => typeof value !== "number")) throw new CredentialError("已选参数必须填写有效数字", 400);
  return { ids: body.ids as string[], patch };
}
export async function updateBulkAccountSettings(db: PrismaClient, userId: string, input: unknown) {
  const { ids, patch } = parseBulkAccountSettings(input);
  const results: { id: string; status: "success" | "unchanged" | "failed" | "unknown"; message: string }[] = [];
  for (let offset = 0; offset < ids.length; offset += 50) {
    const targets = ids.slice(offset, offset + 50);
    try {
      const committed = await transaction(db, async tx => {
        await tx.user.update({ where: { id: userId }, data: { id: userId } });
        const accounts = await tx.account.findMany({ where: { userId, id: { in: targets } }, select: { id: true, dailyLimit: true, hourlyLimit: true, sendInterval: true, weight: true, quotaVersion: true, updatedAt: true, sendOwner: true, sendLeaseUntil: true } });
        const byId = new Map(accounts.map(account => [account.id, account]));
        const rows: typeof results = [];
        for (const id of targets) {
          const current = byId.get(id);
          if (!current) { rows.push({ id, status: "failed", message: "账号不存在或不属于当前用户" }); continue; }
          if (Object.entries(patch).every(([key, value]) => current[key as keyof BulkAccountPatch] === value)) { rows.push({ id, status: "unchanged", message: "参数相同，未修改" }); continue; }
          const now = new Date();
          if (current.sendOwner && current.sendLeaseUntil && current.sendLeaseUntil > now) { rows.push({ id, status: "failed", message: "账号正在发送，本次未修改，请等待结束后重试" }); continue; }
          const changed = await tx.account.updateMany({ where: { id, userId, quotaVersion: current.quotaVersion, updatedAt: current.updatedAt, OR: [{ sendOwner: null }, { sendLeaseUntil: { lte: now } }] }, data: { ...patch, quotaVersion: { increment: 1 } } });
          rows.push(changed.count === 1 ? { id, status: "success", message: "所选参数已更新；原启用状态和用量保持" } : { id, status: "failed", message: "账号状态已变化，本次未修改，请刷新核对" });
        }
        return rows;
      });
      results.push(...committed);
    } catch {
      for (const id of targets) results.push({ id, status: "unknown", message: "本批结果未确认，请刷新核对，不要直接重复提交" });
      for (const id of ids.slice(offset + 50)) results.push({ id, status: "failed", message: "前一批结果未确认，本项尚未提交" });
      break;
    }
  }
  const count = (status: string) => results.filter(row => row.status === status).length;
  return { total: ids.length, success: count("success"), unchanged: count("unchanged"), failed: count("failed"), unknown: count("unknown"), results };
}
