import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { accountGroupName } from "@/lib/account-groups";
import { CredentialError } from "@/lib/credentials";
import { transaction } from "@/lib/send-queue/types";
export async function GET() {
  try { const user = await requireAuth(); return NextResponse.json(await prisma.accountGroup.findMany({ where: { userId: user.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: { _count: { select: { accounts: true } } } }), { headers: { "Cache-Control": "no-store" } }); }
  catch (error) { return NextResponse.json({ error: error instanceof Error && error.message === "Unauthorized" ? "未登录" : "读取分组失败" }, { status: error instanceof Error && error.message === "Unauthorized" ? 401 : 500 }); }
}
export async function POST(request: NextRequest) {
  try { const user = await requireAuth(), body = await request.json(), name = accountGroupName(body?.name); if (Object.keys(body).some(key => key !== "name")) throw new CredentialError("分组参数无效", 400);
    const group = await transaction(prisma, async tx => { await tx.user.update({ where: { id: user.id }, data: { id: user.id } }); if (await tx.accountGroup.count({ where: { userId: user.id } }) >= 200) throw new CredentialError("最多创建200个账号分组", 400); return tx.accountGroup.create({ data: { userId: user.id, name }, include: { _count: { select: { accounts: true } } } }); }); return NextResponse.json(group, { status: 201 }); }
  catch (error) { if (error instanceof CredentialError) return NextResponse.json({ error: error.message }, { status: error.status }); if ((error as { code?: string }).code === "P2002") return NextResponse.json({ error: "分组名称已存在" }, { status: 409 }); return NextResponse.json({ error: error instanceof Error && error.message === "Unauthorized" ? "未登录" : "保存分组失败" }, { status: error instanceof Error && error.message === "Unauthorized" ? 401 : 500 }); }
}
