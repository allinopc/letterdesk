import type { PrismaClient, Prisma } from "@/generated/prisma/client";
import { transaction } from "./send-queue/types";

export type AccountCheckPolicy = {
  checkAfterSave: boolean;
  autoEnableOnPass: boolean;
  periodicEnabled: boolean;
  intervalMinutes: number;
};

export const DEFAULT_ACCOUNT_CHECK_POLICY: AccountCheckPolicy = {
  checkAfterSave: true,
  autoEnableOnPass: true,
  periodicEnabled: false,
  intervalMinutes: 60,
};

export function parseAccountCheckPolicy(value: unknown): AccountCheckPolicy | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (typeof item.checkAfterSave !== "boolean" || typeof item.autoEnableOnPass !== "boolean" ||
      typeof item.periodicEnabled !== "boolean" || !Number.isInteger(item.intervalMinutes) ||
      (item.intervalMinutes as number) < 15 || (item.intervalMinutes as number) > 1440) return null;
  return {
    checkAfterSave: item.checkAfterSave,
    autoEnableOnPass: item.autoEnableOnPass,
    periodicEnabled: item.periodicEnabled,
    intervalMinutes: item.intervalMinutes as number,
  };
}

export async function getAccountCheckPolicy(db: PrismaClient, userId: string): Promise<AccountCheckPolicy> {
  const row = await db.accountCheckSettings.findUnique({ where: { userId } });
  if (!row) return DEFAULT_ACCOUNT_CHECK_POLICY;
  return {
    checkAfterSave: row.checkAfterSave,
    autoEnableOnPass: row.autoEnableOnPass,
    periodicEnabled: row.periodicEnabled,
    intervalMinutes: row.intervalMinutes,
  };
}

export async function scheduleAccountCheck(tx: Prisma.TransactionClient, userId: string, accountId: string, now = new Date()) {
  const [policy, account] = await Promise.all([
    tx.accountCheckSettings.findUnique({ where: { userId } }),
    tx.account.findUnique({ where: { id: accountId, userId }, select: { enabled: true, disabledByCheck: true } }),
  ]);
  if (!account) return null;
  if (!policy?.periodicEnabled || (!account.enabled && !account.disabledByCheck)) {
    await tx.account.updateMany({ where: { id: accountId, userId }, data: { nextCheckAt: null } });
    return null;
  }
  const intervalMinutes = Math.max(15, Math.min(1440, policy.intervalMinutes));
  const nextCheckAt = new Date(now.getTime() + intervalMinutes * 60_000);
  await tx.account.updateMany({ where: { id: accountId, userId }, data: { nextCheckAt } });
  return nextCheckAt;
}

export async function updateAccountCheckPolicy(db: PrismaClient, userId: string, policy: AccountCheckPolicy): Promise<AccountCheckPolicy> {
  return transaction(db, async tx => {
    await tx.user.update({ where: { id: userId }, data: { id: userId } });
    const row = await tx.accountCheckSettings.upsert({
      where: { userId },
      create: { userId, ...policy },
      update: policy,
    });
    if (policy.periodicEnabled) {
      await tx.account.updateMany({
        where: { userId, OR: [{ enabled: true }, { disabledByCheck: true }] },
        data: { nextCheckAt: new Date(Date.now() + policy.intervalMinutes * 60_000) },
      });
    } else {
      await tx.account.updateMany({ where: { userId }, data: { nextCheckAt: null } });
    }
    return {
      checkAfterSave: row.checkAfterSave,
      autoEnableOnPass: row.autoEnableOnPass,
      periodicEnabled: row.periodicEnabled,
      intervalMinutes: row.intervalMinutes,
    };
  });
}
