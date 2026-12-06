import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { parseTemplateInput, readTemplateRequest, TemplateInputError } from "@/lib/template-input";

export async function GET() {
  try {
    const user = await requireAuth();
    const templates = await prisma.template.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
    });
    return NextResponse.json(templates, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof TemplateInputError) return NextResponse.json({ error: error.message }, { status: error.status });
    const err = error as Error;
    if (err?.message === "Unauthorized") {
      return NextResponse.json({ error: "未登录" }, { status: 401 });
    }
    return NextResponse.json(
      { error: "Failed to fetch templates" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireAuth();
    const data = parseTemplateInput(await readTemplateRequest(request));
    const template = await prisma.template.create({ data: { userId: user.id, ...data } });
    return NextResponse.json(template, { status: 201 });
  } catch (error) {
    if (error instanceof TemplateInputError) return NextResponse.json({ error: error.message }, { status: error.status });
    const err = error as Error;
    if (err?.message === "Unauthorized") {
      return NextResponse.json({ error: "未登录" }, { status: 401 });
    }
    return NextResponse.json(
      { error: "Failed to create template" },
      { status: 500 }
    );
  }
}
