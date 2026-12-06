import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { createTaskRetry, previewTaskRetry } from "@/lib/task-retry";
import { readTestMailRequest } from "@/lib/test-mail";
import { taskError } from "@/lib/send-queue/http";
type Context = { params: Promise<{ id: string }> };
export async function POST(request: Request, { params }: Context) {
  try {
    const user = await requireAuth(), { id } = await params, input = await readTestMailRequest(request);
    if (new URL(request.url).searchParams.get("preview") === "true") return NextResponse.json(await previewTaskRetry(prisma, user.id, id, input), { headers: { "Cache-Control": "no-store" } });
    return NextResponse.json(await createTaskRetry(prisma, user.id, id, input), { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return taskError(error); }
}
