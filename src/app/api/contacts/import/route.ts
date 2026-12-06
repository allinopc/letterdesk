import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { executeContactImport, readContactImportBody } from "@/lib/contact-import";
import { ContactInputError } from "@/lib/contact-input";
import { ContactVariablesError } from "@/lib/contact-variables";
export async function POST(request: Request) {
  try {
    const user = await requireAuth();
    const result = await executeContactImport(prisma, user.id, await readContactImportBody(request));
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof ContactInputError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof ContactVariablesError) return NextResponse.json({ error: error.message }, { status: 400 });
    if (error instanceof Error && error.message === "Unauthorized") return NextResponse.json({ error: "未登录" }, { status: 401 });
    return NextResponse.json({ error: "导入未完成，请刷新核对后再重试" }, { status: 500 });
  }
}
