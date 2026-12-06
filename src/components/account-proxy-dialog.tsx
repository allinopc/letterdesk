"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { LoaderCircle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { ProxySelector, type ProxyItem } from "@/components/proxy-selector";

export function AccountProxyDialog({ ids, hiddenCount, onClose, onAssign }: {
  ids: string[]; hiddenCount: number; onClose: () => void; onAssign: (ids: string[], proxyId: string | null) => void;
}) {
  const [proxyId, setProxyId] = useState<string | null>("__unset__");
  const [proxies, setProxies] = useState<ProxyItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const submittedRef = useRef(false);
  const baseline = "__unset__";
  const dirty = proxyId !== baseline;
  useEffect(() => {
    let active = true;
    fetch("/api/proxies", { cache: "no-store", signal: AbortSignal.timeout(15000) })
      .then(async (response) => {
        if (!response.ok) throw new Error("proxy list");
        const data: unknown = await response.json();
        if (!Array.isArray(data)) throw new Error("proxy list");
        if (active) { setProxies(data as ProxyItem[]); setError(""); }
      })
      .catch(() => { if (active) setError("代理列表暂不可用，不能安全更改账号代理绑定。请稍后重试。"); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => { if (dirty) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty]);
  function requestClose() { if (dirty) setDiscardOpen(true); else onClose(); }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittedRef.current || loading || error) return;
    setSubmitted(true);
    if (!confirmed || proxyId === "__unset__") return;
    if (proxyId && !proxies.some((item) => item.id === proxyId && item.enabled)) { setError("所选代理已停用或已不存在。请刷新后选择可用代理。"); return; }
    submittedRef.current = true;
    onAssign(ids, proxyId);
  }
  return <>
    <Dialog open onOpenChange={(open) => { if (!open) requestClose(); }}><DialogContent showCloseButton={false} className="flex h-[90dvh] min-h-0 max-h-[90dvh] min-w-0 flex-col overflow-hidden p-0 sm:max-w-xl">
      <DialogHeader className="shrink-0 border-b p-4 pr-12"><DialogTitle>批量分配代理库</DialogTitle><DialogDescription>固定本次所选 {ids.length} 个账号，含当前筛选外 {hiddenCount} 个；目标不会随筛选变化而扩大。</DialogDescription></DialogHeader>
      <Button variant="ghost" size="icon" aria-label="关闭批量代理分配" className="absolute right-2 top-2" onClick={requestClose}><X aria-hidden="true" /></Button>
      <form id="account-proxy-batch-form" ref={formRef} noValidate onSubmit={submit} className="min-h-0 min-w-0 flex-1 space-y-5 overflow-y-auto p-4">
        <ProxySelector value={proxyId} proxies={proxies} loading={loading} error={error} disabled={submitted} onChange={(next) => { setProxyId(next); setConfirmed(false); }} />
        <p className="rounded-md bg-muted p-3 text-sm text-muted-foreground">目标代理来自独立代理库，不会在此录入或复制代理密码。逐个串行更新邮箱绑定，不自动检测 SMTP；完成后可按代理筛选，再执行批量检测。选择“服务器直连”会明确清除目标账号的代理库绑定。</p>
        <label htmlFor="account-proxy-confirm" className="flex min-h-11 items-start gap-3"><input id="account-proxy-confirm" type="checkbox" className="mt-1" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /><span className="text-sm">确认对这 {ids.length} 个固定账号{proxyId ? "绑定所选代理" : "解除代理绑定并改为直连"}；含筛选外 {hiddenCount} 个。</span></label>
        {submitted && (!confirmed || proxyId === "__unset__") && <p role="alert" className="text-xs text-destructive">请确认固定账号范围和代理选择。</p>}
      </form>
      <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t bg-muted/50 p-4"><Button variant="outline" onClick={requestClose}>取消</Button><Button type="submit" form="account-proxy-batch-form" disabled={!confirmed || loading || !!error || proxyId === "__unset__"}>{loading && <LoaderCircle aria-hidden="true" className="animate-spin" />}确认{proxyId ? "分配代理" : "改为直连"}（{ids.length}）</Button></div>
    </DialogContent></Dialog>
    <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>丢弃批量绑定操作？</AlertDialogTitle><AlertDialogDescription>关闭后本次代理选择将清除，账号列表中的已保存绑定不会改变。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>继续设置</AlertDialogCancel><Button variant="destructive" onClick={onClose}>关闭</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </>;
}
