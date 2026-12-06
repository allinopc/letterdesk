import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { accountGroupName } from "@/lib/account-groups";
import { CredentialError } from "@/lib/credentials";
import { transaction } from "@/lib/send-queue/types";
type Context = { params: Promise<{ id: string }> };
function failure(error: unknown) { if (error instanceof CredentialError) return NextResponse.json({ error: error.message }, { status: error.status }); if ((error as { code?: string }).code === "P2002") return NextResponse.json({ error: "分组名称已存在" }, { status: 409 }); return NextResponse.json({ error: error instanceof Error && error.message === "Unauthorized" ? "未登录" : "分组操作失败" }, { status: error instanceof Error && error.message === "Unauthorized" ? 401 : 500 }); }
export async function PUT(request: NextRequest, { params }: Context) {
  try { const user = await requireAuth(), { id } = await params, body = await request.json(), name = accountGroupName(body?.name);
    const group = await transaction(prisma, async tx => { await tx.user.update({ where: { id: user.id }, data: { id: user.id } }); if (!await tx.accountGroup.count({ where: { id, userId: user.id } })) throw new CredentialError("分组不存在", 404); return tx.accountGroup.update({ where: { id, userId: user.id }, data: { name }, include: { _count: { select: { accounts: true } } } }); }); return NextResponse.json(group); }
  catch (error) { return failure(error); }
}
export async function DELETE(_request: NextRequest, { params }: Context) {
  try { const user = await requireAuth(), { id } = await params;
    await transaction(prisma, async tx => { await tx.user.update({ where: { id: user.id }, data: { id: user.id } }); if (!await tx.accountGroup.count({ where: { id, userId: user.id } })) throw new CredentialError("分组不存在", 404); await tx.account.updateMany({ where: { userId: user.id, groupId: id }, data: { groupId: null } }); await tx.accountGroup.delete({ where: { id, userId: user.id } }); }); return NextResponse.json({ success: true }); }
  catch (error) { return failure(error); }
}
