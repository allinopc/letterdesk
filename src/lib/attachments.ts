import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, realpath } from "node:fs/promises";
import { join, resolve, sep } from "node:path";

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_ATTACHMENTS = 10;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export class AttachmentError extends Error {}
export interface AttachmentReference { attachmentId: string; filename: string }
export interface ApprovedAttachment { filename: string; content: Buffer }

function ownerDirectory(userId: string) {
  const owner = createHash("sha256").update(userId).digest("hex");
  return join(resolve(process.env.UPLOAD_DIR || "/app/data/uploads"), owner);
}

function invalidAttachment(): never {
  throw new AttachmentError("附件无效、已丢失或不属于当前用户，请移除旧附件并重新上传");
}

async function readPrivateFile(directory: string, name: string, maxSize: number) {
  const target = join(directory, name);
  const actual = await realpath(target);
  if (!actual.startsWith(directory + sep) || actual !== target) invalidAttachment();
  const file = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxSize) invalidAttachment();
    // Bound allocation and reads even if the file grows after stat().
    const buffer = Buffer.alloc(Math.min(stat.size + 1, maxSize + 1));
    let bytesRead = 0;
    while (bytesRead < buffer.length) {
      const result = await file.read(buffer, bytesRead, buffer.length - bytesRead, null);
      if (!result.bytesRead) break;
      bytesRead += result.bytesRead;
    }
    if (bytesRead !== stat.size || bytesRead > maxSize) invalidAttachment();
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

export async function saveAttachment(userId: string, filename: string, content: Buffer): Promise<AttachmentReference> {
  if (!content.length || content.length > MAX_ATTACHMENT_BYTES) {
    throw new AttachmentError("附件不能为空，且不能超过 25MB");
  }
  const displayName = filename.replace(/[\\/\x00-\x1f\x7f]/g, "_").slice(0, 200) || "attachment";
  const attachmentId = randomUUID();
  const owner = ownerDirectory(userId);
  await mkdir(owner, { recursive: true, mode: 0o700 });
  const directory = join(await realpath(owner), attachmentId);
  await mkdir(directory, { mode: 0o700 });
  // Stored files are opaque mail content, never served or executed by the web server.
  const file = await open(join(directory, "content"), "wx", 0o600);
  try { await file.writeFile(content); } finally { await file.close(); }
  const metadata = await open(join(directory, "metadata.json"), "wx", 0o600);
  try {
    await metadata.writeFile(JSON.stringify({ filename: displayName, size: content.length }));
  } finally { await metadata.close(); }
  return { attachmentId, filename: displayName };
}

export function parseAttachmentReferences(input: unknown): AttachmentReference[] {
  if (!Array.isArray(input) || input.length > MAX_ATTACHMENTS) {
    throw new AttachmentError("附件列表无效，最多允许 10 个附件");
  }
  return input.map((entry) => {
    if (!entry || typeof entry !== "object" || Object.keys(entry).some((key) => !["attachmentId", "filename"].includes(key)) ||
        typeof entry.attachmentId !== "string" || !ID_PATTERN.test(entry.attachmentId)) invalidAttachment();
    return { attachmentId: entry.attachmentId, filename: "" };
  });
}

async function loadAttachment(userId: string, reference: AttachmentReference): Promise<ApprovedAttachment> {
  try {
    const owner = await realpath(ownerDirectory(userId));
    const expected = join(owner, reference.attachmentId);
    const directory = await realpath(expected);
    if (directory !== expected) invalidAttachment();
    const metadata = JSON.parse((await readPrivateFile(directory, "metadata.json", 4096)).toString("utf8"));
    if (typeof metadata.filename !== "string" || !metadata.filename || /[\\/\x00-\x1f\x7f]/.test(metadata.filename)) invalidAttachment();
    const content = await readPrivateFile(directory, "content", MAX_ATTACHMENT_BYTES);
    if (!content.length || content.length !== metadata.size) invalidAttachment();
    return { filename: metadata.filename, content };
  } catch (error) {
    if (error instanceof AttachmentError) throw error;
    invalidAttachment();
  }
}

export async function resolveAttachments(userId: string, input: unknown): Promise<ApprovedAttachment[]> {
  const references = parseAttachmentReferences(input);
  const approved: ApprovedAttachment[] = [];
  let total = 0;
  for (const reference of references) {
    const attachment = await loadAttachment(userId, reference);
    total += attachment.content.length;
    if (total > MAX_ATTACHMENT_BYTES) throw new AttachmentError("附件总大小不能超过 25MB");
    approved.push(attachment);
  }
  return approved;
}

export async function validateAttachmentReferences(userId: string, input: unknown): Promise<AttachmentReference[]> {
  const references = parseAttachmentReferences(input);
  const approved = await resolveAttachments(userId, references);
  return references.map((ref, index) => ({ ...ref, filename: approved[index].filename }));
}

export function parseStoredAttachments(value: string): unknown {
  try { return JSON.parse(value); } catch { invalidAttachment(); }
}
