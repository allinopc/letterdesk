import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { assertAccountGroup } from "@/lib/account-groups";
import { CredentialError } from "@/lib/credentials";
import { transaction } from "@/lib/send-queue/types";
export async function POST(request: NextRequest) {
  try {
    const user = await requireAuth(), body = await request.json();
    if (!body || !Array.isArray(body.ids) || !body.ids.length || body.ids.length > 5000 || body.ids.some((id: unknown) => typeof id !== "string" || !id || id.length > 200) || !Object.hasOwn(body, "groupId") || Object.keys(body).some(key => !["ids", "groupId"].includes(key))) throw new CredentialError("请选择1–5000个有效账号和目标分组", 400);
    const ids = [...new Set(body.ids as string[])];
    const results = await transaction(prisma, async tx => {
      await tx.user.update({ where: { id: user.id }, data: { id: user.id } }); const groupId = await assertAccountGroup(tx, user.id, body.groupId); const valid = new Set<string>();
      for (let offset = 0; offset < ids.length; offset += 400) {
        const batch = ids.slice(offset, offset + 400), found = await tx.account.findMany({ where: { userId: user.id, id: { in: batch } }, select: { id: true } }); found.forEach(row => valid.add(row.id)); await tx.account.updateMany({ where: { userId: user.id, id: { in: found.map(row => row.id) } }, data: { groupId } });
      }
      return ids.map(id => ({ id, status: valid.has(id) ? "success" : "failed", ...(!valid.has(id) ? { message: "账号不存在或不属于当前用户" } : {}) }));
    });
    return NextResponse.json({ results });
  } catch (error) { if (error instanceof CredentialError) return NextResponse.json({ error: error.message }, { status: error.status }); return NextResponse.json({ error: error instanceof Error && error.message === "Unauthorized" ? "未登录" : "调整分组失败" }, { status: error instanceof Error && error.message === "Unauthorized" ? 401 : 500 }); }
}
