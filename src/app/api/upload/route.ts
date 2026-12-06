import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { AttachmentError, MAX_ATTACHMENT_BYTES, saveAttachment } from "@/lib/attachments";
import { readUploadForm } from "@/lib/upload-body";

export async function POST(request: NextRequest) {
  try {
    const user = await requireAuth();
    const length = Number(request.headers.get("content-length"));
    if (length > MAX_ATTACHMENT_BYTES + 64 * 1024) {
      return NextResponse.json({ error: "文件超过 25MB 限制" }, { status: 413 });
    }
    // Attachments are private opaque bytes: no MIME parsing, public serving or script execution.
    const formData = await readUploadForm(request);
    const file = formData.get("file");
    if (!file || typeof file === "string") {
      return NextResponse.json({ error: "未提供文件" }, { status: 400 });
    }
    if (!file.size || file.size > MAX_ATTACHMENT_BYTES) {
      return NextResponse.json({ error: "附件不能为空，且不能超过 25MB" }, { status: 400 });
    }
    const attachment = await saveAttachment(user.id, file.name, Buffer.from(await file.arrayBuffer()));
    return NextResponse.json(attachment);
  } catch (error) {
    if (error instanceof AttachmentError || error instanceof SyntaxError || error instanceof TypeError) {
      return NextResponse.json({ error: error instanceof AttachmentError ? error.message : "上传请求格式错误" }, { status: 400 });
    }
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "未登录" }, { status: 401 });
    }
    return NextResponse.json({ error: "上传失败，请重试" }, { status: 500 });
  }
}
