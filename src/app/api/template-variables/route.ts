import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { parseCandidateVariables, readCandidateVariables, TemplateCandidatesError } from "@/lib/template-candidates";
import { readTemplateRequest, TemplateInputError } from "@/lib/template-input";
import { transaction } from "@/lib/send-queue/types";

function errorResponse(error: unknown) {
  if (error instanceof TemplateInputError) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof TemplateCandidatesError) return NextResponse.json({ error: error.message }, { status: 400 });
  if (error instanceof Error && error.message === "Unauthorized") return NextResponse.json({ error: "未登录" }, { status: 401 });
  return NextResponse.json({ error: "全局变量操作失败，请稍后重试" }, { status: 500 });
}
export async function GET() {
  try {
    const user = await requireAuth();
    const stored = await prisma.templateVariableSet.findUnique({ where: { userId: user.id } });
    return NextResponse.json({ variables: readCandidateVariables(stored?.data), version: stored?.version ?? 0 }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return errorResponse(error); }
}
export async function PUT(request: Request) {
  try {
    const user = await requireAuth();
    const input = await readTemplateRequest(request);
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new TemplateInputError("请提供变量列表和版本号");
    const body = input as Record<string, unknown>;
    const variables = parseCandidateVariables(body.variables);
    const version = body.version;
    if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0 || version >= 2147483647) throw new TemplateInputError("变量版本号无效，请重新加载");
    const result = await transaction(prisma, async tx => {
      await tx.templateVariableSet.upsert({ where: { userId: user.id }, create: { userId: user.id }, update: {} });
      const changed = await tx.templateVariableSet.updateMany({ where: { userId: user.id, version }, data: { data: JSON.stringify(variables), version: { increment: 1 } } });
      if (changed.count !== 1) throw new TemplateInputError("全局变量已在其他窗口修改，请保留草稿并重新加载后核对", 409);
      return { variables, version: version + 1 };
    });
    return NextResponse.json(result);
  } catch (error) { return errorResponse(error); }
}
