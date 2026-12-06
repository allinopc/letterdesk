import { createHash } from "node:crypto";
import { normalizeEmail, QueueError, type QueueTask, type QueueTx } from "./types";
import { renderTemplateContent, extractTemplateVariables } from "../template-content";
import { mergeCandidateVariables, readCandidateVariables, readSubjectVariants, selectCandidateValues, TemplateCandidatesError } from "../template-candidates";

type Recipient = { id: string; email: string; tags: string; name?: string | null; customer?: string | null; variables?: string };
type Block = { type: string; value: string };
export function selectRecipients<T extends Recipient>(contacts: T[], blacklist: Block[], tags: string[], historicalEmails: Iterable<string> = []) {
  const emails = new Set(blacklist.filter(b => b.type === "email").map(b => normalizeEmail(b.value)));
  const domains = new Set(blacklist.filter(b => b.type === "domain").map(b => normalizeEmail(b.value)));
  const seen = new Set(Array.from(historicalEmails, normalizeEmail));
  const summary = { matched: contacts.length, eligible: 0, duplicate: 0, blacklisted: 0, tagExcluded: 0, invalid: 0 };
  const recipients: T[] = [];
  for (const contact of contacts) {
    const email = normalizeEmail(contact.email);
    if (seen.has(email)) { summary.duplicate++; continue; }
    if (emails.has(email) || domains.has(email.split("@")[1])) { summary.blacklisted++; continue; }
    let contactTags: unknown;
    try { contactTags = JSON.parse(contact.tags || "[]"); } catch { throw new QueueError("联系人标签格式无效，请核对后继续"); }
    if (!Array.isArray(contactTags)) throw new QueueError("联系人标签格式无效，请核对后继续");
    if (tags.length && !tags.some(tag => contactTags.includes(tag))) { summary.tagExcluded++; continue; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { summary.invalid++; continue; }
    seen.add(email); recipients.push(contact);
  }
  summary.eligible = recipients.length;
  return { recipients, summary };
}
export function candidateRandomIndex(taskId: string, email: string, key: string, length: number): number {
  if (!Number.isSafeInteger(length) || length < 1 || length > 200) throw new QueueError("候选内容数量无效");
  const limit = 0x100000000 - (0x100000000 % length);
  for (let attempt = 0; ; attempt++) {
    const draw = createHash("sha256").update(JSON.stringify([taskId, normalizeEmail(email), key, attempt])).digest().readUInt32BE(0);
    if (draw < limit) return draw % length;
  }
}
function objectVariables(raw: string): Record<string, string> {
  let value: unknown;
  try { value = JSON.parse(raw || "{}"); } catch { throw new QueueError("联系人变量格式无效，请核对后继续"); }
  if (!value || Array.isArray(value) || typeof value !== "object") throw new QueueError("联系人变量格式无效，请核对后继续");
  return Object.fromEntries(Object.entries(value).map(([key, val]) => [key, String(val)]));
}
export async function buildMailPlan(tx: QueueTx, task: Pick<QueueTask, "userId" | "templateId" | "groupId" | "tagFilter">, historicalEmails: Iterable<string> = []) {
  const template = task.templateId ? await tx.template.findFirst({ where: { id: task.templateId, userId: task.userId } }) : null;
  if (!template || !template.subject.trim() || (!template.htmlContent.trim() && !template.textContent?.trim())) throw new QueueError("请关联有效且内容非空的本人邮件模板");
  const global = await tx.templateVariableSet.findUnique({ where: { userId: task.userId } });
  try {
    const subjects = readSubjectVariants(template.subjectVariants, template.subject);
    const local = readCandidateVariables(template.candidateVariables);
    const candidates = mergeCandidateVariables(readCandidateVariables(global?.data), local);
    const blacklist = await tx.blacklist.findMany({ where: { userId: task.userId } });
    const contacts = await tx.contact.findMany({ where: { userId: task.userId, ...(task.groupId ? { groupId: task.groupId } : {}) }, orderBy: { id: "asc" } });
    const tags: string[] = JSON.parse(task.tagFilter || "[]");
    const selected = selectRecipients(contacts, blacklist, tags, historicalEmails);
    return { template, global, subjects, local, candidates, blacklist, contacts, ...selected };
  } catch (error) {
    if (error instanceof TemplateCandidatesError) throw new QueueError(error.message);
    throw error;
  }
}
export type MailPlan = Awaited<ReturnType<typeof buildMailPlan>>;
export function renderPlannedEmail(plan: MailPlan, contact: Recipient, ordinal: number, taskId: string) {
  const email = normalizeEmail(contact.email);
  const chosen = selectCandidateValues(plan.candidates, ordinal, (key, length) => candidateRandomIndex(taskId, email, key, length));
  const variables = { name: contact.name || email, email, customer: contact.customer || "", ...objectVariables(contact.variables || "{}"), ...chosen };
  const sourceSubject = plan.subjects[ordinal % plan.subjects.length];
  const sourceText = plan.template.textContent || "";
  const missingVariables = extractTemplateVariables(sourceSubject, plan.template.htmlContent, sourceText).filter(key => !Object.hasOwn(variables, key) || !String(variables[key as keyof typeof variables]).trim());
  return { email, variables, subject: renderTemplateContent(sourceSubject, variables), html: renderTemplateContent(plan.template.htmlContent, variables, true), text: renderTemplateContent(sourceText, variables), missingVariables };
}
