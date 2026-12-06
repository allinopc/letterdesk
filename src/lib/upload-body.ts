import { AttachmentError, MAX_ATTACHMENT_BYTES } from "./attachments";

/** Bound multipart ingestion even for chunked requests without Content-Length. */
export async function readUploadForm(request: Request): Promise<FormData> {
  if (!request.body) throw new AttachmentError("未提供文件");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_ATTACHMENT_BYTES + 64 * 1024) {
        await reader.cancel();
        throw new AttachmentError("文件超过 25MB 限制");
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  try {
    return await new Response(Buffer.concat(chunks), { headers: { "Content-Type": request.headers.get("content-type") || "" } }).formData();
  } catch { throw new AttachmentError("上传请求格式错误"); }
}
