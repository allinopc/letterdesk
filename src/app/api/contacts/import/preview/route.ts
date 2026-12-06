import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { inspectContactImport, readContactImportBody } from "@/lib/contact-import";
import { ContactInputError } from "@/lib/contact-input";
export async function POST(request: Request) {
  try {
    const user = await requireAuth();
    return NextResponse.json(await inspectContactImport(prisma, user.id, await readContactImportBody(request)), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof ContactInputError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof Error && error.message === "Unauthorized") return NextResponse.json({ error: "未登录" }, { status: 401 });
    return NextResponse.json({ error: "导入核对未完成，请检查数据后重试" }, { status: 500 });
  }
}
