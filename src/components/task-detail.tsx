"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { TaskRetryDialog } from "./task-retry-dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { describeSendError, describeSendStatus, sendReceiptFields, smtpReceiptSummary } from "@/lib/send-queue/error-catalog";
import { requestJson, type Task } from "@/components/task-editor";

interface SendRecord {
  id: string; contactEmail: string; accountEmail: string; status: string; errorMessage?: string | null; deliveryChannel?: string | null;
  smtpCode?: string | null; smtpResponseCode?: number | null; smtpPhase?: string | null; smtpResponse?: string | null; smtpMessageId?: string | null; sentAt: string;
}
interface Logs { data: SendRecord[]; total: number; page: number; pageSize: number; totalPages: number }
export const taskStatusLabels: Record<string, string> = { draft: "草稿", ready: "可发送", queued: "已入队", scheduled: "定时等待", quota_waiting: "等待额度或间隔", needs_review: "需核对发送结果", stopped: "已停止", pending: "待发送", sending: "发送中", paused: "已暂停", completed: "已完成", failed: "失败" };
export function processed(task: Task) { return task.sentCount + task.failCount + (task.unknownCount || 0); }
export function remaining(task: Task) { return Math.max(0, task.totalCount - processed(task)); }
export function progress(task: Task) { return task.totalCount ? Math.min(100, Math.round(processed(task) / task.totalCount * 100)) : 0; }
export function TaskDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const router = useRouter();
  const [retryOpen, setRetryOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [searchValue, setSearchValue] = useState("");
  const [exporting, setExporting] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startConfirm, setStartConfirm] = useState(false);
  const startLock = useRef(false);
  const exportLock = useRef(false);
  const [task, setTask] = useState<Task | null>(null);
  const [records, setRecords] = useState<Logs | null>(null);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([requestJson<Task>(`/api/tasks/${id}`, { signal: controller.signal }), requestJson<Logs>(`/api/tasks/${encodeURIComponent(id)}/records?${new URLSearchParams({ page: String(page), pageSize: "25", ...(status ? { status } : {}), ...(search ? { search } : {}) })}`, { signal: controller.signal })])
      .then(([latest, logs]) => { if (!controller.signal.aborted) { setTask(latest); setRecords(logs); } })
      .catch(failure => { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "读取任务详情失败"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [id, page, status, refresh, search]);
  async function startFrozen() {
    if (startLock.current || !task?.snapshotAt) return;
    if (!startConfirm) { setStartConfirm(true); return; }
    startLock.current = true; setStarting(true); setError("");
    try { await requestJson(`/api/tasks/${encodeURIComponent(id)}?action=resume`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); setStartConfirm(false); setLoading(true); setRefresh(value => value + 1); }
    catch (failure) { setError((failure as Error).message); }
    finally { startLock.current = false; setStarting(false); }
  }
  async function exportFailed() {
    if (exportLock.current) return;
    exportLock.current = true; setExporting(true); setError("");
    try {
      const rows: SendRecord[] = [];
      for (let next = 1; ; next++) { const value = await requestJson<Logs>(`/api/tasks/${encodeURIComponent(id)}/records?page=${next}&pageSize=100&status=failed`); rows.push(...value.data); if (next >= value.totalPages) break; if (rows.length >= 10000) throw new Error("失败记录超过10000条，请分批筛选处理"); }
      const cell = (value: string) => '"' + (/^\s*[=+@-]/.test(value) ? "'" + value : value).replaceAll('"', '""') + '"';
      const text = "\uFEFF" + [["邮箱", "失败原因", "SMTP代码", "时间"], ...rows.map(row => [row.contactEmail, describeSendError(row) || "", row.smtpCode || "", row.sentAt])].map(row => row.map(cell).join(",")).join("\r\n");
      const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" })); const link = document.createElement("a"); link.href = url; link.download = "任务失败联系人.csv"; link.click(); URL.revokeObjectURL(url);
    } catch (failure) { setError((failure as Error).message); } finally { exportLock.current = false; setExporting(false); }
  }
  const reload = () => { setLoading(true); setError(""); setRecords(null); setRefresh(value => value + 1); };
  return <><Dialog open onOpenChange={open => { if (!open && !retryOpen) onClose(); }}><DialogContent className="flex max-h-[90dvh] w-[calc(100%-1rem)] min-w-0 flex-col overflow-hidden p-0 sm:max-w-5xl">
    <DialogHeader className="shrink-0 border-b px-4 pb-4 pt-5 sm:px-6"><DialogTitle className="pr-8 [overflow-wrap:anywhere]">任务详情{task ? ` · ${task.name}` : ""}</DialogTitle><p className="text-xs text-muted-foreground">发送记录包含已归档记录，每页25条；可搜索失败原因、导出失败联系人，核对后建立独立重发草稿。</p></DialogHeader>
    <div className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 pb-5 sm:px-6">
      <div className="flex flex-wrap gap-2"><form className="flex w-full min-w-0 gap-2 sm:w-auto sm:flex-1" onSubmit={event => { event.preventDefault(); setLoading(true); setError(""); setPage(1); setSearch(searchValue.trim()); setRefresh(value => value + 1); }}><input aria-label="搜索任务收件人或失败原因" className="h-9 min-w-0 flex-1 rounded border bg-background px-3 text-sm" placeholder="搜索收件人或失败原因" value={searchValue} onChange={event => setSearchValue(event.target.value)} /><Button size="sm" variant="outline" className="shrink-0">搜索</Button></form><Button size="sm" variant="outline" disabled={exporting || !task?.failCount} onClick={() => void exportFailed()}>{exporting ? "导出中…" : "导出失败联系人"}</Button><Button size="sm" disabled={!task?.failCount || !!task.leaseOwner || ["sending", "queued", "scheduled", "quota_waiting"].includes(task.status)} onClick={() => setRetryOpen(true)}>核对失败重发</Button></div>
      {task?.snapshotAt && ["draft", "paused", "stopped"].includes(task.status) && <div className="space-y-2 rounded border p-3"><Button size="sm" disabled={starting || !!task.leaseOwner} onClick={() => void startFrozen()}>{starting ? "入队中…" : startConfirm ? "确认沿用冻结内容并入队" : "启动 / 继续冻结任务"}</Button>{startConfirm && <p className="text-xs text-muted-foreground">将使用此任务已冻结的收件人和邮件内容，遵循当前发件额度、间隔和黑名单；成功及未知记录不会重发。</p>}</div>}
      {task && <><div className="flex flex-wrap items-center gap-2"><Badge variant="outline">{taskStatusLabels[task.status] || task.status}</Badge><span className="text-sm">已处理 {processed(task)}/{task.totalCount}（{progress(task)}%）</span></div><dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">{[["SMTP已接受", task.sentCount], ["发送失败", task.failCount], ["结果未知", task.unknownCount || 0], ["剩余待处理", remaining(task)]].map(([label, value]) => <div key={label} className="rounded border p-3"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-xl tabular-nums">{value}</dd></div>)}</dl>{task.snapshotAt && <p className="rounded bg-muted p-3 text-xs">名单与内容已于 {new Date(task.snapshotAt).toLocaleString("zh-CN", { timeZoneName: "short" })} 冻结。继续任务沿用冻结内容，不重新抽取候选。</p>}</>}
      <div className="flex flex-wrap items-center justify-between gap-2"><label className="flex items-center gap-2 text-sm">记录状态<select aria-label="发送记录状态" className="h-9 rounded-md border bg-background px-2" value={status} onChange={event => { setLoading(true); setRecords(null); setError(""); setPage(1); setStatus(event.target.value); }}><option value="">全部状态</option><option value="success">SMTP已接受</option><option value="failed">发送失败</option><option value="unknown">结果未知</option><option value="queued">排队中</option><option value="sending">发送中</option><option value="pending">历史待发送</option></select></label><Button variant="outline" size="sm" disabled={loading} onClick={reload}>刷新详情</Button></div>
      <p className="text-xs text-muted-foreground">SMTP接受表示服务器接受邮件，不等于最终送达。结果未知需人工核对，不计作失败；旧记录缺失回执不会补造。所有时间为浏览器时区。</p>
      {loading ? <p role="status" className="py-10 text-center text-muted-foreground">正在读取任务与发送记录…</p> : error ? <div role="alert" className="rounded border border-destructive/40 p-4 text-sm text-destructive"><p>{error}</p><Button variant="outline" size="sm" className="mt-3" onClick={reload}>重试读取</Button></div> : records?.data.length ? <><p className="text-xs text-muted-foreground sm:hidden">记录表格可左右滑动查看全部列。</p><Table className="min-w-[900px] table-fixed"><TableHeader><TableRow><TableHead className="w-[200px]">收件人</TableHead><TableHead className="w-[180px]">发件账号</TableHead><TableHead className="w-[120px]">状态</TableHead><TableHead className="w-[240px]">原因 / SMTP回执</TableHead><TableHead className="w-[160px]">时间</TableHead></TableRow></TableHeader><TableBody>{records.data.map(record => <TableRow key={record.id}><TableCell className="whitespace-normal break-all font-mono text-xs">{record.contactEmail}</TableCell><TableCell className="whitespace-normal break-all font-mono text-xs">{record.accountEmail || "待分配"}</TableCell><TableCell><Badge variant={describeSendStatus(record).variant} className="whitespace-nowrap">{describeSendStatus(record).label}</Badge></TableCell><TableCell className="min-w-48 max-w-md whitespace-normal break-words text-xs [overflow-wrap:anywhere]">{describeSendError(record) && <p className={record.status === "failed" ? "text-destructive" : "text-muted-foreground"}>{describeSendError(record)}</p>}<details className="mt-1"><summary className="cursor-pointer py-2 font-medium">{smtpReceiptSummary(record)}</summary>{sendReceiptFields(record).length ? <dl className="space-y-3 py-2">{sendReceiptFields(record).map(field => <div key={field.label}><dt className="text-muted-foreground">{field.label}</dt><dd className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{field.value}</dd></div>)}</dl> : <p className="py-2 text-muted-foreground">历史记录未留SMTP回执，请凭任务与服务器日志核对。</p>}</details></TableCell><TableCell className="whitespace-nowrap text-xs text-muted-foreground">{new Date(record.sentAt).toLocaleString("zh-CN")}</TableCell></TableRow>)}</TableBody></Table></> : <p className="py-10 text-center text-sm text-muted-foreground">{status ? "当前筛选下暂无发送记录。" : "此任务暂无发送记录。"}</p>}
    </div>
    <DialogFooter className="m-0 shrink-0 flex-row flex-wrap items-center rounded-none px-4 sm:px-6"><span className="mr-auto text-xs text-muted-foreground">共 {records?.total ?? 0} 条 · 第 {page}/{Math.max(1, records?.totalPages || 0)} 页</span><Button variant="outline" size="sm" disabled={loading || page <= 1} onClick={() => { setLoading(true); setRecords(null); setError(""); setPage(value => value - 1); }}>上一页</Button><Button variant="outline" size="sm" disabled={loading || !records || page >= records.totalPages} onClick={() => { setLoading(true); setRecords(null); setError(""); setPage(value => value + 1); }}>下一页</Button><Button variant="outline" size="sm" onClick={onClose}>关闭</Button></DialogFooter>
  </DialogContent></Dialog>{retryOpen && task && <TaskRetryDialog task={task} onClose={() => setRetryOpen(false)} onCreated={created => { setRetryOpen(false); router.push(`/tasks/${encodeURIComponent(created.id)}`); }} />}</>;
}
