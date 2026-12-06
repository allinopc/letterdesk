import { QueueError, type QueueTx, type QueueTask } from "./types";
import { validateAttachmentReferences } from "../attachments";

function integer(value: unknown, min: number, max: number, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new QueueError(`${field}必须是${min}..${max}之间的整数`);
  return value;
}
function strings(value: unknown, field: string, max = 100): string[] {
  if (!Array.isArray(value) || value.length > max || value.some((v) => typeof v !== "string" || !v.trim() || v.length > 200)) throw new QueueError(`${field}格式无效`);
  if (new Set(value).size !== value.length) throw new QueueError(`${field}不能重复`);
  return value;
}
export function parseTaskInput(input: unknown, existing?: QueueTask) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new QueueError("任务参数无效");
  const body = input as Record<string, unknown>;
  const get = (key: string, fallback: unknown) => Object.hasOwn(body, key) ? body[key] : fallback;
  const name = get("name", existing?.name);
  if (typeof name !== "string" || !name.trim() || name.length > 200) throw new QueueError("任务名称为必填，最多200字");
  const templateId = get("templateId", existing?.templateId);
  if (typeof templateId !== "string" || !templateId.trim() || templateId === "none") throw new QueueError("必须选择有效的邮件模板");
  const groupId = get("groupId", existing?.groupId ?? null);
  if (groupId !== null && (typeof groupId !== "string" || !groupId || groupId === "none")) throw new QueueError("分组参数无效");
  const accountIds = strings(get("accountIds", existing ? JSON.parse(existing.accountIds) : []), "发件账号");
  if (!accountIds.length) throw new QueueError("至少选择一个发件账号");
  const strategy = get("strategy", existing?.strategy ?? "round-robin");
  if (typeof strategy !== "string" || !["round-robin", "weighted", "optimal"].includes(strategy)) throw new QueueError("发送策略无效");
  const sendInterval = integer(get("sendInterval", existing?.sendInterval ?? 3000), 1000, 86400000, "发送间隔");
  const maxThreads = integer(get("maxThreads", existing?.maxThreads ?? 1), 1, 5, "并发数");
  const rawDate = get("scheduledAt", existing?.scheduledAt ?? null);
  let scheduledAt: string | null = null;
  if (rawDate !== null) {
    if (typeof rawDate !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(rawDate) || !Number.isFinite(Date.parse(rawDate))) throw new QueueError("定时时间须为含时区的有效ISO日期");
    const [year, month, day] = rawDate.slice(0, 10).split("-").map(Number);
    const calendar = new Date(Date.UTC(year, month - 1, day));
    if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) throw new QueueError("定时时间包含无效日期");
    scheduledAt = new Date(rawDate).toISOString();
  }
  const footerHtml = get("footerHtml", existing?.footerHtml ?? "");
  const unsubscribeLink = get("unsubscribeLink", existing?.unsubscribeLink ?? false);
  if (typeof footerHtml !== "string" || footerHtml.length > 100000 || typeof unsubscribeLink !== "boolean") throw new QueueError("页脚或退订参数无效");
  const tags = get("tagFilter", existing?.tagFilter ? JSON.parse(existing.tagFilter) : []);
  return { name: name.trim(), templateId, groupId: groupId as string | null, accountIds, strategy, sendInterval, maxThreads,
    scheduledAt, footerHtml, unsubscribeLink, tagFilter: tags === null ? [] : strings(tags, "标签"),
    attachments: get("attachments", existing ? JSON.parse(existing.attachments) : []) };
}
export async function validateTaskInput(db: QueueTx, userId: string, input: unknown, existing?: QueueTask) {
  const parsed = parseTaskInput(input, existing);
  const template = await db.template.findFirst({ where: { id: parsed.templateId, userId } });
  if (!template || !template.subject.trim() || (!template.htmlContent.trim() && !template.textContent?.trim())) throw new QueueError("模板不存在、不属于本人或内容为空");
  if (parsed.groupId && !await db.contactGroup.count({ where: { id: parsed.groupId, userId } })) throw new QueueError("分组不存在或不属于本人");
  if (await db.account.count({ where: { id: { in: parsed.accountIds }, userId, enabled: true } }) !== parsed.accountIds.length) throw new QueueError("发件账号不存在、不属于本人或已禁用");
  const attachments = await validateAttachmentReferences(userId, parsed.attachments);
  return { ...parsed, accountIds: JSON.stringify(parsed.accountIds), tagFilter: JSON.stringify(parsed.tagFilter), attachments: JSON.stringify(attachments) };
}
