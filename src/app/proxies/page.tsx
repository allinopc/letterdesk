"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowUpRight, LoaderCircle, Pencil, Plus, RefreshCw, Search, Server, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { ProxyEditor } from "@/components/proxy-editor";
import { ProxyImportDialog } from "@/components/proxy-import-dialog";
import { proxyEndpoint, type ProxyItem } from "@/components/proxy-selector";

type LinkedAccount = { id: string; name: string; email: string; enabled: boolean };
type ProxyDetails = ProxyItem & { accounts: LinkedAccount[] };
type ConfirmAction = { kind: "enable" | "disable" | "delete"; item: ProxyItem };

export default function ProxiesPage() {
  const [proxies, setProxies] = useState<ProxyItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [enabledFilter, setEnabledFilter] = useState("all");
  const [protocolFilter, setProtocolFilter] = useState("all");
  const [boundFilter, setBoundFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [editor, setEditor] = useState<{ item: ProxyItem | null } | null>(null);
  const [confirmation, setConfirmation] = useState<ConfirmAction | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [details, setDetails] = useState<ProxyDetails | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState("");
  const lock = useRef(false);
  const mounted = useRef(true);
  const listRequest = useRef(0);
  const detailRequest = useRef(0);
  const normalizedQuery = query.trim().toLocaleLowerCase();

  const fetchProxies = useCallback(async () => {
    const requestId = ++listRequest.current;
    setRefreshing(true);
    try {
      const response = await fetch("/api/proxies", { cache: "no-store", signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error(String(response.status));
      const body: unknown = await response.json();
      if (!Array.isArray(body) || body.some((item) => !item || typeof item.id !== "string" || typeof item.version !== "number" || typeof item.accountCount !== "number")) throw new Error("invalid");
      if (mounted.current && requestId === listRequest.current) { setProxies(body as ProxyItem[]); setError(""); }
    } catch {
      if (mounted.current && requestId === listRequest.current) setError("获取代理库失败，当前数据可能不是最新。请刷新重试。");
    } finally {
      if (mounted.current && requestId === listRequest.current) { setLoading(false); setRefreshing(false); }
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => { void fetchProxies(); }, 0);
    return () => window.clearTimeout(timer);
  }, [fetchProxies]);

  const filtered = useMemo(() => proxies.filter((item) => (!normalizedQuery || [item.name, item.host, item.username, item.note].some((value) => value.toLocaleLowerCase().includes(normalizedQuery)))
    && (enabledFilter === "all" || item.enabled === (enabledFilter === "enabled"))
    && (protocolFilter === "all" || item.protocol === protocolFilter)
    && (boundFilter === "all" || (boundFilter === "bound" ? item.accountCount > 0 : item.accountCount === 0))), [proxies, normalizedQuery, enabledFilter, protocolFilter, boundFilter]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pageItems = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const enabledCount = proxies.filter((item) => item.enabled).length;
  const linkedCount = proxies.reduce((sum, item) => sum + item.accountCount, 0);
  const hasFilters = !!query || enabledFilter !== "all" || protocolFilter !== "all" || boundFilter !== "all";
  const selectClass = "h-10 w-full rounded-sm border border-input bg-card px-3 text-sm";

  async function showDetails(item: ProxyItem) {
    const request = ++detailRequest.current;
    setDetailsOpen(true); setDetails(null); setDetailsError(""); setDetailsLoading(true);
    try {
      const response = await fetch(`/api/proxies/${encodeURIComponent(item.id)}`, { cache: "no-store", signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error(String(response.status));
      const body = await response.json() as ProxyDetails;
      if (!body || body.id !== item.id || !Array.isArray(body.accounts)) throw new Error("invalid");
      if (mounted.current && request === detailRequest.current) setDetails(body);
    } catch { if (mounted.current && request === detailRequest.current) setDetailsError("读取关联邮箱失败。请稍后重试；代理配置未改变。"); }
    finally { if (mounted.current && request === detailRequest.current) setDetailsLoading(false); }
  }
  async function saveProxy(item: ProxyItem) {
    setProxies((current) => [item, ...current.filter((entry) => entry.id !== item.id)]);
    setEditor(null);
    await fetchProxies();
    toast.success("代理配置已保存");
  }
  async function executeConfirmed() {
    const action = confirmation;
    if (!action || lock.current) return;
    lock.current = true; setBusyId(action.item.id); setConfirmation(null);
    try {
      const response = action.kind === "delete"
        ? await fetch(`/api/proxies/${encodeURIComponent(action.item.id)}?version=${action.item.version}`, { method: "DELETE", signal: AbortSignal.timeout(20000) })
        : await fetch(`/api/proxies/${encodeURIComponent(action.item.id)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: action.kind === "enable", version: action.item.version }), signal: AbortSignal.timeout(20000) });
      if (!response.ok) {
        toast.error(response.status === 409 ? action.kind === "delete" ? "代理仍有关联账号或记录已变化，请刷新核对；未删除。" : "代理版本已变化或关联账号正在发送，请刷新核对；状态未改变。" : "操作失败，请刷新代理库核对。");
        return;
      }
      toast.success(action.kind === "disable" ? "代理已停用，关联邮箱账号也已停用" : action.kind === "enable" ? "代理已启用；邮箱账号不会自动启用" : "代理已删除");
      await fetchProxies();
      if (details?.id === action.item.id) { setDetails(null); setDetailsOpen(false); }
    } catch { toast.error("网络中断，结果未知。请先刷新代理库核对，不要直接重复操作。"); }
    finally { lock.current = false; if (mounted.current) setBusyId(null); }
  }
  function requestToggle(item: ProxyItem) {
    if (lock.current) return;
    setConfirmation({ kind: item.enabled ? "disable" : "enable", item });
  }
  function confirmDelete(item: ProxyItem) {
    if (lock.current) return;
    setConfirmation({ kind: "delete", item });
  }

  return <div className="min-w-0 space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="space-y-2"><h1 className="text-2xl font-bold">IP 代理管理</h1><p className="max-w-3xl text-sm text-muted-foreground">集中维护 HTTP CONNECT / SOCKS5 发信出口并绑定邮箱账号。此处仅显示代理地址和认证用户名，不读取或回显密码；地址配置不代表公网出口 IP 已验证。</p></div>
      <div className="flex flex-wrap items-center gap-2"><Button variant="outline" disabled={refreshing || !!busyId} onClick={() => void fetchProxies()}><RefreshCw aria-hidden="true" className={refreshing ? "animate-spin" : ""} />刷新</Button><ProxyImportDialog onImported={() => { void fetchProxies(); }} /><Button onClick={() => setEditor({ item: null })}><Plus aria-hidden="true" />添加代理</Button></div>
    </div>
    {!loading && <p className="text-sm text-muted-foreground" role="status">代理 {proxies.length} 个 · 启用 {enabledCount} · 停用 {proxies.length - enabledCount} · 邮箱绑定关系 {linkedCount} 个</p>}
    <div className="grid min-w-0 gap-3 rounded-lg border bg-card p-3 sm:grid-cols-2 xl:grid-cols-5">
      <div className="min-w-0 space-y-2 sm:col-span-2"><Label htmlFor="proxy-search">搜索代理</Label><div className="relative"><Search aria-hidden="true" className="pointer-events-none absolute left-3 top-3 size-4 text-muted-foreground" /><Input id="proxy-search" className="pl-10" value={query} onChange={(event) => { setPage(1); setQuery(event.target.value); }} placeholder="名称、主机/IP、用户名或备注" /></div></div>
      <div className="space-y-2"><Label htmlFor="proxy-enabled-filter">启用状态</Label><select id="proxy-enabled-filter" className={selectClass} value={enabledFilter} onChange={(event) => { setPage(1); setEnabledFilter(event.target.value); }}><option value="all">全部状态</option><option value="enabled">已启用</option><option value="disabled">已停用</option></select></div>
      <div className="space-y-2"><Label htmlFor="proxy-protocol-filter">协议</Label><select id="proxy-protocol-filter" className={selectClass} value={protocolFilter} onChange={(event) => { setPage(1); setProtocolFilter(event.target.value); }}><option value="all">全部协议</option><option value="http">HTTP CONNECT</option><option value="socks5">SOCKS5</option></select></div>
      <div className="space-y-2"><Label htmlFor="proxy-bound-filter">邮箱绑定</Label><select id="proxy-bound-filter" className={selectClass} value={boundFilter} onChange={(event) => { setPage(1); setBoundFilter(event.target.value); }}><option value="all">全部</option><option value="bound">有绑定</option><option value="unbound">未绑定</option></select></div>
    </div>
    {error && <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md bg-destructive/10 p-4 text-sm text-destructive"><span className="flex-1">{error}</span><Button variant="outline" disabled={refreshing} onClick={() => void fetchProxies()}>重新加载</Button></div>}
    <Card className="min-w-0"><CardContent className="space-y-3 p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-3"><div className="flex items-center gap-3 text-sm"><span className="font-medium">匹配 {filtered.length} / 总计 {proxies.length}</span><span className="text-muted-foreground">第 {currentPage} / {pageCount} 页</span></div><div className="flex items-center gap-2"><Label htmlFor="proxy-page-size" className="text-xs">每页</Label><select id="proxy-page-size" className="h-9 rounded-sm border border-input bg-card px-2 text-sm" value={pageSize} onChange={(event) => { setPage(1); setPageSize(Number(event.target.value)); }}><option value={25}>25</option><option value={50}>50</option><option value={100}>100</option></select></div></div>
      {loading ? <div role="status" aria-label="正在加载代理库" className="h-40 animate-pulse rounded-md bg-muted" /> : filtered.length ? <>
        <div className="max-w-full overflow-x-auto overscroll-x-contain rounded-md border"><table className="w-full min-w-[900px] table-fixed text-left text-sm"><thead className="bg-muted/60 text-xs text-muted-foreground"><tr><th scope="col" className="w-[21%] px-3 py-3">代理</th><th scope="col" className="w-[25%] px-3 py-3">出口地址</th><th scope="col" className="w-[17%] px-3 py-3">认证</th><th scope="col" className="w-[19%] px-3 py-3">邮箱绑定</th><th scope="col" className="w-[10%] px-3 py-3">启用</th><th scope="col" className="w-[18%] px-3 py-3">操作</th></tr></thead><tbody className="divide-y">{pageItems.map((item) => <tr key={item.id} className="align-top hover:bg-muted/30"><td className="px-3 py-3"><p className="break-words font-medium">{item.name}</p>{item.note && <p className="mt-1 line-clamp-2 break-words text-xs text-muted-foreground" title={item.note}>{item.note}</p>}</td><td className="px-3 py-3"><p className="break-all font-medium">{proxyEndpoint(item)}</p><Badge className="mt-1" variant={item.protocol === "http" ? "secondary" : "outline"}>{item.protocol === "http" ? "HTTP CONNECT" : "SOCKS5"}</Badge></td><td className="px-3 py-3 text-xs"><p className="break-all">{item.username || "无用户名认证"}</p><p className="mt-1 text-muted-foreground">{item.hasPassword ? "密码已配置" : "无密码"}</p></td><td className="px-3 py-3"><Button variant="ghost" size="sm" disabled={!!busyId} onClick={() => void showDetails(item)}><Users aria-hidden="true" />{item.accountCount} 个邮箱</Button></td><td className="px-3 py-3"><div className="flex items-center gap-2"><Switch aria-label={`${item.enabled ? "停用" : "启用"}代理 ${item.name}`} checked={item.enabled} disabled={!!busyId} onCheckedChange={() => requestToggle(item)} /><Badge variant={item.enabled ? "default" : "destructive"}>{item.enabled ? "启用" : "停用"}</Badge></div></td><td className="px-3 py-3"><div className="flex flex-wrap gap-1"><Button variant="outline" size="sm" disabled={!!busyId} onClick={() => setEditor({ item })}><Pencil aria-hidden="true" />编辑</Button><Button variant="ghost" size="sm" className="text-destructive" disabled={!!busyId || item.accountCount > 0} title={item.accountCount > 0 ? "先解除所有邮箱绑定后才能删除" : "删除代理"} onClick={() => confirmDelete(item)}><Trash2 aria-hidden="true" />删除</Button></div></td></tr>)}</tbody></table></div>
        <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-xs text-muted-foreground">显示 {(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, filtered.length)} / {filtered.length}</p><div className="flex gap-2"><Button size="sm" variant="outline" disabled={currentPage <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>上一页</Button><Button size="sm" variant="outline" disabled={currentPage >= pageCount} onClick={() => setPage((value) => Math.min(pageCount, value + 1))}>下一页</Button></div></div>
      </> : !error && <div className="space-y-3 py-10 text-center"><Server aria-hidden="true" className="mx-auto size-6 text-muted-foreground" /><p>{hasFilters ? "没有符合筛选条件的代理" : "代理库为空"}</p><p className="text-sm text-muted-foreground">{hasFilters ? "调整搜索词或筛选条件后再试。" : "添加 HTTP CONNECT / SOCKS5 出口，随后可在邮箱编辑器或批量操作中绑定。"}</p>{hasFilters ? <Button variant="outline" onClick={() => { setQuery(""); setEnabledFilter("all"); setProtocolFilter("all"); setBoundFilter("all"); }}>清除筛选</Button> : <Button onClick={() => setEditor({ item: null })}><Plus aria-hidden="true" />添加第一个代理</Button>}</div>}
    </CardContent></Card>
    {editor && <ProxyEditor item={editor.item} onClose={() => setEditor(null)} onSaved={saveProxy} />}
    <Dialog open={detailsOpen} onOpenChange={(open) => { setDetailsOpen(open); if (!open) { setDetails(null); setDetailsError(""); } }}><DialogContent className="max-h-[85dvh] min-w-0 overflow-y-auto sm:max-w-xl"><DialogHeader><DialogTitle>{details ? `${details.name} · 关联邮箱` : "代理关联邮箱"}</DialogTitle><DialogDescription>这里只展示已绑定的邮箱账号。解除绑定需在发件账号批量分配面板中明确选择改为直连或另一代理。</DialogDescription></DialogHeader>{detailsLoading && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle aria-hidden="true" className="animate-spin" />正在读取关联账号…</p>}{detailsError && <p role="alert" className="text-sm text-destructive">{detailsError}</p>}{details && <><p className="break-all text-sm text-muted-foreground">{proxyEndpoint(details)} · {details.enabled ? "代理启用" : "代理停用"} · {details.accounts.length} 个账号</p>{details.accounts.length ? <ul className="divide-y rounded-md border">{details.accounts.map((account) => <li key={account.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 p-3"><div className="min-w-0"><p className="break-words text-sm font-medium">{account.name}</p><p className="break-all text-xs text-muted-foreground">{account.email}</p></div><div className="flex items-center gap-2"><Badge variant={account.enabled ? "default" : "secondary"}>{account.enabled ? "账号启用" : "账号停用"}</Badge><Link href="/accounts" className="text-xs text-primary underline underline-offset-2" onClick={() => { setDetails(null); setDetailsOpen(false); }}>账号列表 <ArrowUpRight aria-hidden="true" className="inline size-3" /></Link></div></li>)}</ul> : <p className="rounded-md bg-muted p-4 text-sm text-muted-foreground">暂无关联邮箱。可在 <Link href="/accounts" className="text-primary underline underline-offset-2" onClick={() => { setDetails(null); setDetailsOpen(false); }}>发件账号</Link> 中选择此代理。</p>}</>}</DialogContent></Dialog>
    <AlertDialog open={!!confirmation} onOpenChange={(open) => { if (!open && !busyId) setConfirmation(null); }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{confirmation?.kind === "disable" ? "停用代理并停用关联邮箱？" : confirmation?.kind === "enable" ? "启用代理？" : "删除代理？"}</AlertDialogTitle><AlertDialogDescription>{confirmation?.kind === "disable" ? `将停用“${confirmation.item.name}”。服务端会原子停用其关联的 ${confirmation.item.accountCount} 个邮箱账号；重新启用代理不会自动恢复邮箱账号。此操作不修改代理密码。` : confirmation?.kind === "enable" ? `将启用“${confirmation.item.name}”。该代理关联的邮箱账号不会自动启用。` : `将删除“${confirmation?.item.name}”。仅当没有任何关联邮箱账号时服务端才会允许删除；删除不可撤销。`}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>取消</AlertDialogCancel><Button variant={confirmation?.kind === "delete" ? "destructive" : "default"} disabled={!!busyId} onClick={() => void executeConfirmed()}>{busyId ? <LoaderCircle aria-hidden="true" className="animate-spin" /> : confirmation?.kind === "disable" ? <AlertTriangle aria-hidden="true" /> : <Trash2 aria-hidden="true" />}{confirmation?.kind === "disable" ? "确认停用" : confirmation?.kind === "enable" ? "确认启用" : "确认删除"}</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </div>;
}
