"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Copy, FileText, LoaderCircle, Pencil, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { TemplateEditor } from "@/components/template-editor";
import { TemplateGlobalVariables } from "@/components/template-global-variables";
import { readCandidateVariables, readSubjectVariants } from "@/lib/template-candidates";
import { DEFAULT_TEMPLATES } from "@/lib/default-templates";
import { extractTemplateVariables, type TemplateDraft } from "@/lib/template-content";

interface Template extends Omit<TemplateDraft, "category" | "textContent" | "subjectVariants" | "candidateVariables"> { id: string; category: string | null; textContent: string | null; subjectVariants?: string | null; candidateVariables?: string | null; createdAt: string }
interface EditorSession { key: number; draft: TemplateDraft; id?: string; mode: "simple" | "html" }
const blankDraft: TemplateDraft = { name: "", subject: "", category: "", htmlContent: "", textContent: "" };

export default function TemplatesPage() {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [editor, setEditor] = useState<EditorSession | null>(null);
  const [globalsOpen, setGlobalsOpen] = useState(false);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [seedConfirm, setSeedConfirm] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const sequence = useRef(0);
  const seedLock = useRef(false);
  const deleteLock = useRef(false);
  const request = useRef<AbortController | null>(null);
  const loadTemplates = useCallback((signal: AbortSignal) => {
    return fetch("/api/templates", { cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) })
      .then(async (response) => {
        if (!response.ok) throw new Error(response.status === 401 ? "登录已失效，请重新登录后查看。" : "模板列表加载失败，请重试。");
        const data: unknown = await response.json();
        if (!Array.isArray(data) || data.some((item) => !item || typeof item.id !== "string" || typeof item.name !== "string" || typeof item.subject !== "string" || typeof item.htmlContent !== "string" || (item.textContent != null && typeof item.textContent !== "string") || (item.category != null && typeof item.category !== "string"))) throw new Error("模板列表格式异常，请稍后重试。");
        if (!signal.aborted) { setTemplates(data); setLoadError(""); }
      })
      .catch((error: unknown) => { if (!signal.aborted) setLoadError(error instanceof Error && error.name === "Error" ? error.message : "连接未完成，请检查网络后重试。"); })
      .finally(() => { if (!signal.aborted) setLoading(false); });
  }, []);
  useEffect(() => {
    const controller = new AbortController(); request.current = controller;
    void loadTemplates(controller.signal);
    return () => request.current?.abort();
  }, [loadTemplates]);
  function reload() {
    request.current?.abort();
    const controller = new AbortController(); request.current = controller;
    setLoading(true); setLoadError(""); void loadTemplates(controller.signal);
  }
  function openNew(presetIndex?: number) {
    const preset = presetIndex === undefined ? undefined : DEFAULT_TEMPLATES[presetIndex];
    setEditor({ key: ++sequence.current, mode: preset ? "html" : "simple", draft: preset ? { name: preset.name, subject: preset.subject, category: preset.category || "", htmlContent: preset.htmlContent, textContent: preset.textContent || "" } : { ...blankDraft } });
  }
  function openStored(template: Template, clone = false) {
    try {
      setEditor({ key: ++sequence.current, id: clone ? undefined : template.id, mode: "html", draft: { name: clone ? `${template.name}（副本）` : template.name, subject: template.subject, category: template.category || "", htmlContent: template.htmlContent, textContent: template.textContent || "", subjectVariants: readSubjectVariants(template.subjectVariants, template.subject), candidateVariables: readCandidateVariables(template.candidateVariables) } });
    } catch { toast.error("该模板的候选或主题配置无法读取，请核对后再编辑；原内容保持不变。"); }
  }
  async function removeTemplate() {
    if (!deleteId || deleteLock.current) return;
    deleteLock.current = true; setDeleting(true);
    try {
      const response = await fetch(`/api/templates/${encodeURIComponent(deleteId)}`, { method: "DELETE", signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error("delete");
      toast.success("模板已删除"); setDeleteId(null); reload();
    } catch { toast.error("删除结果未确认，请刷新核对；当前列表已保留。"); }
    finally { deleteLock.current = false; setDeleting(false); }
  }
  async function seedTemplates() {
    if (seedLock.current) return;
    seedLock.current = true; setSeeding(true);
    try {
      const response = await fetch("/api/templates/seed", { method: "POST", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("seed");
      toast.success("默认模板已添加，请在列表核对"); setSeedConfirm(false); reload();
    } catch { toast.error("添加结果未确认，请刷新核对后重试。"); }
    finally { seedLock.current = false; setSeeding(false); }
  }
  const categories = [...new Set(templates.map((template) => template.category).filter((value): value is string => Boolean(value)))];
  const filtered = templates.filter((template) => (!category || template.category === category) && (!search.trim() || [template.name, template.subject, template.subjectVariants, template.category].some((value) => value?.toLowerCase().includes(search.trim().toLowerCase()))));

  return <div className="space-y-8">
    <header className="flex flex-wrap items-center justify-between gap-4"><div><h1 className="text-2xl font-semibold tracking-tight">邮件模板</h1><p className="mt-2 text-sm text-muted-foreground">先把内容写清楚，再用样例查看收件人会看到什么。</p></div><div className="flex flex-wrap gap-2"><Button variant="outline" onClick={() => setGlobalsOpen(true)}>全局候选变量</Button><Button onClick={() => openNew()}><Plus aria-hidden="true" />新建模板</Button></div></header>
    <section className="space-y-3" aria-labelledby="preset-heading"><div className="flex flex-wrap items-center justify-between gap-3"><div><h2 id="preset-heading" className="text-base font-medium">从一份版式开始</h2><p className="mt-1 text-xs text-muted-foreground">选择后进入草稿，保存前不会添加到模板库。</p></div><Button variant="ghost" size="sm" onClick={() => setSeedConfirm(true)} disabled={seeding}>{seeding && <LoaderCircle className="animate-spin" aria-hidden="true" />}添加全部默认模板</Button></div><div className="flex gap-3 overflow-x-auto pb-2"><button className="min-w-48 shrink-0 rounded-md border bg-card p-4 text-left transition-colors hover:bg-muted active:bg-secondary" onClick={() => openNew()}><span className="block text-sm font-medium">简洁正文</span><span className="mt-2 block text-xs text-muted-foreground">从空白段落开始，轻量组织沟通</span></button>{DEFAULT_TEMPLATES.map((preset, index) => <button className="min-w-48 max-w-64 shrink-0 rounded-md border bg-card p-4 text-left transition-colors hover:bg-muted active:bg-secondary" key={preset.name} onClick={() => openNew(index)}><span className="block text-xs text-muted-foreground">{preset.category}</span><span className="mt-2 block text-sm font-medium">{preset.name}</span><span className="mt-2 block text-xs text-muted-foreground">{("description" in preset && typeof preset.description === "string") ? preset.description : "使用此版式建立草稿并预览"}</span></button>)}</div></section>
    <section className="space-y-4" aria-labelledby="library-heading"><div className="flex flex-wrap items-end justify-between gap-4"><h2 id="library-heading" className="text-lg font-medium">我的模板 <span className="text-sm font-normal text-muted-foreground">{templates.length} 份</span></h2><Button variant="ghost" size="sm" onClick={reload} disabled={loading}><RefreshCw aria-hidden="true" />刷新列表</Button></div><div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_200px]"><div className="space-y-2"><Label htmlFor="template-search">搜索名称、主题或分类</Label><div className="relative"><Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" /><Input id="template-search" className="pl-9" placeholder="查找邮件内容" value={search} onChange={(e) => setSearch(e.target.value)} /></div></div><div className="space-y-2"><Label htmlFor="category-filter">分类</Label><select id="category-filter" className="h-9 w-full rounded-sm border border-input bg-card px-3 text-sm" value={category} onChange={(e) => setCategory(e.target.value)}><option value="">全部分类</option>{categories.map((value) => <option key={value}>{value}</option>)}</select></div></div>
      {loading ? <div className="grid gap-4 sm:grid-cols-2" aria-label="正在加载模板">{[0, 1, 2, 3].map((row) => <div key={row} className="h-40 animate-pulse rounded-md bg-muted" />)}</div> : loadError ? <div role="status" className="space-y-3 rounded-md border bg-card p-6"><p className="font-medium">暂时无法显示模板</p><p className="text-sm text-muted-foreground">{loadError}</p><Button variant="outline" onClick={reload}>重新加载</Button></div> : filtered.length ? <div className="grid gap-4 xl:grid-cols-2">{filtered.map((template) => <Card key={template.id}><CardContent className="space-y-4"><div className="flex items-start justify-between gap-3"><div className="min-w-0"><h3 className="flex items-center gap-2 break-words font-medium"><FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />{template.name}</h3><p className="mt-2 break-words text-sm text-muted-foreground [overflow-wrap:anywhere]">{template.subject}</p></div>{template.category && <Badge variant="secondary">{template.category}</Badge>}</div><div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3"><span className="text-xs text-muted-foreground">{extractTemplateVariables(template.subject, template.htmlContent, template.textContent || "").length} 个变量 · {template.htmlContent ? "HTML 版式" : "纯文本"}</span><div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" onClick={() => openStored(template)}><Pencil aria-hidden="true" />编辑与预览</Button><Button variant="ghost" size="sm" onClick={() => openStored(template, true)}><Copy aria-hidden="true" />克隆草稿</Button><Button variant="ghost" size="sm" onClick={() => setDeleteId(template.id)} aria-label={`删除模板 ${template.name}`}><Trash2 aria-hidden="true" /></Button></div></div></CardContent></Card>)}</div> : <div className="space-y-3 rounded-md border bg-card p-8"><h3 className="font-medium">{search || category ? "没有匹配的模板" : "还没有自己的邮件模板"}</h3><p className="text-sm text-muted-foreground">{search || category ? "调整关键词或分类，或新建一份内容。" : "从简洁正文或上方版式开始，保存后即可用于发送任务。"}</p><Button variant="outline" onClick={() => search || category ? (setSearch(""), setCategory("")) : openNew()}>{search || category ? "清除筛选" : "创建第一份模板"}</Button></div>}
    </section>
    {globalsOpen && <TemplateGlobalVariables onClose={() => setGlobalsOpen(false)} onSaved={() => toast.success("全局候选变量已保存，供后续新任务使用")} />}
    {editor && <TemplateEditor key={editor.key} initial={editor.draft} templateId={editor.id} startMode={editor.mode} onClose={() => setEditor(null)} onSaved={() => { toast.success(editor.id ? "模板已更新" : "模板已创建"); reload(); }} />}
    <AlertDialog open={Boolean(deleteId)} onOpenChange={(next) => { if (!next && !deleteLock.current) setDeleteId(null); }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>确认删除这份模板？</AlertDialogTitle><AlertDialogDescription>删除后无法恢复。请先确认是否仍需要此模板的正文和版式。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={deleting}>取消</AlertDialogCancel><Button variant="destructive" disabled={deleting} onClick={removeTemplate}>{deleting ? "正在删除…" : "确认删除"}</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>
    <AlertDialog open={seedConfirm} onOpenChange={(next) => { if (!next && !seedLock.current) setSeedConfirm(false); }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>添加全部默认模板？</AlertDialogTitle><AlertDialogDescription>此操作会向模板库添加默认版式。若只需要其中一份，取消后点击对应预设进入草稿；已有模板不会自动更新。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={seeding}>取消</AlertDialogCancel><AlertDialogAction disabled={seeding} onClick={seedTemplates}>{seeding ? "正在添加…" : "确认添加"}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </div>;
}
