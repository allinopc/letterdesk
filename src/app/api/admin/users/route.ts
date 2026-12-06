import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { trackingPagination } from "@/lib/tracking-query";

export async function GET(req: Request) {
  try {
    await requireAdmin();
    const pagination = trackingPagination(new URL(req.url).searchParams);
    const total = await prisma.user.count();
    const pageSize = pagination.paged ? pagination.pageSize : Math.max(total, 1);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(pagination.page, totalPages);
    const users = await prisma.user.findMany({
      select: { id: true, email: true, name: true, role: true, createdAt: true },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      ...(pagination.paged ? { skip: (page - 1) * pageSize, take: pageSize } : {}),
    });
    return NextResponse.json({ users, total, page, pageSize, totalPages }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const err = error as Error;
    if (err?.message === "Unauthorized") return NextResponse.json({ error: "未登录" }, { status: 401 });
    if (err?.message === "Forbidden") return NextResponse.json({ error: "无权限" }, { status: 403 });
    return NextResponse.json({ error: "获取用户列表失败" }, { status: 500 });
  }
}
