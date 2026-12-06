"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { accountIntervalMsToSeconds, accountIntervalSecondsToMs, ACCOUNT_INTERVAL_ERROR } from "@/lib/account-interval";
import { TaskPreflight, type TaskPreview } from "@/components/task-preflight";

export interface Task {
  id: string; name: string; templateId: string | null; groupId: string | null; tagFilter: string;
  accountIds: string; strategy: string; sendInterval: number; maxThreads: number; scheduledAt: string | null;
  attachments: string; footerHtml: string; unsubscribeLink: boolean; status: string; snapshotAt?: string | null;
  leaseOwner?: string | null; unknownCount: number; sentCount: number; failCount: number; totalCount: number; createdAt: string;
}
interface Attachment { filename: string; attachmentId: string }
interface Candidate { key: string; mode: "random" | "sequential"; values: string[] }
interface Template { id: string; name: string; subject: string; subjectVariants?: string; candidateVariables?: string }
interface Group { id: string; name: string; _count?: { contacts: number } }
interface Account { id: string; name: string; email: string; enabled: boolean; todaySent: number; dailyLimit: number; sendInterval: number }
interface Form {
  name: string; templateId: string; groupId: string; tagFilter: string[]; accountIds: string[]; strategy: string;
  intervalSeconds: string; maxThreads: string; scheduledAt: string; attachments: Attachment[]; footerHtml: string; unsubscribeLink: boolean;
}
type Errors = Partial<Record<keyof Form, string>>;
const selectClass = "flex h-9 w-full min-w-0 rounded-md border bg-background px-3 text-sm";
export function storedList<T>(value: string | T[] | null | undefined): T[] {
  if (Array.isArray(value)) return value;
  try { const parsed: unknown = JSON.parse(value || "[]"); return Array.isArray(parsed) ? parsed as T[] : []; } catch { return []; }
}
function localDate(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 23);
}
function initialForm(task: Task | null): Form {
  return { name: task?.name || "", templateId: task?.templateId || "", groupId: task?.groupId || "", tagFilter: storedList<string>(task?.tagFilter),
    accountIds: storedList<string>(task?.accountIds), strategy: task?.strategy || "round-robin", intervalSeconds: accountIntervalMsToSeconds(task?.sendInterval ?? 3000),
    maxThreads: String(task?.maxThreads ?? 1), scheduledAt: localDate(task?.scheduledAt ?? null), attachments: storedList<Attachment>(task?.attachments),
    footerHtml: task?.footerHtml || "", unsubscribeLink: task?.unsubscribeLink ?? false };
}
export function taskRequest(task: Task) {
  return { name: task.name, templateId: task.templateId, groupId: task.groupId, tagFilter: storedList<string>(task.tagFilter), accountIds: storedList<string>(task.accountIds),
    strategy: task.strategy, sendInterval: task.sendInterval, maxThreads: task.maxThreads, scheduledAt: task.scheduledAt, attachments: storedList<Attachment>(task.attachments),
    footerHtml: task.footerHtml, unsubscribeLink: task.unsubscribeLink, taskId: task.id };
}
export async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `请求失败（${response.status}）`);
  return data as T;
}

export function TaskEditor({ task, onClose, onSaved }: { task: Task | null; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState<Form>(() => initialForm(task));
  const initial = useRef(JSON.stringify(initialForm(task)));
  const [step, setStep] = useState(1);
  const [errors, setErrors] = useState<Errors>({});
  const [templates, setTemplates] = useState<Template[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [globalCandidates, setGlobalCandidates] = useState<Candidate[]>([]);
  const [tagInput, setTagInput] = useState("");
  const [configLoading, setConfigLoading] = useState(true);
  const [configError, setConfigError] = useState("");
  const [configRevision, setConfigRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const requestId = useRef<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const uploadRef = useRef(false);
  const [checking, setChecking] = useState(false);
  const checkRef = useRef(false);
  const [preview, setPreview] = useState<TaskPreview | null>(null);
  const [previewKey, setPreviewKey] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [discard, setDiscard] = useState(false);
  const revision = useRef(0);
  const selectedTemplate = templates.find(template => template.id === form.templateId);
  const subjects = storedList<string>(selectedTemplate?.subjectVariants);
  const localCandidates = storedList<Candidate>(selectedTemplate?.candidateVariables);
  const candidates = [...new Map([...globalCandidates.map(item => ({ ...item, scope: "全局" })), ...localCandidates.map(item => ({ ...item, scope: "模板局部" }))].map(item => [item.key, item])).values()];
  const formKey = JSON.stringify(form);
  const validPreview = !!preview && previewKey === formKey;
  const hasErrors = !!preview?.checks.some(check => check.severity === "error");
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([requestJson<Template[]>("/api/templates", { signal: controller.signal }), requestJson<Group[]>("/api/groups", { signal: controller.signal }),
      requestJson<Account[]>("/api/accounts", { signal: controller.signal }), requestJson<{ variables: Candidate[] }>("/api/template-variables", { signal: controller.signal })])
      .then(([nextTemplates, nextGroups, nextAccounts, globals]) => { if (!controller.signal.aborted) { setTemplates(nextTemplates); setGroups(nextGroups); setAccounts(nextAccounts); setGlobalCandidates(globals.variables); } })
      .catch(error => { if (!controller.signal.aborted) setConfigError(error instanceof Error ? error.message : "读取配置失败"); })
      .finally(() => { if (!controller.signal.aborted) setConfigLoading(false); });
    return () => controller.abort();
  }, [configRevision]);

  useEffect(() => {
    const prevent = (event: BeforeUnloadEvent) => { if (JSON.stringify(form) !== initial.current || tagInput.trim() || uploadRef.current || busyRef.current) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [form, tagInput]);

  const update = <K extends keyof Form>(key: K, value: Form[K]) => {
    revision.current++;
    setPreviewKey("");
    setForm(current => ({ ...current, [key]: value }));
    setErrors(current => ({ ...current, [key]: undefined }));
    setSaveError("");
  };
  const validate = (through = 3) => {
    const next: Errors = {};
    if (!form.name.trim() || form.name.length > 200) next.name = "请填写任务名称，最多200字。";
    if (form.groupId && !groups.some(group => group.id === form.groupId)) next.groupId = "原分组已不可用，请重新选择。";
    if (form.tagFilter.length > 100 || form.tagFilter.some(tag => !tag.trim() || tag.length > 200)) next.tagFilter = "标签最多100个，每个1–200字。";
    if (tagInput.trim()) next.tagFilter = "还有未添加的标签，请点击添加或清空输入后继续。";
    if (through >= 2 && !selectedTemplate) next.templateId = "请选择有效的邮件模板。";
    if (through >= 3) {
      if (!form.accountIds.length) next.accountIds = "请至少选择一个启用的发件账户。";
      else if (form.accountIds.some(id => !accounts.some(account => account.id === id && account.enabled))) next.accountIds = "所选账户包含已禁用或已删除项，请先取消选择。";
      if (accountIntervalSecondsToMs(form.intervalSeconds) === null) next.intervalSeconds = ACCOUNT_INTERVAL_ERROR;
      if (!/^[1-5]$/.test(form.maxThreads)) next.maxThreads = "最大线程数必须为1–5的整数。";
      if (!["round-robin", "weighted", "optimal"].includes(form.strategy)) next.strategy = "请选择有效的发送策略。";
      if (form.scheduledAt && (!Number.isFinite(Date.parse(form.scheduledAt)) || Date.parse(form.scheduledAt) <= Date.now())) next.scheduledAt = "定时时间必须是浏览器时区下的未来时间。";
    }
    setErrors(next);
    return next;
  };
  const firstErrorStep = (next: Errors) => next.name || next.groupId || next.tagFilter ? 1 : next.templateId ? 2 : 3;
  const payload = () => ({ name: form.name.trim(), templateId: form.templateId, groupId: form.groupId || null, tagFilter: form.tagFilter, accountIds: form.accountIds,
    strategy: form.strategy, sendInterval: accountIntervalSecondsToMs(form.intervalSeconds), maxThreads: Number(form.maxThreads), scheduledAt: form.scheduledAt ? new Date(form.scheduledAt).toISOString() : null,
    attachments: form.attachments, footerHtml: form.footerHtml, unsubscribeLink: form.unsubscribeLink });
  const close = () => {
    if (busyRef.current || uploadRef.current) return;
    if (formKey !== initial.current || tagInput.trim()) setDiscard(true); else onClose();
  };
  const check = async () => {
    if (checkRef.current || uploadRef.current || busyRef.current) return;
    const next = validate();
    if (Object.values(next).some(Boolean)) { setStep(firstErrorStep(next)); return; }
    checkRef.current = true;
    setChecking(true); setPreviewKey(""); setPreviewError("");
    const capturedKey = formKey, capturedRevision = revision.current;
    try {
      const result = await requestJson<TaskPreview>("/api/tasks/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload(), ...(task ? { taskId: task.id } : {}) }) });
      if (revision.current === capturedRevision) { setPreview(result); setPreviewKey(capturedKey); }
    } catch (error) { setPreviewError(error instanceof Error ? error.message : "核对失败，请重试。"); }
    finally { checkRef.current = false; setChecking(false); }
  };
  const save = async (intent: "draft" | "start" | "schedule") => {
    if (busyRef.current || checkRef.current || uploadRef.current) return;
    const next = validate();
    if (Object.values(next).some(Boolean)) { setStep(firstErrorStep(next)); return; }
    if (intent !== "draft" && (!validPreview || hasErrors)) { setSaveError("请先完成名单与内容核对，并修正所有错误。"); return; }
    busyRef.current = true; setBusy(true); setSaveError("");
    requestId.current ||= crypto.randomUUID();
    try {
      await requestJson(task ? `/api/tasks/${task.id}` : "/api/tasks", { method: task ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload(), intent, requestId: requestId.current, previewToken: preview?.previewToken }) });
      toast.success(intent === "draft" ? "草稿已保存，尚未入队" : intent === "schedule" ? "任务已确认定时" : "任务已确认入队");
      onSaved(); onClose();
    } catch (error) { setSaveError(error instanceof Error ? error.message : "保存失败，输入已保留。"); setPreviewKey(""); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const upload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    if (!files.length || uploadRef.current || busyRef.current) return;
    uploadRef.current = true; setUploading(true);
    try {
      for (const file of files) {
        const data = new FormData(); data.append("file", file);
        const result = await requestJson<Attachment>("/api/upload", { method: "POST", body: data });
        revision.current++; setPreviewKey(""); setForm(current => ({ ...current, attachments: [...current.attachments, { filename: result.filename, attachmentId: result.attachmentId }] }));
      }
    } catch (error) { toast.error(error instanceof Error ? error.message : "上传失败，其他输入已保留。"); }
    finally { uploadRef.current = false; setUploading(false); event.target.value = ""; }
  };
  const inline = (key: keyof Form) => errors[key] ? <p id={`task-error-${key}`} role="alert" className="mt-1 text-xs text-destructive">{errors[key]}</p> : null;
  const fieldProps = (key: keyof Form) => ({ "aria-invalid": !!errors[key], "aria-describedby": errors[key] ? `task-error-${key}` : undefined });
  const addTag = () => { const tag = tagInput.trim(); if (tag && !form.tagFilter.includes(tag)) update("tagFilter", [...form.tagFilter, tag]); setTagInput(""); };
  return <>
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent className="flex h-[92dvh] min-h-0 max-h-[92dvh] w-[calc(100%-1rem)] flex-col overflow-hidden p-0 sm:max-w-3xl" showCloseButton={false}>
        <DialogHeader className="shrink-0 border-b px-4 pb-4 pt-5 sm:px-6">
          <DialogTitle>{task ? "编辑群发任务" : "创建群发任务"}</DialogTitle>
          <p className="text-xs text-muted-foreground">先核对名单与内容，再明确选择保存草稿或发送。</p>
          <ol className="mt-2 grid grid-cols-4 gap-1" aria-label="创建任务步骤">{["收件人核对", "邮件内容", "发件配置", "汇总确认"].map((label, index) => <li key={label} aria-current={step === index + 1 ? "step" : undefined} className={`min-w-0 rounded-md px-1 py-2 text-center text-[11px] sm:text-xs ${step === index + 1 ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}><span className="mb-1 block tabular-nums">{index + 1}</span>{label}</li>)}</ol>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-5 sm:px-6">
          {configLoading ? <p role="status" className="py-8 text-center text-muted-foreground">正在读取最新模板、分组和发件账户…</p> : configError ? <div role="alert" className="rounded border border-destructive/40 p-3 text-destructive"><p>{configError}。当前输入已保留。</p><Button type="button" variant="outline" className="mt-3" onClick={() => { setConfigLoading(true); setConfigError(""); setConfigRevision(value => value + 1); }}>重试读取配置</Button></div> : <fieldset disabled={busy || uploading || checking} className="min-w-0 space-y-4">
            {step === 1 && <>
              <div><Label htmlFor="task-name">任务名称 *</Label><Input id="task-name" value={form.name} maxLength={200} onChange={event => update("name", event.target.value)} placeholder="例如：12月产品更新" {...fieldProps("name")} />{inline("name")}</div>
              <div><Label htmlFor="task-group">联系人范围 *</Label><select id="task-group" className={selectClass} value={form.groupId} onChange={event => update("groupId", event.target.value)} {...fieldProps("groupId")}><option value="">全部联系人</option>{groups.map(group => <option key={group.id} value={group.id}>{group.name}（{group._count?.contacts ?? 0} 人）</option>)}</select>{inline("groupId")}<p className="mt-1 text-xs text-muted-foreground">名单在汇总确认时按最新数据核对；黑名单、重复邮箱和不匹配标签将排除。</p></div>
              <div className="space-y-2"><Label htmlFor="task-tag">标签筛选（可选，满足任一所选标签）</Label><div className="flex gap-2"><Input id="task-tag" value={tagInput} onChange={event => setTagInput(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); addTag(); } }} placeholder="选择或输入标签" maxLength={200} /><Button type="button" variant="outline" onClick={addTag} disabled={!tagInput.trim()}>添加</Button></div><div className="flex flex-wrap gap-2">{form.tagFilter.map(tag => <Button key={tag} type="button" variant="outline" size="sm" className="max-w-full whitespace-normal break-all" onClick={() => update("tagFilter", form.tagFilter.filter(value => value !== tag))} aria-label={`移除标签 ${tag}`}>{tag} ×</Button>)}</div>{inline("tagFilter")}<p className="text-xs text-muted-foreground">不选标签代表不按标签限制；旧任务的标签已保留。</p></div>
            </>}
            {step === 2 && <>
              <div><Label htmlFor="task-template">邮件模板 *</Label><select id="task-template" className={selectClass} value={form.templateId} onChange={event => update("templateId", event.target.value)} {...fieldProps("templateId")}><option value="">请选择邮件模板</option>{templates.map(template => <option key={template.id} value={template.id}>{template.name}</option>)}</select>{inline("templateId")}</div>
              {selectedTemplate && <div className="space-y-3 rounded-md border p-3"><h3 className="font-medium">完整主题轮换（{subjects.length || 1} 条）</h3><ol className="list-inside list-decimal space-y-1 text-sm [overflow-wrap:anywhere]">{(subjects.length ? subjects : [selectedTemplate.subject]).map((subject, index) => <li key={index}>{subject}</li>)}</ol><h3 className="font-medium">生效候选变量</h3>{candidates.length ? candidates.map(candidate => <p key={candidate.key} className="break-words text-xs">{`{{${candidate.key}}}`} · {candidate.scope} · {candidate.mode === "random" ? "随机" : "顺序"} · {candidate.values.length} 条候选</p>) : <p className="text-xs text-muted-foreground">无候选变量，沿用联系人变量。</p>}<p className="text-xs text-muted-foreground">局部优先于全局，候选优先于同名联系人扩展值。最终正文及缺失变量在第4步查看。</p></div>}
              <div><Label htmlFor="task-attachment">附件（可选）</Label><Input id="task-attachment" type="file" multiple onChange={upload} disabled={uploading || busy || checking} />{uploading && <p role="status" className="mt-1 text-xs">正在上传，请等待完成后继续。</p>}<ul className="mt-2 space-y-2">{form.attachments.map((attachment, index) => <li key={`${attachment.attachmentId}-${index}`} className="flex items-center justify-between gap-2 rounded border px-2 py-1 text-sm"><span className="min-w-0 break-all">{attachment.filename}</span><Button type="button" variant="ghost" size="sm" onClick={() => update("attachments", form.attachments.filter((_, item) => item !== index))} aria-label={`移除附件 ${attachment.filename}`}>移除</Button></li>)}</ul><p className="mt-1 text-xs text-muted-foreground">仅支持本人上传的附件，总大小不超过25MB；旧路径附件需移除并重新上传。</p></div>
              <div className="flex items-center justify-between gap-3"><Label htmlFor="task-unsubscribe">启用退订链接</Label><Switch id="task-unsubscribe" checked={form.unsubscribeLink} onCheckedChange={value => update("unsubscribeLink", value)} /></div>
              <div><Label htmlFor="task-footer">页脚 HTML（可选）</Label><Textarea id="task-footer" value={form.footerHtml} maxLength={100000} onChange={event => update("footerHtml", event.target.value)} className="min-h-24 font-mono text-sm" placeholder="填写公司信息、联系方式等" /></div>
            </>}
            {step === 3 && <>
              <div className="space-y-2"><Label>发件账户 *</Label><div className="max-h-60 space-y-2 overflow-y-auto rounded-md border p-3">{accounts.length ? accounts.map(account => <label key={account.id} className="flex items-start gap-3 rounded p-1"><Checkbox checked={form.accountIds.includes(account.id)} disabled={!account.enabled && !form.accountIds.includes(account.id)} onCheckedChange={checked => update("accountIds", checked ? [...form.accountIds, account.id] : form.accountIds.filter(id => id !== account.id))} aria-label={`选择发件账户 ${account.name}`} /><span className="min-w-0 text-sm"><span className="block break-words">{account.name} · {account.email}{!account.enabled && "（已禁用，仅可取消选择）"}</span><span className="text-xs text-muted-foreground">今日已用 {account.todaySent}/{account.dailyLimit} · 账号间隔 {account.sendInterval / 1000} 秒</span></span></label>) : <p className="text-sm text-muted-foreground">尚无发件账户，请先在账户管理中配置。</p>}{form.accountIds.filter(id => !accounts.some(account => account.id === id)).map(id => <div key={id} className="flex items-center justify-between gap-2 text-xs text-destructive"><span className="break-all">已失效账户：{id}</span><Button type="button" size="sm" variant="outline" onClick={() => update("accountIds", form.accountIds.filter(value => value !== id))}>移除</Button></div>)}</div>{inline("accountIds")}<p className="text-xs text-muted-foreground">额度仅供核对，不代表可立即发完；实际发送受账号额度与等待间隔约束。</p></div>
              <div className="grid gap-3 sm:grid-cols-2"><div><Label htmlFor="task-strategy">发送策略 *</Label><select id="task-strategy" className={selectClass} value={form.strategy} onChange={event => update("strategy", event.target.value)}><option value="round-robin">轮询</option><option value="weighted">加权</option><option value="optimal">最优</option></select>{inline("strategy")}</div><div><Label htmlFor="task-interval">任务间隔（秒）*</Label><Input id="task-interval" inputMode="decimal" value={form.intervalSeconds} onChange={event => update("intervalSeconds", event.target.value)} {...fieldProps("intervalSeconds")} />{inline("intervalSeconds")}<p className="mt-1 text-xs text-muted-foreground">1–86400秒，最多3位小数；实际取任务与账号间隔较大值。</p></div></div>
              <div><Label htmlFor="task-threads">最大线程数 *</Label><Input id="task-threads" inputMode="numeric" value={form.maxThreads} onChange={event => update("maxThreads", event.target.value)} {...fieldProps("maxThreads")} />{inline("maxThreads")}<p className="mt-1 text-xs text-muted-foreground">1–5个线程，仍遵守各账户额度与间隔。</p></div>
              <div><Label htmlFor="task-scheduled">定时发送（可选）</Label><Input id="task-scheduled" type="datetime-local" step="0.001" value={form.scheduledAt} onChange={event => update("scheduledAt", event.target.value)} {...fieldProps("scheduledAt")} />{inline("scheduledAt")}<p className="mt-1 text-xs text-muted-foreground">浏览器时区：{timezone}。留空为手动确认立即启动。{form.scheduledAt && Number.isFinite(Date.parse(form.scheduledAt)) && ` 当前选择：${new Date(form.scheduledAt).toLocaleString("zh-CN", { timeZoneName: "short" })}`}</p></div>
            </>}
            {step === 4 && <>
              <div className="space-y-1 rounded-md bg-muted p-3 text-sm"><p className="break-words font-medium">{form.name}</p><p>范围：{groups.find(group => group.id === form.groupId)?.name || "全部联系人"}</p><p className="break-words">标签：{form.tagFilter.join("、") || "不限"}</p><p>账户：{form.accountIds.length} 个 · {form.intervalSeconds} 秒 · {form.maxThreads} 线程</p><p className="break-words">{form.scheduledAt ? `定时：${new Date(form.scheduledAt).toLocaleString("zh-CN", { timeZoneName: "short" })}` : "启动方式：确认后立即入队"}</p></div>
              <Button type="button" variant="outline" onClick={check} disabled={checking || busy || uploading}>{checking ? "正在核对…" : "核对名单与内容"}</Button>
              {previewError && <p role="alert" className="rounded border border-destructive/40 p-3 text-sm text-destructive">{previewError}。输入已保留，请重试核对。</p>}
              {preview ? <TaskPreflight preview={preview} valid={validPreview} /> : <p className="text-sm text-muted-foreground">请核对最新名单、内容与规则提示；核对不会保存任务或发送邮件。</p>}
              <p className="text-xs text-muted-foreground">保存草稿不会入队。确认启动或确认定时后会冻结名单和内容，之后不能编辑。</p>
            </>}
          </fieldset>}
          {saveError && <p role="alert" className="mt-4 rounded border border-destructive/40 p-3 text-sm text-destructive">{saveError} 输入已保留。</p>}
        </div>
        <DialogFooter className="m-0 shrink-0 flex-row flex-wrap gap-2 rounded-none px-4 sm:px-6">
          <Button type="button" variant="outline" onClick={close} disabled={busy || uploading}>{busy ? "正在保存…" : "取消"}</Button>
          {step > 1 && <Button type="button" variant="outline" onClick={() => setStep(current => current - 1)} disabled={busy || checking || uploading}>上一步</Button>}
          {step < 4 ? <Button type="button" disabled={configLoading || !!configError || busy || uploading} onClick={() => { const next = validate(step); if (!Object.values(next).some(Boolean)) setStep(current => current + 1); }}>下一步</Button> : <><Button type="button" variant="outline" title="填写必填项后可保存，无需发送预检通过" disabled={busy || checking || uploading} onClick={() => save("draft")}>保存草稿</Button><Button type="button" disabled={busy || checking || uploading || !validPreview || hasErrors} onClick={() => save(form.scheduledAt ? "schedule" : "start")}>{form.scheduledAt ? "确认定时" : "确认启动"}</Button></>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <AlertDialog open={discard} onOpenChange={setDiscard}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>放弃未保存的修改？</AlertDialogTitle><AlertDialogDescription>当前输入尚未保存。继续编辑可保留草稿，放弃后将关闭此窗口。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><Button variant="outline" onClick={() => setDiscard(false)}>继续编辑</Button><Button variant="destructive" onClick={() => { setDiscard(false); onClose(); }}>放弃修改</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </>;
}
