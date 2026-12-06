import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { queryTracking, trackingPagination } from "@/lib/tracking-query";

export async function GET(req: Request) {
  try {
    const user = await requireAuth();
    const params = new URL(req.url).searchParams;
    return NextResponse.json(await queryTracking(prisma, user.id, params.get("taskId") || undefined, trackingPagination(params)), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if ((error as Error)?.message === "Unauthorized") {
      return NextResponse.json({ error: "未登录" }, { status: 401 });
    }
    return NextResponse.json({ error: "获取邮件追踪失败，请重试" }, { status: 500 });
  }
}
