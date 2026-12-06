import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { accountBatchTemplate } from "@/lib/account-batch-template";
export async function GET(request: Request) {
  try {
    await requireAuth();
    const params = new URL(request.url).searchParams;
    const kind = params.get("kind") || "blank", format = params.get("format") || "simple";
    if (format !== "simple" && format !== "full") return NextResponse.json({ error: "模板格式无效" }, { status: 400 });
    if (kind !== "blank" && kind !== "example") return NextResponse.json({ error: "模板类型无效" }, { status: 400 });
    return new Response(accountBatchTemplate(kind, format), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="sender-accounts-${kind}.csv"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  } catch (error) { return NextResponse.json({ error: error instanceof Error && error.message === "Unauthorized" ? "未登录" : "模板下载暂不可用" }, { status: error instanceof Error && error.message === "Unauthorized" ? 401 : 500 }); }
}
