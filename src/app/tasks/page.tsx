"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Plus, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { TaskEditor, requestJson, taskRequest, type Task } from "@/components/task-editor";
import { TaskDetail, processed, progress, remaining, taskStatusLabels } from "@/components/task-detail";
import { TaskPreflight, type TaskPreview } from "@/components/task-preflight";

type ConfirmAction = { task: Task; action: "stop" | "reset" | "delete" };
const activeStatuses = ["sending", "queued", "scheduled", "quota_waiting"];
const strategyLabels: Record<string, string> = { "round-robin": "轮询", weighted: "加权", optimal: "最优" };

export default function TasksPage() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [listPage, setListPage] = useState(1);
  const [listTotal, setListTotal] = useState(0);
  const [listPages, setListPages] = useState(1);
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [editor, setEditor] = useState<{ task: Task | null } | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmAction | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const operationLock = useRef(false);
  const listSequence = useRef(0);
  const [startTask, setStartTask] = useState<Task | null>(null);
  const [startLoading, setStartLoading] = useState(false);
  const [startPreview, setStartPreview] = useState<TaskPreview | null>(null);
  const [startPreviewValid, setStartPreviewValid] = useState(false);
  const [startError, setStartError] = useState("");
  const startRequest = useRef(0);

  useEffect(() => { const timer = setTimeout(() => { setDebouncedSearch(search.trim()); setListPage(1); }, 250); return () => clearTimeout(timer); }, [search]);
  const listQuery = `/api/tasks?${new URLSearchParams({ paged: "true", page: String(listPage), limit: "50", search: debouncedSearch, status })}`;
  const fetchTasks = useCallback(async () => {
    const sequence = ++listSequence.current;
    try {
      const result = await requestJson<{ data: Task[]; total: number; totalPages: number }>(listQuery);
      if (sequence === listSequence.current) { setTasks(result.data); setListTotal(result.total); setListPages(Math.max(1, result.totalPages)); setListError(""); }
    } catch (error) { if (sequence === listSequence.current) setListError(error instanceof Error ? error.message : "读取任务列表失败"); }
    finally { if (sequence === listSequence.current) setLoading(false); }
  }, [listQuery]);

  useEffect(() => {
    const controller = new AbortController();
    let polling = false;
    const load = async () => {
      if (polling || controller.signal.aborted) return;
      polling = true;
      const sequence = ++listSequence.current;
      try {
        const result = await requestJson<{ data: Task[]; total: number; totalPages: number }>(listQuery, { signal: controller.signal });
        if (!controller.signal.aborted && sequence === listSequence.current) { setTasks(result.data); setListTotal(result.total); setListPages(Math.max(1, result.totalPages)); setListError(""); }
      } catch (error) { if (!controller.signal.aborted && sequence === listSequence.current) setListError(error instanceof Error ? error.message : "读取任务列表失败"); }
      finally { polling = false; if (!controller.signal.aborted && sequence === listSequence.current) setLoading(false); }
    };
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 10000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [listQuery]);

  const openEdit = async (id: string) => {
    if (operationLock.current) return;
    operationLock.current = true; setBusyId(id);
    try {
      const task = await requestJson<Task>(`/api/tasks/${id}`);
      if (task.snapshotAt) throw new Error("任务已有发送快照，请创建新任务修改内容或收件人。");
      if (task.leaseOwner || activeStatuses.includes(task.status)) throw new Error("任务正在执行或等待发送，请先暂停后再编辑。");
      setEditor({ task });
    } catch (error) { toast.error(error instanceof Error ? error.message : "读取任务失败"); }
    finally { operationLock.current = false; setBusyId(null); }
  };

  const loadStart = async (id: string) => {
    const sequence = ++startRequest.current;
    setStartLoading(true); setStartError(""); setStartPreviewValid(false);
    try {
      const latest = await requestJson<Task>(`/api/tasks/${id}`);
      if (sequence !== startRequest.current) return;
      setStartTask(latest);
      if (latest.snapshotAt) { setStartPreview(null); return; }
      const preview = await requestJson<TaskPreview>("/api/tasks/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(taskRequest(latest)) });
      if (sequence === startRequest.current) { setStartPreview(preview); setStartPreviewValid(true); }
    } catch (error) { if (sequence === startRequest.current) setStartError(error instanceof Error ? error.message : "核对失败，请重试。"); }
    finally { if (sequence === startRequest.current) setStartLoading(false); }
  };
  const openStart = (task: Task) => {
    if (operationLock.current || startLoading) return;
    setStartTask(task); setStartPreview(null); setStartPreviewValid(false); setStartError("");
    void loadStart(task.id);
  };
  const closeStart = () => {
    if (operationLock.current) return;
    startRequest.current++; setStartTask(null); setStartPreview(null); setStartLoading(false); setStartError("");
  };
  const runAction = async (task: Task, action: string) => {
    if (operationLock.current) return;
    operationLock.current = true; setBusyId(task.id);
    try {
      await requestJson(`/api/tasks/${task.id}${action === "delete" ? "" : `?action=${action}`}`, { method: action === "delete" ? "DELETE" : "POST", headers: { "Content-Type": "application/json" }, ...(action !== "delete" ? { body: JSON.stringify(action === "start" || action === "resume" ? { previewToken: startPreview?.previewToken } : {}) } : {}) });
      const labels: Record<string, string> = { start: task.scheduledAt && Date.parse(task.scheduledAt) > Date.now() ? "任务已确认定时" : "任务已确认入队", resume: "未发送记录已继续入队", pause: "任务已暂停", stop: "任务已停止", reset: "已重置待处理状态，保留成功和未知记录", delete: "任务已删除" };
      toast.success(labels[action] || "操作成功");
      setConfirm(null);
      if (action === "start" || action === "resume") { setStartTask(null); setStartPreview(null); }
      void fetchTasks();
    } catch (error) {
      const message = error instanceof Error ? error.message : "操作失败";
      if (action === "start" || action === "resume") { setStartError(message); setStartPreviewValid(false); } else toast.error(message);
    } finally { operationLock.current = false; setBusyId(null); }
  };
  const filteredTasks = tasks;
  const canStart = startTask && !startTask.leaseOwner && ["draft", "ready", "pending", "paused", "stopped"].includes(startTask.status)
    && !startLoading && !startError && !busyId && (startTask.snapshotAt || (startPreviewValid && startPreview && !startPreview.checks.some(check => check.severity === "error")));
  const startLabel = startTask?.snapshotAt ? "确认继续（沿用冻结内容）" : startTask?.scheduledAt ? "确认定时" : "确认启动";

  return <div className="space-y-6">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="text-2xl font-bold">群发任务</h1><p className="mt-1 max-w-3xl text-sm text-muted-foreground">先核对收件人和邮件内容，再确认启动。未知结果需人工核对；继续或重置不会重发SMTP已接受及结果未知的邮件。</p></div><div className="flex gap-2"><Button variant="outline" size="sm" onClick={() => void fetchTasks()}><RefreshCw className="mr-2 h-4 w-4" />刷新</Button><Button size="sm" onClick={() => setEditor({ task: null })}><Plus className="mr-2 h-4 w-4" />创建任务</Button></div></div>
    <div className="space-y-2"><div className="flex flex-col gap-2 sm:flex-row"><Input aria-label="搜索全部任务名称" value={search} onChange={event => setSearch(event.target.value)} placeholder="搜索全部任务名称" className="sm:max-w-xs" /><select aria-label="筛选全部任务状态" value={status} onChange={event => { setStatus(event.target.value); setListPage(1); setLoading(true); }} className="h-9 rounded-md border bg-background px-3 text-sm"><option value="">全部状态</option>{Object.entries(taskStatusLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></div><p className="text-xs text-muted-foreground">搜索与状态筛选作用于全部任务；共 {listTotal} 项，第 {listPage}/{listPages} 页，每页50项。所有时间为浏览器时区。</p></div>
    {listError && <div role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{listError}。{tasks.length > 0 ? "以下仍显示上次读取的列表。" : "请点击刷新重试。"}</div>}
    <Card><CardContent className="p-0">{loading ? <p role="status" className="py-16 text-center text-muted-foreground">正在读取任务…</p> : filteredTasks.length ? <Table><TableHeader><TableRow><TableHead>任务名称 / 创建时间</TableHead><TableHead>状态</TableHead><TableHead>已处理进度</TableHead><TableHead>结果分布</TableHead><TableHead>配置</TableHead><TableHead className="min-w-64">操作</TableHead></TableRow></TableHeader><TableBody>{filteredTasks.map(task => {
      const active = activeStatuses.includes(task.status);
      const busy = busyId === task.id;
      return <TableRow key={task.id}><TableCell className="max-w-64 whitespace-normal"><Link className="break-words font-medium underline-offset-4 hover:underline focus-visible:underline" href={`/tasks/${encodeURIComponent(task.id)}`}>{task.name}</Link><p className="mt-1 text-xs text-muted-foreground">{new Date(task.createdAt).toLocaleString("zh-CN")}</p>{task.snapshotAt && <p className="mt-1 text-xs text-muted-foreground">名单与内容已冻结</p>}</TableCell><TableCell><Badge variant="outline">{taskStatusLabels[task.status] || task.status}</Badge></TableCell><TableCell><div className="min-w-28 space-y-1"><Progress value={progress(task)} /><p className="text-xs tabular-nums text-muted-foreground">{processed(task)}/{task.totalCount} · {progress(task)}%</p></div></TableCell><TableCell className="whitespace-nowrap text-xs"><p>SMTP已接受 <span className="font-medium tabular-nums">{task.sentCount}</span></p><p>失败 {task.failCount} · 未知 {task.unknownCount || 0}</p><p className="text-muted-foreground">剩余 {remaining(task)}</p></TableCell><TableCell className="text-xs text-muted-foreground"><p>{strategyLabels[task.strategy] || task.strategy} · {task.sendInterval / 1000}秒</p>{task.scheduledAt && <p className="mt-1 whitespace-nowrap">{new Date(task.scheduledAt).toLocaleString("zh-CN")}</p>}</TableCell><TableCell><div className="flex max-w-80 flex-wrap gap-1">
        {["draft", "ready", "pending", "paused", "stopped"].includes(task.status) && <Button variant="outline" size="sm" disabled={!!busyId || !!task.leaseOwner} onClick={() => openStart(task)}>{task.snapshotAt ? "继续" : "开始核对"}</Button>}
        {active && <Button variant="outline" size="sm" disabled={!!busyId} onClick={() => void runAction(task, "pause")}>暂停</Button>}
        {(active || task.status === "paused") && <Button variant="outline" size="sm" disabled={!!busyId} onClick={() => setConfirm({ task, action: "stop" })}>停止</Button>}
        <Button variant="ghost" size="sm" disabled={!!busyId || !!task.snapshotAt || !!task.leaseOwner || active} title={task.snapshotAt ? "名单与内容已冻结，请创建新任务修改" : "编辑任务配置"} onClick={() => void openEdit(task.id)}>编辑</Button>
        <Button variant="ghost" size="sm" onClick={() => setDetailId(task.id)}>详情 / 记录</Button>
        <Button variant="ghost" size="sm" disabled={!!busyId || !!task.leaseOwner || active} onClick={() => setConfirm({ task, action: "reset" })}>重置</Button>
        <Button variant="ghost" size="sm" className="text-destructive" disabled={!!busyId || !!task.leaseOwner || active} onClick={() => setConfirm({ task, action: "delete" })}>删除</Button>
        {busy && <span role="status" className="py-2 text-xs text-muted-foreground">处理中…</span>}
      </div></TableCell></TableRow>;
    })}</TableBody></Table> : <div className="py-16 text-center text-muted-foreground">{tasks.length ? "本页没有匹配的任务，请调整搜索或筛选。" : listError ? "任务列表未能加载。" : listPage > 1 ? "本页暂无任务，请返回上一页。" : "暂无任务，创建后可先保存草稿。"}</div>}</CardContent></Card>
    <div className="flex flex-wrap items-center justify-end gap-3 text-sm"><Button variant="outline" size="sm" disabled={listPage <= 1 || loading} onClick={() => { setLoading(true); setTasks([]); setListPage(page => page - 1); }}>上一页</Button><span>第 {listPage} 页</span><Button variant="outline" size="sm" disabled={listPage >= listPages || loading} onClick={() => { setLoading(true); setTasks([]); setListPage(page => page + 1); }}>下一页</Button></div>
    {editor && <TaskEditor key={editor.task?.id || "new"} task={editor.task} onClose={() => setEditor(null)} onSaved={() => void fetchTasks()} />}
    {detailId && <TaskDetail key={detailId} id={detailId} onClose={() => setDetailId(null)} />}
    <AlertDialog open={!!confirm} onOpenChange={open => { if (!open && !operationLock.current) setConfirm(null); }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{confirm?.action === "delete" ? "确认删除任务？" : confirm?.action === "reset" ? "确认安全重置？" : "确认停止任务？"}</AlertDialogTitle><AlertDialogDescription>{confirm?.task.name}<br />{confirm?.action === "delete" ? "此操作不可撤销，并会清除该任务的发送记录。" : confirm?.action === "reset" ? "重置不是一次新的群发。它保留SMTP已接受、结果未知的记录及原冻结内容，不会重新发送这些邮件；需更换名单或内容时请创建新任务。" : "停止后保留已有发送结果；之后继续仍沿用冻结内容。已交给SMTP的邮件不能撤回。"}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><Button variant="outline" disabled={!!busyId} onClick={() => setConfirm(null)}>取消</Button><Button variant={confirm?.action === "delete" ? "destructive" : "default"} disabled={!!busyId} onClick={() => { if (confirm) void runAction(confirm.task, confirm.action); }}>{busyId ? "处理中…" : confirm?.action === "delete" ? "确认删除" : confirm?.action === "reset" ? "确认重置" : "确认停止"}</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>
    <Dialog open={!!startTask} onOpenChange={open => { if (!open) closeStart(); }}><DialogContent className="flex max-h-[92dvh] w-[calc(100%-1rem)] flex-col overflow-hidden p-0 sm:max-w-3xl" showCloseButton={false}><DialogHeader className="shrink-0 border-b px-4 pb-4 pt-5 sm:px-6"><DialogTitle className="break-words">发送确认 · {startTask?.name}</DialogTitle></DialogHeader><div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 pb-5 sm:px-6">
      {startLoading && <p role="status" className="py-6 text-center text-muted-foreground">正在读取最新任务并核对…</p>}
      {startTask && !startLoading && (startTask.snapshotAt ? <div className="space-y-3 rounded-md border p-4 text-sm"><p className="font-medium">继续沿用已冻结的名单、主题、正文与变量值。</p><p>冻结时间：{new Date(startTask.snapshotAt).toLocaleString("zh-CN", { timeZoneName: "short" })}</p><p>SMTP已接受 {startTask.sentCount} · 失败 {startTask.failCount} · 未知 {startTask.unknownCount || 0} · 剩余 {remaining(startTask)}</p><p className="text-muted-foreground">不会重新抽取候选，也不会重发SMTP已接受或结果未知的邮件。此操作不是新的群发。</p></div> : <><p className="text-sm">确认后将冻结当前名单和内容。{startTask.scheduledAt ? `计划时间：${new Date(startTask.scheduledAt).toLocaleString("zh-CN", { timeZoneName: "short" })}` : "本次确认后立即入队。"}</p><Button variant="outline" size="sm" disabled={!!busyId || startLoading} onClick={() => void loadStart(startTask.id)}>重新核对名单与内容</Button>{startPreview && <TaskPreflight preview={startPreview} valid={startPreviewValid} />}</>)}
      {startError && <div role="alert" className="rounded border border-destructive/40 p-3 text-sm text-destructive"><p>{startError}</p>{startTask?.snapshotAt && <Button variant="outline" size="sm" className="mt-3" disabled={!!busyId || startLoading} onClick={() => void loadStart(startTask.id)}>重新读取任务</Button>}</div>}
      {startTask && !startLoading && !["draft", "ready", "pending", "paused", "stopped"].includes(startTask.status) && <p role="alert" className="text-sm text-destructive">任务状态已变化：{taskStatusLabels[startTask.status] || startTask.status}。请关闭后刷新列表。</p>}
    </div><DialogFooter className="m-0 shrink-0 flex-row flex-wrap rounded-none px-4 sm:px-6"><Button variant="outline" disabled={!!busyId} onClick={closeStart}>取消</Button>{startTask && <Button disabled={!canStart} onClick={() => void runAction(startTask, startTask.snapshotAt ? "resume" : "start")}>{busyId ? "正在确认…" : startLabel}</Button>}</DialogFooter></DialogContent></Dialog>
  </div>;
}
