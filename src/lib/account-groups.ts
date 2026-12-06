import type { PrismaClient, Prisma } from "@/generated/prisma/client";
import { CredentialError } from "./credentials";
export async function assertAccountGroup(db: Pick<PrismaClient, "accountGroup"> | Prisma.TransactionClient, userId: string, groupId: unknown) {
  if (groupId === null || groupId === undefined) return null;
  if (typeof groupId !== "string" || !groupId || groupId.length > 200) throw new CredentialError("账号分组无效", 400);
  const group = await db.accountGroup.findFirst({ where: { id: groupId, userId }, select: { id: true } });
  if (!group) throw new CredentialError("账号分组不存在", 404);
  return group.id;
}
export function accountGroupName(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 60 || /[\x00-\x1F]/.test(value)) throw new CredentialError("分组名称需为1–60字，不能含控制字符", 400);
  return value.trim();
}
