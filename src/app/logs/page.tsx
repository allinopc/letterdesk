"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  Search,
  Download,
  Archive,
  Filter,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { describeSendError, describeSendStatus, escapeSendLogCsvCell, sendReceiptFields, smtpReceiptSummary } from "@/lib/send-queue/error-catalog";

interface SendRecord {
  id: string;
  taskId: string;
  contactEmail: string;
  contactName: string | null;
  customer?: string | null;
  accountEmail: string | null;
  status: string;
  errorMessage?: string | null;
  deliveryChannel?: string | null;
  smtpCode?: string | null;
  smtpResponseCode?: number | null;
  smtpPhase?: string | null;
  smtpResponse?: string | null;
  smtpMessageId?: string | null;
  sentAt: string;
}

export default function LogsPage() {
  const [records, setRecords] = useState<SendRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [loading, setLoading] = useState(true);

  // Filters
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  // Archive dialog and action state
  const [showClearAlert, setShowClearAlert] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [debouncedSearch, setDebouncedSearch] = useState(search);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const controller = new AbortController();
    const requestSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    const loadLogs = async () => {
      setLoading(true);
      setLoadError("");
      try {
        const params = new URLSearchParams({ page: String(page), pageSize: "20" });
        if (statusFilter && statusFilter !== "all") params.set("status", statusFilter);
        if (debouncedSearch) params.set("search", debouncedSearch);
        if (dateFrom) params.set("dateFrom", dateFrom);
        if (dateTo) params.set("dateTo", dateTo);
        const res = await fetch(`/api/logs?${params}`, { signal: requestSignal, cache: "no-store" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "获取日志失败");
        if (!controller.signal.aborted) {
          setRecords(Array.isArray(data.data) ? data.data : []);
          setTotal(Number.isFinite(data.total) ? data.total : 0);
          setTotalPages(Number.isFinite(data.totalPages) ? data.totalPages : 0);
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          const message = error instanceof Error ? error.message : "获取日志失败";
          setLoadError(message);
          toast.error(message);
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void loadLogs();
    return () => controller.abort();
  }, [page, statusFilter, debouncedSearch, dateFrom, dateTo, reloadKey]);

  const handleArchiveLogs = async () => {
    if (archiveBusy) return;
    setArchiveBusy(true);
    try {
      const res = await fetch("/api/logs", { method: "DELETE", signal: AbortSignal.timeout(20000) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "归档失败");
      toast.success(`已归档 ${data.archived ?? 0} 条；${data.skippedActive ?? 0} 条活动记录保留`);
      setShowClearAlert(false);
      setPage(1);
      setReloadKey((key) => key + 1);
    } catch (error) {
      const unknown = error instanceof Error && ["TimeoutError", "AbortError", "TypeError"].includes(error.name);
      toast.error(unknown ? "归档结果未知，请刷新核对记录" : error instanceof Error ? error.message : "归档失败");
      if (unknown) setReloadKey((key) => key + 1);
    } finally {
      setArchiveBusy(false);
    }
  };

  const handleExport = () => {
    const headers = ["ID", "任务ID", "联系人", "联系人邮箱", "客户", "发件账号", "原始状态", "状态说明", "中文原因", "处理通道", "错误码", "SMTP响应码", "协议阶段", "服务端脱敏响应", "Message-ID", "时间"];
    const rows = records.map((record) => [
      record.id, record.taskId, record.contactName, record.contactEmail, record.customer,
      record.accountEmail, record.status, describeSendStatus(record).label, describeSendError(record),
      record.deliveryChannel, record.smtpCode, record.smtpResponseCode, record.smtpPhase,
      record.smtpResponse, record.smtpMessageId, new Date(record.sentAt).toLocaleString("zh-CN"),
    ].map(escapeSendLogCsvCell).join(","));
    const csv = [headers.map(escapeSendLogCsvCell).join(","), ...rows].join("\r\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `send_logs_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("导出成功");
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">发送日志</h1>
          <p className="text-muted-foreground text-sm mt-1">
            查看逐封发送状态与 SMTP 回执。日期按北京时间筛选；导出仅包含当前页。SMTP 接受不代表最终送达；历史记录缺失的回执不会补造。
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={handleExport} disabled={records.length === 0}>
            <Download className="mr-2 h-4 w-4" />
            导出当前页
          </Button>
          <Button
            variant="destructive"
            size="sm"
            onClick={() => setShowClearAlert(true)}
            disabled={archiveBusy}
          >
            <Archive className="mr-2 h-4 w-4" />
            归档历史记录
          </Button>
        </div>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="p-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 max-w-xs">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="搜索任务、收发件人、SMTP回执、错误..."
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                className="pl-9"
              />
            </div>
            <div className="flex items-center gap-2">
              <Filter className="h-4 w-4 text-muted-foreground" />
              <Select value={statusFilter} onValueChange={(v) => {
                setStatusFilter(v ?? "all");
                setPage(1);
              }}>
                <SelectTrigger className="w-48" aria-label="筛选发送状态">
                  <SelectValue placeholder="状态" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部</SelectItem>
                  <SelectItem value="success">SMTP接受 / 历史成功</SelectItem>
                  <SelectItem value="failed">失败</SelectItem>
                  <SelectItem value="unknown">结果未知，需核对</SelectItem>
                  <SelectItem value="queued">待发送</SelectItem>
                  <SelectItem value="sending">发送中</SelectItem>
                  <SelectItem value="pending">历史待核对</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center gap-2">
              <Input
                type="date"
                aria-label="开始日期（北京时间）"
                value={dateFrom}
                onChange={(e) => {
                  setDateFrom(e.target.value);
                  setPage(1);
                }}
                className="w-[150px]"
              />
              <span className="text-muted-foreground">至</span>
              <Input
                type="date"
                aria-label="结束日期（北京时间）"
                value={dateTo}
                onChange={(e) => {
                  setDateTo(e.target.value);
                  setPage(1);
                }}
                className="w-[150px]"
              />
            </div>
            <div className="flex-1" />
            <span className="text-sm text-muted-foreground">
              共 {total} 条记录
            </span>
          </div>
        </CardContent>
      </Card>

      {loadError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
          <span>{loadError}；现有列表保留。</span>
          <Button variant="outline" size="sm" onClick={() => setReloadKey((key) => key + 1)}>重试</Button>
        </div>
      )}

      {/* Table */}
      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="p-8">
              <div className="animate-pulse space-y-4">
                {[...Array(5)].map((_, i) => (
                  <div key={i} className="h-12 bg-muted rounded" />
                ))}
              </div>
            </div>
          ) : records.length > 0 ? (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>任务</TableHead>
                    <TableHead>联系人</TableHead>
                    <TableHead>客户</TableHead>
                    <TableHead>账号</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>原因 / SMTP 回执</TableHead>
                    <TableHead>发送时间</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {records.map((record) => (
                    <TableRow key={record.id}>
                      <TableCell className="font-mono text-xs">
                        {record.taskId?.slice(0, 8)}...
                      </TableCell>
                      <TableCell className="text-xs">
                        <span className="font-medium">{record.contactName || record.contactEmail}</span>
                        {record.contactName ? (
                          <span className="block text-muted-foreground">{record.contactEmail}</span>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {record.customer || "—"}
                      </TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground">
                        {record.accountEmail || "—"}
                      </TableCell>
                      <TableCell>
                        <Badge variant={describeSendStatus(record).variant} className="max-w-48 whitespace-normal">
                          {describeSendStatus(record).label}
                        </Badge>
                      </TableCell>
                      <TableCell className="min-w-48 max-w-md whitespace-normal break-words text-xs [overflow-wrap:anywhere]">
                        {describeSendError(record) && <p className={record.status === "failed" ? "text-destructive" : "text-muted-foreground"}>{describeSendError(record)}</p>}
                        <details className="mt-2">
                          <summary className="cursor-pointer py-2 font-medium">{smtpReceiptSummary(record)}</summary>
                          {sendReceiptFields(record).length ? <dl className="space-y-3 py-2">{sendReceiptFields(record).map((field) => <div key={field.label}><dt className="text-muted-foreground">{field.label}</dt><dd className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{field.value}</dd></div>)}</dl> : <p className="py-2 text-muted-foreground">此历史记录未保存 SMTP 阶段、响应码或 Message-ID，无法补证；请凭任务与服务器日志核对。</p>}
                        </details>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                        {new Date(record.sentAt).toLocaleString("zh-CN")}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>

              {/* Pagination */}
              {totalPages > 1 && (
                <div className="flex items-center justify-between px-4 py-3 border-t">
                  <span className="text-sm text-muted-foreground">
                    第 {page} / {totalPages} 页
                  </span>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={page <= 1}
                      onClick={() => setPage((p) => p - 1)}
                    >
                      上一页
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={page >= totalPages}
                      onClick={() => setPage((p) => p + 1)}
                    >
                      下一页
                    </Button>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="py-16 text-center text-muted-foreground">
              暂无发送记录
            </div>
          )}
        </CardContent>
      </Card>

      {/* Clear Alert */}
      <AlertDialog open={showClearAlert} onOpenChange={(open) => { if (!archiveBusy) setShowClearAlert(open); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>归档已处理的历史记录</AlertDialogTitle>
            <AlertDialogDescription>
              仅归档当前用户已处理的成功、失败及结果未知记录。原始投递账本仍保留，不影响任务与防重；queued、sending、pending 活动记录不会归档。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={handleArchiveLogs} disabled={archiveBusy}>
              {archiveBusy ? "归档中..." : "确认归档"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
