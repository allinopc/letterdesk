"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Bold, Braces, Code, Heading2, Link2, List, LoaderCircle, Monitor, Plus, Smartphone, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { DEFAULT_TEMPLATES } from "@/lib/default-templates";
import { TemplateCandidateEditor, normalizeCandidateDraft } from "@/components/template-candidate-editor";
import { readGlobalVariableSet } from "@/components/template-global-variables";
import { candidateLines, mergeCandidateVariables, parseSubjectVariants, selectCandidateValues, type CandidateVariable } from "@/lib/template-candidates";
import { composeTemplateEmail, createTemplatePreview, escapeTemplateHtml, extractTemplateVariables, htmlToPlainText, isValidTemplateVariableName, renderTemplateContent, templateContentWarnings, type TemplateDraft } from "@/lib/template-content";

type Mode = "simple" | "html";
type InsertTarget = "subject" | "subjects" | "body" | "text";
type Confirm = { kind: "close" | "convert" | "plain" | "preset"; preset?: number };
const BUILTIN_VARIABLES = { name: "联系人姓名", email: "联系人邮箱", customer: "客户名称" };
const ownValue = (values: Record<string, string>, key: string) => Object.hasOwn(values, key) ? values[key] : "";
export interface TemplateEditorProps { initial: TemplateDraft; templateId?: string; startMode?: Mode; onClose: () => void; onSaved: () => void }

export function TemplateEditor({ initial, templateId, startMode = "html", onClose, onSaved }: TemplateEditorProps) {
  const [draft, setDraft] = useState<TemplateDraft>(() => ({ ...initial }));
  const [extraSubjects, setExtraSubjects] = useState(() => (initial.subjectVariants || []).slice(1).join("\n"));
  const [globalVariables, setGlobalVariables] = useState<CandidateVariable[]>([]);
  const [globalStatus, setGlobalStatus] = useState<"loading" | "ready" | "error">("loading");
  const [globalRetry, setGlobalRetry] = useState(0);
  const [previewNumber, setPreviewNumber] = useState(1);
  const [randomSample, setRandomSample] = useState(1);
  const [subjectOverride, setSubjectOverride] = useState<number | null>(null);
  const [mode, setMode] = useState<Mode>(startMode);
  const [markdown, setMarkdown] = useState("");
  const [panel, setPanel] = useState<"edit" | "preview">("edit");
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const [samples, setSamples] = useState<Record<string, string>>({ name: "林晓（样例）", email: "sample@example.com", customer: "示例客户" });
  const [variableName, setVariableName] = useState("");
  const [variableSample, setVariableSample] = useState("");
  const [variableError, setVariableError] = useState("");
  const [variableNotice, setVariableNotice] = useState("");
  const [insertTarget, setInsertTarget] = useState<InsertTarget>("body");
  const [plainOpen, setPlainOpen] = useState(false);
  const [fixedValues, setFixedValues] = useState<Record<string, string>>({});
  const [fixedNotice, setFixedNotice] = useState("");
  const [previewInput, setPreviewInput] = useState(() => ({ subject: initial.subject, htmlContent: initial.htmlContent, textContent: initial.textContent, samples: { name: "林晓（样例）", email: "sample@example.com", customer: "示例客户" } as Record<string, string> }));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const saveLock = useRef(false);
  const subjectRef = useRef<HTMLInputElement>(null);
  const subjectsRef = useRef<HTMLTextAreaElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial) || extraSubjects !== (initial.subjectVariants || []).slice(1).join("\n") || Object.values(fixedValues).some((value) => value !== "") || Boolean(variableName.trim());
  const subjects = useMemo(() => [draft.subject, ...candidateLines(extraSubjects)], [draft.subject, extraSubjects]);
  const localVariables = draft.candidateVariables || [];
  const normalizedLocal = useMemo(() => {
    try { return normalizeCandidateDraft(draft.candidateVariables || []); } catch { return []; }
  }, [draft.candidateVariables]);
  const candidateDefinitions = useMemo(() => mergeCandidateVariables(globalVariables, normalizedLocal), [globalVariables, normalizedLocal]);
  const poolKeys = candidateDefinitions.map((variable) => variable.key);
  const variables = extractTemplateVariables(...subjects, draft.htmlContent, draft.textContent);
  const sampleKeys = [...new Set([...Object.keys(BUILTIN_VARIABLES), ...variables, ...poolKeys])];
  const contactSampleKeys = sampleKeys.filter((key) => !poolKeys.includes(key));
  const selectedSubject = subjectOverride !== null && subjectOverride < subjects.length ? subjectOverride : (previewNumber - 1) % subjects.length;
  const candidateSamples = useMemo(() => selectCandidateValues(candidateDefinitions, previewNumber - 1, (_key, length) => (randomSample - 1) % length), [candidateDefinitions, previewNumber, randomSample]);
  const warnings = [...templateContentWarnings(draft), ...variables.filter((key) => !poolKeys.includes(key) && !ownValue(samples, key).trim()).map((key) => `变量 ${key} 尚未填写预览样例。`)];
  const declaredPoolKeys = [...globalVariables, ...localVariables].map((variable) => variable.key);
  const fixedKeys = variables.filter((key) => !Object.hasOwn(BUILTIN_VARIABLES, key) && !declaredPoolKeys.includes(key));
  const previewSubject = useMemo(() => renderTemplateContent(previewInput.subject, previewInput.samples, false), [previewInput]);
  const previewBody = useMemo(() => {
    const html = previewInput.htmlContent.trim() ? renderTemplateContent(previewInput.htmlContent, previewInput.samples, true) : `<pre style="white-space:pre-wrap;overflow-wrap:anywhere;padding:24px;font:16px/1.75 sans-serif;">${escapeTemplateHtml(renderTemplateContent(previewInput.textContent, previewInput.samples))}</pre>`;
    return createTemplatePreview(html);
  }, [previewInput]);

  useEffect(() => {
    const timer = setTimeout(() => setPreviewInput({ subject: subjects[selectedSubject] || "", htmlContent: draft.htmlContent, textContent: draft.textContent, samples: { ...samples, ...candidateSamples } }), 200);
    return () => clearTimeout(timer);
  }, [subjects, selectedSubject, draft.htmlContent, draft.textContent, samples, candidateSamples]);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/template-variables", { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) })
      .then(async (response) => { if (!response.ok) throw new Error("load"); return readGlobalVariableSet(await response.json()); })
      .then((result) => { if (!controller.signal.aborted) { setGlobalVariables(result.variables); setGlobalStatus("ready"); } })
      .catch(() => { if (!controller.signal.aborted) setGlobalStatus("error"); });
    return () => controller.abort();
  }, [globalRetry]);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => { if (dirty || saveLock.current) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirty]);

  function requestClose() { if (saveLock.current) return; if (dirty) setConfirm({ kind: "close" }); else onClose(); }
  function updateMarkdown(value: string) {
    setMarkdown(value);
    setDraft((current) => ({ ...current, htmlContent: value.trim() ? composeTemplateEmail(value).htmlContent : "" }));
  }
  function insert(before: string, after = "", target: InsertTarget = "body") {
    const input = target === "subject" ? subjectRef.current : target === "subjects" ? subjectsRef.current : target === "text" ? textRef.current : bodyRef.current;
    const value = target === "subject" ? draft.subject : target === "subjects" ? extraSubjects : target === "text" ? draft.textContent : mode === "simple" ? markdown : draft.htmlContent;
    const start = Math.min(input?.selectionStart ?? value.length, value.length);
    const end = Math.min(input?.selectionEnd ?? value.length, value.length);
    const updated = value.slice(0, start) + before + value.slice(start, end) + after + value.slice(end);
    if (target === "subjects") setExtraSubjects(updated);
    else if (target === "body" && mode === "simple") updateMarkdown(updated);
    else setDraft((current) => ({ ...current, [target === "subject" ? "subject" : target === "text" ? "textContent" : "htmlContent"]: updated }));
    if (target === "text") setPlainOpen(true);
    setPanel("edit");
    setInsertTarget(target);
    requestAnimationFrame(() => { input?.focus(); input?.setSelectionRange(start + before.length, end + before.length); });
  }
  function insertVariable(key: string) {
    if (!variables.includes(key) && variables.length >= 100) { setVariableError("每个模板最多使用 100 个不同变量。"); return; }
    insert(`{{${key}}}`, "", insertTarget);
    setVariableError("");
    setVariableNotice(`已将 {{${key}}} 插入${insertTarget === "subject" ? "首个邮件主题" : insertTarget === "subjects" ? "额外轮换主题" : insertTarget === "text" ? "纯文本正文" : "邮件正文"}。`);
  }
  function addVariable() {
    const key = variableName.trim();
    if (!isValidTemplateVariableName(key)) { setVariableError("变量名需以中文、字母或下划线开头，其后可用文字、数字、下划线、点或横线，最多 80 个字符；无需输入花括号。"); return; }
    if (sampleKeys.includes(key)) { setVariableError(`变量 ${key} 已存在，请点击下方变量按钮插入。`); return; }
    if (variables.length >= 100) { setVariableError("每个模板最多使用 100 个不同变量。"); return; }
    setSamples((current) => ({ ...current, [key]: variableSample }));
    insertVariable(key);
    setVariableName(""); setVariableSample("");
  }
  function applyPreset(index: number) {
    const preset = DEFAULT_TEMPLATES[index];
    if (!preset) return;
    setDraft({ name: preset.name, subject: preset.subject, category: preset.category || "", htmlContent: preset.htmlContent, textContent: preset.textContent || "" });
    setExtraSubjects(""); setSubjectOverride(null); setPreviewNumber(1);
    setMarkdown(""); setMode("html"); setError(""); setFixedValues({}); setFixedNotice(""); setVariableName(""); setVariableSample(""); setVariableError(""); setVariableNotice("");
  }
  function changeMode(next: Mode) {
    if (next === mode) return;
    if (next === "simple" && draft.htmlContent) setConfirm({ kind: "convert" });
    else {
      if (next === "simple") setMarkdown("");
      setMode(next);
    }
  }
  function runConfirm() {
    if (!confirm) return;
    const action = confirm; setConfirm(null);
    if (action.kind === "close") onClose();
    if (action.kind === "preset" && action.preset !== undefined) applyPreset(action.preset);
    if (action.kind === "convert") { const plain = htmlToPlainText(draft.htmlContent); updateMarkdown(plain); setMode("simple"); }
    if (action.kind === "plain") generatePlain();
  }
  function generatePlain() { setDraft((current) => ({ ...current, textContent: mode === "simple" ? composeTemplateEmail(markdown).textContent : htmlToPlainText(current.htmlContent) })); }
  function writeFixedContent() {
    if (globalStatus !== "ready") { setFixedNotice("请先成功加载全局候选配置，再写入固定内容，避免替换同名候选变量。"); return; }
    const values = Object.fromEntries(fixedKeys.filter((key) => ownValue(fixedValues, key).trim()).map((key) => [key, fixedValues[key]]));
    for (const [key, value] of Object.entries(values)) {
      if (!/url|link/i.test(key)) continue;
      try {
        const url = new URL(value);
        if (!/^https?:$/.test(url.protocol) || !url.hostname || url.username || url.password || /[\s\x00-\x1f]/.test(value)) throw new Error("url");
      } catch { setFixedNotice(`固定字段 ${key} 需要有效的 http(s) 完整网址，本次未写入任何内容。`); return; }
    }
    if (!Object.keys(values).length) { setFixedNotice("请先填写要写入模板的固定内容；未填写的个性化字段会保持变量。"); return; }
    setDraft((current) => ({ ...current, subject: renderTemplateContent(current.subject, values, false), subjectVariants: current.subjectVariants?.map((subject) => renderTemplateContent(subject, values, false)), htmlContent: renderTemplateContent(current.htmlContent, values, true), textContent: renderTemplateContent(current.textContent, values, false) }));
    setExtraSubjects((current) => renderTemplateContent(current, values, false));
    if (mode === "simple") { setMarkdown(""); setMode("html"); }
    setFixedValues({}); setFixedNotice(`固定内容已写入草稿${mode === "simple" ? "，已切换为 HTML 源码以保留填写的字面内容" : ""}，仍需点击保存。其他个性化字段保持变量；预览样例不会发送。`);
  }
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saveLock.current) return;
    if (variableName.trim()) { setPanel("edit"); setError("新增变量尚未插入，请点击“添加并插入”或清空变量名后保存。"); return; }
    if (fixedKeys.some((key) => ownValue(fixedValues, key).trim())) { setPanel("edit"); setError("固定内容尚未写入草稿，请先写入或清空后保存"); return; }
    if (!draft.name.trim() || !draft.subject.trim() || (!draft.htmlContent.trim() && !draft.textContent.trim())) {
      setPanel("edit"); setError("请填写模板名称、邮件主题，并至少填写 HTML 或纯文本正文。");
      requestAnimationFrame(() => document.getElementById(!draft.name.trim() ? "template-name" : !draft.subject.trim() ? "template-subject" : "template-body")?.focus());
      return;
    }
    let candidateVariables: CandidateVariable[];
    let subjectVariants: string[];
    try { candidateVariables = normalizeCandidateDraft(localVariables); subjectVariants = parseSubjectVariants(subjects); }
    catch (reason) { setPanel("edit"); setError(reason instanceof Error ? reason.message : "请检查候选变量和轮换主题。"); return; }
    saveLock.current = true; setSaving(true); setError("");
    try {
      const response = await fetch(templateId ? `/api/templates/${encodeURIComponent(templateId)}` : "/api/templates", {
        method: templateId ? "PUT" : "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: draft.name, subject: subjectVariants[0], subjectVariants, candidateVariables, category: draft.category || null, htmlContent: draft.htmlContent, textContent: draft.textContent || null }),
        signal: AbortSignal.timeout(30000),
      });
      if (!response.ok) {
        let reason = "";
        if (response.status === 400) {
          const details: unknown = await response.json().catch(() => null);
          const value = details && typeof details === "object" ? (details as { error?: unknown }).error : undefined;
          if (typeof value === "string" && value.length > 0 && value.length <= 240 && !/[<>\x00-\x1f]/.test(value) && !/stack|traceback|\bat\s+\S+\s*\(|(?:\/|\\)src(?:\/|\\)|(?:password|authpass|secret|token)\s*[:=]/i.test(value)) reason = value;
        }
        setError(response.status === 401 ? "登录已失效。当前草稿仍保留，请恢复登录后重试。" : reason ? `保存失败：${reason}。草稿已保留。` : "保存失败，草稿已保留。请检查内容或网络后重试。"); return;
      }
      const result: unknown = await response.json();
      if (!result || typeof result !== "object" || typeof (result as { id?: unknown }).id !== "string") { setError("服务端返回结果不完整。请先核对模板列表，避免重复创建；当前草稿已保留。"); return; }
      onSaved(); onClose();
    } catch { setError("保存结果未确认，草稿已保留。请核对网络与模板列表后重试。"); }
    finally { saveLock.current = false; setSaving(false); }
  }
  const confirmationText = confirm?.kind === "close" ? "尚有未保存的修改。放弃后将无法恢复本次草稿。" : confirm?.kind === "convert" ? "转换会用正文文字重新生成简洁版 HTML，原有布局和样式将被替换。纯文本字段保持不变。" : confirm?.kind === "plain" ? "将使用当前正文生成纯文本，并替换你已填写的纯文本版本。" : "套用预设会替换当前草稿的名称、主题、分类和正文；尚未保存的修改会丢失。";

  return <>
    <Dialog open onOpenChange={(next) => { if (!next) requestClose(); }}>
      <DialogContent showCloseButton={false} className="flex h-[94dvh] min-h-0 min-w-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(1440px,96vw)]">
        <DialogHeader className="shrink-0 border-b px-4 py-4 pr-14 sm:px-6 sm:pr-16">
          <div className="flex flex-wrap items-center gap-3"><DialogTitle className="text-lg">{templateId ? "编辑邮件模板" : "新建邮件模板"}</DialogTitle><span className="rounded bg-muted px-2 py-1 text-xs text-muted-foreground">{variables.length} 个变量</span></div>
          <DialogDescription>编写内容，填写样例，查看邮件效果。保存后可在发送任务中使用。</DialogDescription>
        </DialogHeader>
        <Button variant="ghost" size="icon" className="absolute top-3 right-3" aria-label="关闭模板编辑器" disabled={saving} onClick={requestClose}><X aria-hidden="true" /></Button>
        <form onSubmit={save} noValidate className="flex min-h-0 min-w-0 flex-1 flex-col" aria-busy={saving}>
          <div className="flex shrink-0 gap-2 border-b px-4 py-2 lg:hidden"><Button type="button" variant={panel === "edit" ? "secondary" : "ghost"} aria-pressed={panel === "edit"} onClick={() => setPanel("edit")}>编辑内容</Button><Button type="button" variant={panel === "preview" ? "secondary" : "ghost"} aria-pressed={panel === "preview"} onClick={() => setPanel("preview")}>查看预览</Button></div>
          <div className="grid min-h-0 min-w-0 flex-1 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
            <fieldset disabled={saving} className={`${panel === "edit" ? "block" : "hidden"} min-h-0 min-w-0 space-y-6 overflow-y-auto overscroll-contain px-4 py-5 sm:px-6 lg:block lg:border-r`}>
              <section className="space-y-4" aria-label="模板基本信息">
                <h3 className="font-medium">模板信息</h3>
                <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]"><div className="space-y-2"><Label htmlFor="template-name">模板名称 *</Label><Input id="template-name" maxLength={200} required value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="方便你查找和复用" /></div><div className="space-y-2"><Label htmlFor="template-category">分类</Label><Input id="template-category" maxLength={60} list="template-categories" value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value })} placeholder="可自定义" /><datalist id="template-categories">{["营销", "通知", "邀请", "确认", "问候"].map((category) => <option key={category} value={category} />)}</datalist></div></div>
                <div className="space-y-2"><Label htmlFor="template-subject">首个邮件主题 *</Label><Input ref={subjectRef} id="template-subject" maxLength={500} required value={draft.subject} onFocus={() => setInsertTarget("subject")} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} placeholder="例如：{{name}}，这里是本次沟通的主题" /></div>
                <div className="space-y-2"><Label htmlFor="template-subjects">额外轮换主题（可选，一行一个完整主题）</Label><Textarea ref={subjectsRef} id="template-subjects" className="min-h-24" value={extraSubjects} onFocus={() => setInsertTarget("subjects")} onChange={(event) => setExtraSubjects(event.target.value)} placeholder="{{name}}，第二个完整主题\n{{name}}，第三个完整主题" /><p className="text-xs leading-relaxed text-muted-foreground">共 {subjects.length} 个主题，按 1、2、3、1… 顺序循环。每个新发送任务从第一个开始；暂停后恢复沿用已确定的内容。最多 50 个主题，每个 500 字，空白行忽略。</p></div>
                <details className="text-sm"><summary className="cursor-pointer py-2 text-muted-foreground">从版式预设开始</summary><div className="pt-2"><Label htmlFor="template-preset" className="sr-only">从版式预设填入草稿</Label><select id="template-preset" className="h-11 w-full min-w-0 rounded-sm border border-input bg-card px-3 text-sm" value="" onChange={(e) => { if (e.target.value === "") return; const index = Number(e.target.value); if (dirty) setConfirm({ kind: "preset", preset: index }); else applyPreset(index); }}><option value="">选择预设，不会直接保存</option>{DEFAULT_TEMPLATES.map((preset, index) => <option key={preset.name} value={index}>{preset.category} · {preset.name}</option>)}</select></div></details>
              </section>
              <section className="space-y-3 border-t pt-5" aria-label="邮件正文编辑">
                <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="font-medium">邮件内容</h3><div className="flex rounded-md bg-muted p-1"><Button type="button" size="sm" variant={mode === "simple" ? "secondary" : "ghost"} aria-pressed={mode === "simple"} onClick={() => changeMode("simple")}>简洁正文</Button><Button type="button" size="sm" variant={mode === "html" ? "secondary" : "ghost"} aria-pressed={mode === "html"} onClick={() => changeMode("html")}><Code aria-hidden="true" />HTML 源码</Button></div></div>
                <p className="text-xs leading-relaxed text-muted-foreground">{mode === "html" ? "保留原始 HTML。切换为简洁正文时，会先确认是否替换版式。" : "支持段落、标题、列表、加粗与链接，自动生成适合邮件的版式。"}</p>
                {mode === "simple" && <div className="flex flex-wrap gap-2" aria-label="正文格式工具"><Button type="button" variant="outline" size="sm" onClick={() => insert("## ")}><Heading2 aria-hidden="true" />标题</Button><Button type="button" variant="outline" size="sm" onClick={() => insert("- ")}><List aria-hidden="true" />列表</Button><Button type="button" variant="outline" size="sm" onClick={() => insert("**", "**")}><Bold aria-hidden="true" />加粗</Button><Button type="button" variant="outline" size="sm" onClick={() => insert("[", "](https://example.com)")}><Link2 aria-hidden="true" />链接</Button></div>}
                <div className="space-y-2"><Label htmlFor="template-body">{mode === "simple" ? "邮件正文" : "HTML 正文"}</Label><Textarea ref={bodyRef} id="template-body" className={`min-h-64 resize-y text-sm leading-relaxed ${mode === "html" ? "font-mono" : ""}`} value={mode === "simple" ? markdown : draft.htmlContent} onFocus={() => setInsertTarget("body")} onChange={(e) => mode === "simple" ? updateMarkdown(e.target.value) : setDraft({ ...draft, htmlContent: e.target.value })} spellCheck={mode === "simple"} placeholder={mode === "simple" ? "{{name}}，您好。\n\n在这里写下这封邮件的内容。" : "粘贴或编写邮件 HTML"} /></div>
                <details open={plainOpen} onToggle={(event) => setPlainOpen(event.currentTarget.open)} className="rounded-md border px-3 py-1"><summary className="cursor-pointer py-3 font-medium">纯文本版本（独立保留）</summary><div className="space-y-3 pb-3"><p className="text-xs text-muted-foreground">用于不支持 HTML 的邮件客户端，修改 HTML 不会覆盖这里的内容。</p><Label htmlFor="template-text">纯文本正文</Label><Textarea ref={textRef} id="template-text" className="min-h-36" value={draft.textContent} onFocus={() => setInsertTarget("text")} onChange={(e) => setDraft({ ...draft, textContent: e.target.value })} /><Button type="button" variant="outline" size="sm" onClick={() => draft.textContent ? setConfirm({ kind: "plain" }) : generatePlain()}>从当前正文生成纯文本</Button></div></details>
              </section>
              <section className="space-y-4 border-t pt-5" aria-label="候选变量配置">
                <h3 className="font-medium">候选变量 · 当前模板</h3>
                <p className="text-xs leading-relaxed text-muted-foreground">局部候选仅随这份模板保存；局部同名覆盖全局，候选值覆盖同名联系人扩展字段。同一封的主题、HTML 和纯文本共用同一个候选值。没有配置候选的字段继续使用联系人单值。</p>
                <TemplateCandidateEditor variables={localVariables} disabled={saving} globalKeys={globalVariables.map((variable) => variable.key)} onChange={(candidateVariables) => setDraft((current) => ({ ...current, candidateVariables }))} onInsert={insertVariable} />
                <details className="rounded-md border px-3 py-1"><summary className="cursor-pointer py-3 font-medium">全局候选 · 只读查看{globalStatus === "ready" ? `（${globalVariables.length} 个）` : ""}</summary><p className="mb-3 text-xs text-muted-foreground">全局属于当前登录账号。在模板页的“全局候选变量”中修改；此处不会随模板保存或覆盖全局配置。</p>{globalStatus === "loading" ? <p role="status" className="pb-3 text-xs text-muted-foreground">正在加载全局配置…</p> : globalStatus === "error" ? <div className="space-y-2 pb-3"><p role="alert" className="text-xs text-destructive">全局候选加载失败，当前预览尚未包含全局候选；固定内容写入已暂停。</p><Button type="button" variant="outline" size="sm" onClick={() => { setGlobalStatus("loading"); setGlobalRetry((value) => value + 1); }}>重新加载全局配置</Button></div> : <div className="pb-3"><TemplateCandidateEditor variables={globalVariables} readOnly onInsert={insertVariable} /></div>}</details>
              </section>
              <section className="space-y-4 border-t pt-5" aria-label="自定义模板变量">
                <div className="flex items-center gap-2"><Braces className="size-4 text-primary" aria-hidden="true" /><h3 className="font-medium">个性化变量</h3></div>
                <p className="text-xs leading-relaxed text-muted-foreground">每位收件人可有不同内容，例如职位、产品或专属链接。实际值在联系人“自定义变量”中填写，变量名须完全一致。</p>
                <div className="space-y-2"><Label htmlFor="template-insert-target">变量插入位置</Label><select id="template-insert-target" className="h-10 w-full rounded-sm border border-input bg-card px-3 text-sm" value={insertTarget} onChange={(e) => setInsertTarget(e.target.value as InsertTarget)}><option value="subject">首个邮件主题</option><option value="subjects">额外轮换主题</option><option value="body">邮件正文</option><option value="text">纯文本正文</option></select><p className="text-xs text-muted-foreground">插入到所选字段的光标位置；HTML 变量请放在正文文字或普通属性值中。</p></div>
                <div className="rounded-md border bg-muted/35 p-3">
                  <div className="grid gap-3 sm:grid-cols-2"><div className="min-w-0 space-y-2"><Label htmlFor="template-variable-name">新增变量名</Label><Input id="template-variable-name" value={variableName} placeholder="例如：职位 或 productName" aria-describedby="template-variable-help" aria-invalid={Boolean(variableError)} onChange={(e) => { setVariableName(e.target.value); setVariableError(""); setVariableNotice(""); }} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); addVariable(); } }} /></div><div className="min-w-0 space-y-2"><Label htmlFor="template-variable-sample">预览样例（可选）</Label><Input id="template-variable-sample" value={variableSample} placeholder="例如：采购负责人" onChange={(e) => setVariableSample(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); addVariable(); } }} /></div></div>
                  <p id="template-variable-help" className="mt-3 text-xs leading-relaxed text-muted-foreground">无需填写花括号。支持中文、字母、数字、下划线、点与横线，以文字或下划线开头，最多 80 字。</p>
                  <Button type="button" variant="outline" size="sm" className="mt-3" onClick={addVariable}><Plus aria-hidden="true" />添加并插入</Button>
                  {variableError && <p role="alert" className="mt-3 text-xs leading-relaxed text-destructive">{variableError}</p>}
                  {variableNotice && <p role="status" className="mt-3 break-words text-xs text-primary">{variableNotice}</p>}
                </div>
                <div className="space-y-2"><p className="text-xs text-muted-foreground">点击变量即可再次插入。内置变量来自联系人基本信息。</p><div className="flex flex-wrap gap-2">{sampleKeys.map((key) => <Button type="button" variant="outline" size="sm" className="h-auto max-w-full min-w-0 py-2" key={key} title={Object.hasOwn(BUILTIN_VARIABLES, key) ? BUILTIN_VARIABLES[key as keyof typeof BUILTIN_VARIABLES] : `自定义变量：${key}`} onClick={() => insertVariable(key)}><span className="break-all whitespace-normal text-left font-mono">{`{{${key}}}`}</span></Button>)}</div></div>
                <details className="rounded-md border px-3 py-1"><summary className="cursor-pointer py-3 font-medium">填写模板固定内容（可选）</summary><p className="mt-1 text-xs leading-relaxed text-muted-foreground">所有收件人共用的内容可写入草稿；个性化字段保留为变量。预览样例不会写入邮件。</p>{fixedKeys.length ? <div className="my-4 space-y-3"><div className="grid gap-3 sm:grid-cols-2">{fixedKeys.map((key, index) => <div key={key} className="min-w-0 space-y-2"><Label htmlFor={`fixed-${index}`} className="break-all">{key}</Label><Input id={`fixed-${index}`} type="text" inputMode={/url|link/i.test(key) ? "url" : "text"} value={ownValue(fixedValues, key)} placeholder={/url|link/i.test(key) ? "https://你的实际链接" : "填写所有收件人共用的真实内容"} onChange={(e) => { setFixedValues({ ...fixedValues, [key]: e.target.value }); setFixedNotice(""); }} /></div>)}</div><Button type="button" variant="outline" size="sm" onClick={writeFixedContent}>将固定内容写入草稿</Button></div> : <p className="my-3 text-xs text-muted-foreground">当前没有可写入的额外字段。内置字段使用联系人信息，候选池字段保留变量，不会被固定内容替换。</p>}{fixedNotice && <p role="status" className="my-3 text-xs text-muted-foreground">{fixedNotice}</p>}</details>
              </section>
              {warnings.length > 0 && <details className="rounded-md bg-muted px-3 py-1 text-xs text-muted-foreground"><summary className="cursor-pointer py-3 font-medium text-foreground">保存前的内容提醒 · {[...new Set(warnings)].length} 项</summary><ul className="list-inside list-disc space-y-2 pb-3 leading-relaxed">{[...new Set(warnings)].map((warning) => <li className="break-words" key={warning}>{warning}</li>)}</ul></details>}
            </fieldset>
            <section className={`${panel === "preview" ? "block" : "hidden"} min-h-0 min-w-0 space-y-4 overflow-y-auto overscroll-contain bg-muted/20 px-4 py-5 sm:px-6 lg:block`} aria-label="邮件样例预览">
              <div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="font-medium">实时预览</h3><p className="mt-1 text-xs text-muted-foreground">仅使用虚构样例，不会发送邮件</p></div><div className="flex gap-1 rounded-md bg-muted p-1"><Button type="button" variant={device === "desktop" ? "secondary" : "ghost"} size="sm" aria-pressed={device === "desktop"} onClick={() => setDevice("desktop")}><Monitor aria-hidden="true" />桌面</Button><Button type="button" variant={device === "mobile" ? "secondary" : "ghost"} size="sm" aria-pressed={device === "mobile"} onClick={() => setDevice("mobile")}><Smartphone aria-hidden="true" />手机</Button></div></div>
              <div className="space-y-3 rounded-md border bg-card p-3"><div className="grid gap-3 sm:grid-cols-2"><div className="space-y-2"><Label htmlFor="preview-number">预览第几封</Label><Input id="preview-number" type="number" min={1} max={1000000} value={previewNumber} onChange={(event) => { setPreviewNumber(Math.max(1, Math.min(1000000, Math.trunc(Number(event.target.value) || 1)))); setSubjectOverride(null); }} /></div><div className="space-y-2"><Label htmlFor="preview-subject-index">预览主题</Label><select id="preview-subject-index" className="h-9 w-full min-w-0 rounded-sm border border-input bg-card px-2 text-sm" value={subjectOverride === null ? "auto" : String(subjectOverride)} onChange={(event) => setSubjectOverride(event.target.value === "auto" ? null : Number(event.target.value))}><option value="auto">跟随邮件序号（第 {selectedSubject + 1} 个）</option>{subjects.map((subject, index) => <option key={index} value={index}>第 {index + 1} 个：{subject.slice(0, 36) || "尚未填写"}</option>)}</select></div></div><p className="text-xs leading-relaxed text-muted-foreground">顺序池按第 {previewNumber} 封循环取值。单独切换主题仅影响此预览，不改变主题轮换顺序。</p></div>
              {globalStatus !== "ready" && <p role="status" className="text-xs text-destructive">{globalStatus === "loading" ? "全局候选正在加载，预览暂不完整。" : "全局候选未加载成功，预览暂不完整。请在编辑区重新加载。"}</p>}
              <div className="rounded-md border bg-card p-3"><p className="text-xs text-muted-foreground">样例主题 · 第 {selectedSubject + 1}/{subjects.length} 个</p><p className="mt-2 break-words text-sm font-medium [overflow-wrap:anywhere]">{previewSubject || "尚未填写主题"}</p></div>
              <div className="min-w-0 overflow-hidden rounded-md border bg-muted p-2"><iframe title="邮件安全预览，仅样例数据" sandbox="" referrerPolicy="no-referrer" srcDoc={previewBody} className={`mx-auto block h-[clamp(260px,44dvh,520px)] max-w-full border-0 bg-card ${device === "mobile" ? "w-[375px]" : "w-full"}`} /></div>
              {!draft.htmlContent.trim() && <p className="text-xs text-muted-foreground">{draft.textContent.trim() ? "当前预览为纯文本版本；尚无 HTML 正文。" : "填写正文后即可查看效果。"}</p>}
              <details open className="rounded-md border bg-card px-3 py-1"><summary className="cursor-pointer py-3 font-medium">变量样例 · 仅用于此预览</summary><p className="mb-3 text-xs leading-relaxed text-muted-foreground">这里的样例不会保存或用于发送。未配置候选池的真实个性化内容请在联系人中填写。</p>{candidateDefinitions.length > 0 && <div className="mb-4 space-y-3 rounded-md bg-muted/40 p-3"><div className="space-y-2"><Label htmlFor="preview-random-sample">随机池样例索引</Label><Input id="preview-random-sample" type="number" min={1} max={200} value={randomSample} onChange={(event) => setRandomSample(Math.max(1, Math.min(200, Math.trunc(Number(event.target.value) || 1))))} /><p className="text-xs leading-relaxed text-muted-foreground">随机池仅按此样例索引循环展示候选，不代表实际发送抽取结果；不会写入配置。候选文字不会再次展开其中的变量。</p></div><dl className="space-y-2 text-xs">{candidateDefinitions.map((variable) => <div key={variable.key} className="min-w-0"><dt className="break-all font-medium">{variable.key} · {variable.mode === "random" ? "随机样例" : "顺序循环"} · {normalizedLocal.some((local) => local.key === variable.key) ? "模板局部" : "全局"}</dt><dd className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{candidateSamples[variable.key]}</dd></div>)}</dl></div>}<div className="grid gap-3 pb-3 sm:grid-cols-2">{contactSampleKeys.map((key, index) => <div className="min-w-0 space-y-2" key={key}><Label htmlFor={`sample-${index}`} className="break-all">{key}</Label><Input id={`sample-${index}`} value={ownValue(samples, key)} placeholder="填写虚构样例" disabled={saving} onChange={(e) => setSamples({ ...samples, [key]: e.target.value })} /></div>)}</div></details>
            </section>
          </div>
          <div className="shrink-0 border-t bg-popover px-4 py-3 sm:px-6" data-template-footer>
            {error && <p role="alert" className="mb-3 max-h-20 overflow-y-auto rounded-md bg-destructive/10 p-2 text-sm text-destructive">{error}</p>}
            <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-xs text-muted-foreground">{dirty ? "有未保存的修改" : "尚未修改"}<span className="hidden sm:inline"> · 样例仅用于预览</span></p><div className="flex gap-2"><Button type="button" variant="outline" disabled={saving} onClick={requestClose}>取消</Button><Button type="submit" disabled={saving}>{saving ? <><LoaderCircle className="animate-spin" aria-hidden="true" />正在保存…</> : templateId ? "保存修改" : "创建模板"}</Button></div></div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
    <AlertDialog open={confirm !== null} onOpenChange={(next) => { if (!next) setConfirm(null); }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{confirm?.kind === "close" ? "放弃未保存的修改？" : "确认替换当前内容？"}</AlertDialogTitle><AlertDialogDescription>{confirmationText}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>继续编辑</AlertDialogCancel><AlertDialogAction onClick={runConfirm}>{confirm?.kind === "close" ? "放弃并关闭" : "确认替换"}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </>;
}
