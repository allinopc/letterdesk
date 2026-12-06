import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { getContactTags } from "@/lib/contact-query";

export async function GET() {
  try {
    const user = await requireAuth();
    return NextResponse.json({ tags: await getContactTags(prisma, user.id) });
  } catch (error) {
    const unauthorized = error instanceof Error && error.message === "Unauthorized";
    return NextResponse.json({ error: unauthorized ? "未登录" : "读取联系人标签失败" }, { status: unauthorized ? 401 : 500 });
  }
}
