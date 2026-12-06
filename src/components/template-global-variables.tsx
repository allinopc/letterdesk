"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { LoaderCircle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { TemplateCandidateEditor, normalizeCandidateDraft } from "@/components/template-candidate-editor";
import { parseCandidateVariables, type CandidateVariable } from "@/lib/template-candidates";

type VariableSet = { variables: CandidateVariable[]; version: number };
export function readGlobalVariableSet(data: unknown): VariableSet {
  if (!data || typeof data !== "object" || !("version" in data) || typeof data.version !== "number" || !Number.isSafeInteger(data.version) || data.version < 0 || !("variables" in data)) throw new Error("全局变量返回格式异常，请重新加载。");
  return { variables: parseCandidateVariables(data.variables), version: data.version };
}

export function TemplateGlobalVariables({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [draft, setDraft] = useState<CandidateVariable[]>([]);
  const [baseline, setBaseline] = useState<CandidateVariable[]>([]);
  const [version, setVersion] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [latest, setLatest] = useState<VariableSet | null>(null);
  const [discard, setDiscard] = useState(false);
  const lock = useRef(false);
  const active = useRef(true);
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  const load = useCallback(async (review = false) => {
    setLoading(true); setError("");
    try {
      const response = await fetch("/api/template-variables", { cache: "no-store", signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error(response.status === 401 ? "登录已失效，请重新登录。" : "全局候选变量加载失败，请重试。");
      const value = readGlobalVariableSet(await response.json());
      if (!active.current) return;
      if (review) setLatest(value);
      else { setDraft(value.variables); setBaseline(value.variables); setVersion(value.version); }
    } catch (reason) { if (active.current) setError(reason instanceof Error ? reason.message : "全局候选变量加载失败，草稿仍保留。"); }
    finally { if (active.current) setLoading(false); }
  }, []);
  useEffect(() => {
    active.current = true;
    const controller = new AbortController();
    void Promise.resolve().then(() => { if (!controller.signal.aborted) void load(); });
    return () => { controller.abort(); active.current = false; };
  }, [load]);
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => { if (dirty || lock.current) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", guard); return () => window.removeEventListener("beforeunload", guard);
  }, [dirty]);
  function close() { if (lock.current) return; if (dirty) setDiscard(true); else onClose(); }
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current || version === null || loading || conflict) return;
    let variables: CandidateVariable[];
    try { variables = normalizeCandidateDraft(draft); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "请检查候选变量设置。"); return; }
    lock.current = true; setSaving(true); setError("");
    try {
      const response = await fetch("/api/template-variables", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ variables, version }), signal: AbortSignal.timeout(30000) });
      if (response.status === 409) { setConflict(true); setLatest(null); setError("其他窗口已更新全局变量。当前草稿已保留，请获取最新配置逐项核对后再决定保存。"); return; }
      if (!response.ok) { setError(response.status === 401 ? "登录已失效，当前草稿已保留。" : "保存失败，当前草稿已保留，请检查配置或网络后重试。"); return; }
      readGlobalVariableSet(await response.json());
      onSaved(); onClose();
    } catch { setError("保存结果未确认，当前草稿已保留。请先核对最新配置，避免覆盖其他窗口的修改。"); setConflict(true); setLatest(null); }
    finally { lock.current = false; setSaving(false); }
  }
  return <>
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}><DialogContent showCloseButton={false} className="flex max-h-[90dvh] min-h-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"><DialogHeader className="shrink-0 border-b px-5 py-4 pr-14"><DialogTitle>全局候选变量</DialogTitle><DialogDescription>仅属于当前登录账号，可供你的所有模板复用。模板局部同名候选优先；候选值优先于同名联系人扩展字段。</DialogDescription></DialogHeader><Button type="button" variant="ghost" size="icon" aria-label="关闭全局变量" className="absolute top-3 right-3" disabled={saving} onClick={close}><X aria-hidden="true" /></Button>
      <form onSubmit={save} className="flex min-h-0 flex-col" aria-busy={loading || saving}>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 py-4">
          {loading && <p role="status" className="flex items-center gap-2 text-sm"><LoaderCircle className="size-4 animate-spin" aria-hidden="true" />正在加载候选配置…</p>}
          {version === null ? !loading && <Button type="button" variant="outline" onClick={() => void load()}>重新加载配置</Button> : <TemplateCandidateEditor variables={draft} onChange={setDraft} disabled={saving} />}
          {conflict && <div className="space-y-3 rounded-md border p-3"><p className="text-sm">草稿未被替换。保存已暂停，请与最新全局配置核对。</p><Button type="button" variant="outline" disabled={loading || saving} onClick={() => void load(true)}>获取最新配置并核对</Button>{latest && <><details className="text-sm" open><summary className="cursor-pointer py-2">最新已保存配置 · 版本 {latest.version}</summary><TemplateCandidateEditor variables={latest.variables} readOnly /></details><Button type="button" variant="outline" disabled={loading || saving} onClick={() => { setVersion(latest.version); setBaseline(latest.variables); setConflict(false); setLatest(null); setError("已保留当前草稿并采用核对后的版本号；点击保存才会替换全局配置。"); }}>已核对，保留当前草稿继续保存</Button></>}</div>}
          {error && <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
        </div><div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t px-5 py-3"><p className="text-xs text-muted-foreground">{dirty ? "有未保存的修改" : "尚未修改"}</p><div className="flex gap-2"><Button type="button" variant="outline" disabled={saving} onClick={close}>取消</Button><Button type="submit" disabled={saving || loading || version === null || conflict}>{saving ? "正在保存…" : "保存全局变量"}</Button></div></div>
      </form>
    </DialogContent></Dialog>
    <AlertDialog open={discard} onOpenChange={setDiscard}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>放弃全局变量草稿？</AlertDialogTitle><AlertDialogDescription>未保存的候选修改会丢失，已保存的全局配置保持原样。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>继续编辑</AlertDialogCancel><AlertDialogAction onClick={onClose}>放弃并关闭</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </>;
}
