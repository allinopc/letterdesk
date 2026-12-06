import { extractTemplateVariables } from "./template-content";
import { parseCandidateVariables, parseSubjectVariants, readCandidateVariables, readSubjectVariants, TemplateCandidatesError } from "./template-candidates";

export class TemplateInputError extends Error {
  constructor(message: string, public readonly status = 400) { super(message); }
}
const MAX_BODY_BYTES = 512 * 1024;
export async function readTemplateRequest(request: Request): Promise<unknown> {
  if (!request.body) throw new TemplateInputError("请提供模板内容");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) { await reader.cancel(); throw new TemplateInputError("模板请求超过512KB限制", 413); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new TemplateInputError("请求格式错误，请提交有效JSON"); }
}
type StoredTemplate = { name: string; subject: string; category: string | null; htmlContent: string; textContent: string | null; subjectVariants?: string; candidateVariables?: string };
export function parseTemplateInput(input: unknown, existing?: StoredTemplate) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TemplateInputError("模板参数必须为JSON对象");
  const body = input as Record<string, unknown>;
  const get = (key: string, fallback: unknown) => Object.hasOwn(body, key) ? body[key] : fallback;
  const name = get("name", existing?.name);
  let subject = get("subject", existing?.subject);
  let subjects: string[];
  let candidates;
  try {
    subjects = Object.hasOwn(body, "subjectVariants") ? parseSubjectVariants(body.subjectVariants) : existing?.subjectVariants ? readSubjectVariants(existing.subjectVariants, existing.subject) : [];
    if (Object.hasOwn(body, "subjectVariants") && subjects.length) subject = subjects[0];
    else if (Object.hasOwn(body, "subject") && subjects.length && typeof subject === "string") subjects = [subject, ...subjects.slice(1)];
    candidates = Object.hasOwn(body, "candidateVariables") ? parseCandidateVariables(body.candidateVariables) : readCandidateVariables(existing?.candidateVariables);
  } catch (error) {
    if (error instanceof TemplateCandidatesError) throw new TemplateInputError(error.message);
    throw error;
  }
  const category = get("category", existing?.category ?? null);
  const htmlContent = get("htmlContent", existing?.htmlContent ?? "");
  const textContent = get("textContent", existing?.textContent ?? null);
  if (typeof name !== "string" || !name.trim() || name.length > 200) throw new TemplateInputError("模板名称不能为空，最多200字");
  if (typeof subject !== "string" || !subject.trim() || subject.length > 500 || /[\r\n\x00]/.test(subject)) throw new TemplateInputError("邮件主题不能为空，最多500字且不能含换行");
  if (category !== null && (typeof category !== "string" || category.length > 60)) throw new TemplateInputError("分类最多60字");
  if (typeof htmlContent !== "string" || htmlContent.length > 250000 || /\x00/.test(htmlContent)) throw new TemplateInputError("HTML正文格式错误或超过250000字符");
  if (textContent !== null && (typeof textContent !== "string" || textContent.length > 100000 || /\x00/.test(textContent))) throw new TemplateInputError("纯文本格式错误或超过100000字符");
  if (!htmlContent.trim() && !(typeof textContent === "string" && textContent.trim())) throw new TemplateInputError("HTML或纯文本正文至少填写一种");
  const variables = extractTemplateVariables(subject, ...subjects, htmlContent, textContent || "");
  if (variables.length > 100) throw new TemplateInputError("模板最多支持100个不同变量");
  return { name, subject, category: category as string | null, htmlContent, textContent: textContent as string | null, variables: JSON.stringify(variables),
    subjectVariants: !Object.hasOwn(body, "subjectVariants") && !Object.hasOwn(body, "subject") && existing?.subjectVariants !== undefined ? existing.subjectVariants : JSON.stringify(subjects),
    candidateVariables: !Object.hasOwn(body, "candidateVariables") && existing?.candidateVariables !== undefined ? existing.candidateVariables : JSON.stringify(candidates) };
}
