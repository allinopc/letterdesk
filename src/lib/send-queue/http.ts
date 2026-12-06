import { NextResponse } from "next/server";
import { AttachmentError } from "../attachments";
import { QueueError } from "./types";
import { TemplateInputError } from "../template-input";
export function taskError(error: unknown) {
  if (error instanceof QueueError) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof TemplateInputError) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof AttachmentError) return NextResponse.json({ error: error.message }, { status: 400 });
  if (error instanceof SyntaxError) return NextResponse.json({ error: "任务或关联数据格式无效，请核对后重试" }, { status: 400 });
  if (error instanceof Error && error.message === "Unauthorized") return NextResponse.json({ error: "未登录" }, { status: 401 });
  return NextResponse.json({ error: "任务操作失败，请稍后重试" }, { status: 500 });
}
