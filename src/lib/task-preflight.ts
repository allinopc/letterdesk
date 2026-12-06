import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { buildMailPlan, renderPlannedEmail, type MailPlan } from "./send-queue/plan";
import { QueueError, type QueueTx, type QueueTask } from "./send-queue/types";
import { validateTaskInput } from "./send-queue/validation";
import { createTemplatePreview, escapeTemplateHtml, htmlToPlainText, extractTemplateVariables } from "./template-content";
import { getDefaultSpamWords } from "./spam-detector";
import { currentAccountUsage } from "./account-usage";

type Check = { severity: "error" | "warning" | "info"; code: string; message: string };
function secret() { const value = process.env.JWT_SECRET; if (!value || value.length < 32) throw new Error("JWT_SECRET is required for task confirmation"); return value; }
export function issuePreviewToken(userId: string, digest: string, now = new Date()): string {
  const value = Buffer.from(JSON.stringify({ u: userId, d: digest, e: now.getTime() + 10 * 60 * 1000 })).toString("base64url");
  return value + "." + createHmac("sha256", secret()).update(value).digest("base64url");
}
export function validatePreviewToken(token: unknown, userId: string, digest: string, now = new Date()): boolean {
  if (typeof token !== "string" || token.length > 2048) return false;
  try {
    const [value, signature, extra] = token.split("."); if (!value || !signature || extra) return false;
    const expected = createHmac("sha256", secret()).update(value).digest(); const actual = Buffer.from(signature, "base64url");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return false;
    const data = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    return data.u === userId && data.d === digest && Number.isSafeInteger(data.e) && data.e >= now.getTime() && data.e <= now.getTime() + 10 * 60 * 1000;
  } catch { return false; }
}
export function taskIntent(input: unknown): "draft" | "start" | "schedule" {
  const value = input && typeof input === "object" && "intent" in input ? input.intent : "draft";
  if (value !== "draft" && value !== "start" && value !== "schedule") throw new QueueError("任务操作类型无效");
  return value;
}
function contentChecks(plan: MailPlan, footer: string, unsubscribe: boolean): Check[] {
  const checks: Check[] = [];
  if (plan.summary.invalid) checks.push({ severity: "error", code: "INVALID_RECIPIENT", message: `${plan.summary.invalid}个邮箱格式无效，需修正后才能启动` });
  if (!plan.summary.eligible) checks.push({ severity: "error", code: "NO_RECIPIENTS", message: "当前范围没有可发送的有效唯一收件人" });
  if (!unsubscribe) checks.push({ severity: "warning", code: "NO_UNSUBSCRIBE", message: "未启用任务退订链接，请核对你的退订处理方式" });
  if (!footer.trim()) checks.push({ severity: "info", code: "NO_FOOTER", message: "未填写任务页脚，请核对邮件中的发件人信息" });
  const hits = getDefaultSpamWords().filter(word => [...plan.subjects, htmlToPlainText(plan.template.htmlContent), plan.template.textContent || ""].some(value => value.includes(word)));
  if (hits.length) checks.push({ severity: "warning", code: "WORD_MATCH", message: `静态模板命中预置词：${hits.slice(0, 12).join("、")}${hits.length > 12 ? "等" : ""}。仅为文字规则提示，不预测入箱或投递概率` });
  const missing = new Set<string>();
  for (const [ordinal, contact] of plan.recipients.entries()) for (const key of renderPlannedEmail(plan, contact, ordinal, "preview-sample").missingVariables) missing.add(key);
  if (missing.size) checks.push({ severity: "warning", code: "MISSING_VARIABLES", message: `部分收件人缺少变量：${[...missing].slice(0, 20).join("、")}。空值保持原渲染规则，请核对` });
  const referenced = extractTemplateVariables(...plan.subjects, plan.template.htmlContent, plan.template.textContent || "");
  const candidateWords = [...new Set(plan.candidates.filter(candidate => referenced.includes(candidate.key)).flatMap(candidate => candidate.values).flatMap(value => getDefaultSpamWords().filter(word => value.includes(word))))];
  if (candidateWords.length) checks.push({ severity: "warning", code: "CANDIDATE_WORD_MATCH", message: `已引用的候选内容命中预置词：${candidateWords.slice(0, 12).join("、")}。所有候选均按文字规则检查，此提示不预测投递结果` });
  const variantTokens = plan.candidates.filter(candidate => referenced.includes(candidate.key)).flatMap(candidate => candidate.values).some(value => extractTemplateVariables(value).length);
  if (variantTokens) checks.push({ severity: "info", code: "LITERAL_CANDIDATES", message: "候选内容含占位符文字，候选值不会递归展开" });
  checks.push({ severity: "info", code: "CHECK_SCOPE", message: "本检查核对名单、变量和文字规则；未检测公网邮箱是否存在，不构成法律结论或送达保证" });
  return checks;
}
export async function prepareTaskPreview(tx: QueueTx, userId: string, input: unknown, existing?: QueueTask, now = new Date()) {
  const data = await validateTaskInput(tx, userId, input, existing);
  const plan = await buildMailPlan(tx, { ...data, userId });
  const accountIds: string[] = JSON.parse(data.accountIds);
  const storedAccounts = await tx.account.findMany({ where: { userId, id: { in: accountIds } }, orderBy: { id: "asc" } });
  const accounts = storedAccounts.map(account => ({ id: account.id, name: account.name, email: account.email, enabled: account.enabled, todaySent: currentAccountUsage(account, now).todaySent, dailyLimit: account.dailyLimit, sendInterval: account.sendInterval }));
  const checks = contentChecks(plan, data.footerHtml, data.unsubscribeLink);
  const savedSettings = await tx.setting.findUnique({ where: { userId } });
  let customWords: string[] = [];
  try { const words: unknown = JSON.parse(savedSettings?.data || "{}").spamWords; if (Array.isArray(words)) customWords = [...new Set(words.filter((word): word is string => typeof word === "string" && !!word.trim() && word.length <= 200).map(word => word.trim()))].slice(0, 500); } catch { /* A malformed legacy setting does not alter delivery content. */ }
  if (customWords.length) {
    const source = [...plan.subjects, htmlToPlainText(plan.template.htmlContent), plan.template.textContent || "", htmlToPlainText(data.footerHtml)].join("\n").toLocaleLowerCase();
    const hits = customWords.filter(word => source.includes(word.toLocaleLowerCase()));
    if (hits.length) checks.push({ severity: "warning", code: "CUSTOM_WORD_MATCH", message: `模板或页脚命中自定义检查词：${hits.slice(0, 12).join("、")}。仅为文字提示，不阻止发送，也不预测投递结果` });
    const referenced = extractTemplateVariables(...plan.subjects, plan.template.htmlContent, plan.template.textContent || "");
    const candidates = plan.candidates.filter(candidate => referenced.includes(candidate.key)).flatMap(candidate => candidate.values).join("\n").toLocaleLowerCase();
    const candidateHits = customWords.filter(word => candidates.includes(word.toLocaleLowerCase()));
    if (candidateHits.length) checks.push({ severity: "warning", code: "CUSTOM_CANDIDATE_WORD_MATCH", message: `已引用候选内容命中自定义检查词：${candidateHits.slice(0, 12).join("、")}。仅为文字提示，请核对内容` });
  }
  const boundProxyIds = [...new Set(storedAccounts.flatMap(account => account.proxyId ? [account.proxyId] : []))];
  if (boundProxyIds.length && await tx.proxyEndpoint.count({ where: { id: { in: boundProxyIds }, userId, enabled: true } }) !== boundProxyIds.length) checks.push({ severity: "error", code: "PROXY_DISABLED", message: "所选邮箱有关联代理已停用或不存在，请先处理代理绑定" });
  if (!accounts.length) checks.push({ severity: "error", code: "NO_ACCOUNTS", message: "请选择至少一个已启用的发件账号" });
  if (accounts.length && accounts.every(account => account.dailyLimit === 0 || account.todaySent >= account.dailyLimit)) checks.push({ severity: "warning", code: "QUOTA_WAIT", message: "所选账号当前日额度已用完或为0，启动后可能等待额度" });
  const identity = { taskId: existing?.id || null, data, template: { id: plan.template.id, subject: plan.template.subject, subjectVariants: plan.template.subjectVariants, candidateVariables: plan.template.candidateVariables, htmlContent: plan.template.htmlContent, textContent: plan.template.textContent }, global: plan.global?.data || "[]", contacts: plan.contacts.map(c => [c.id, c.email, c.name, c.customer, c.tags, c.variables]), blacklist: plan.blacklist.map(b => [b.type, b.value]).sort(), accounts: storedAccounts.map(a => [a.id, a.enabled, a.email, a.host, a.port, a.secure, a.authUser, createHash("sha256").update(a.authPass).digest("hex"), a.dailyLimit, a.hourlyLimit, a.sendInterval, a.weight, ...(a.proxyConfig ? [createHash("sha256").update(a.proxyConfig).digest("hex")] : [])]) };
  const digest = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  const samples = plan.recipients.slice(0, 3).map((contact, ordinal) => {
    const rendered = renderPlannedEmail(plan, contact, ordinal, "preview-sample");
    const body = rendered.html.trim() ? rendered.html + data.footerHtml : `<pre style="white-space:pre-wrap;overflow-wrap:anywhere;font:16px/1.75 sans-serif">${escapeTemplateHtml(rendered.text)}</pre>` + data.footerHtml;
    return { ordinal: ordinal + 1, email: rendered.email, subject: rendered.subject, html: createTemplatePreview(body), text: rendered.text, missingVariables: rendered.missingVariables, randomIsSample: plan.candidates.some(c => c.mode === "random") };
  });
  return { data, digest, plan, response: { previewToken: issuePreviewToken(userId, digest, now), summary: plan.summary, template: { name: plan.template.name, subjects: plan.subjects, candidateSources: plan.candidates.map(c => ({ key: c.key, mode: c.mode, scope: plan.local.some(local => local.key === c.key) ? "local" as const : "global" as const })) }, samples, checks, accounts, generatedAt: now.toISOString() } };
}
export function assertTaskConfirmation(prepared: Awaited<ReturnType<typeof prepareTaskPreview>>, input: unknown, userId: string, now = new Date()) {
  const body = input as Record<string, unknown>;
  if (!validatePreviewToken(body.previewToken, userId, prepared.digest, now)) throw new QueueError("名单、模板或发件配置已变化，或核对已过期，请重新核对后确认发送", 409);
  if (prepared.response.checks.some(check => check.severity === "error")) throw new QueueError("发送核对存在阻止项，请处理后再确认");
  const intent = taskIntent(body);
  if (intent === "schedule" && (!prepared.data.scheduledAt || new Date(prepared.data.scheduledAt) <= now)) throw new QueueError("定时发送请选择未来时间");
  if (intent === "start" && prepared.data.scheduledAt) throw new QueueError("立即启动请清空定时时间，或选择确认定时");
}
