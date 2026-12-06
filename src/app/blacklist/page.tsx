"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { toast } from "sonner";
import { canClearBatchInput, runSequentialMutations } from "@/lib/blacklist-operations";
import { Plus, Trash2, Shield } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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

interface BlacklistEntry {
  id: string;
  type: string;
  value: string;
  reason: string | null;
  createdAt: string;
}

export default function BlacklistPage() {
  const [entries, setEntries] = useState<BlacklistEntry[]>([]);
  const [loading, setLoading] = useState(true);

  // Add form
  const [form, setForm] = useState({ type: "email", value: "", reason: "" });

  // Batch form
  const [batchValue, setBatchValue] = useState("");
  const [batchType, setBatchType] = useState("email");

  // Delete
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [showClearAlert, setShowClearAlert] = useState(false);
  const [busy, setBusy] = useState(false);
  const [batchOutcome, setBatchOutcome] = useState("");
  const [batchDetails, setBatchDetails] = useState<{ value: string; status: string }[]>([]);
  const [batchRunning, setBatchRunning] = useState(false);
  const [clearOutcome, setClearOutcome] = useState("");
  const [clearDetails, setClearDetails] = useState<{ value: string; status: string }[]>([]);
  const operationLock = useRef(false);
  const stopBatch = useRef(false);

  const fetchEntries = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch("/api/blacklist", { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error("获取黑名单失败");
      const data = await res.json();
      if (!signal?.aborted) setEntries(data);
    } catch {
      if (!signal?.aborted) toast.error("获取黑名单失败");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    const loadEntries = async () => {
      try {
        await fetchEntries(controller.signal);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };

    void loadEntries();
    return () => controller.abort();
  }, [fetchEntries]);

  const beginMutation = () => {
    if (operationLock.current) return false;
    operationLock.current = true;
    setBusy(true);
    return true;
  };

  const endMutation = () => {
    operationLock.current = false;
    setBusy(false);
  };

  const handleAdd = async () => {
    if (!form.value.trim()) {
      toast.error("请输入值");
      return;
    }
    if (!beginMutation()) return;
    try {
      const res = await fetch("/api/blacklist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: form.type, value: form.value.trim(), reason: form.reason || null }),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (res.status >= 500) throw new Error("添加结果未知，请刷新核对");
        throw new Error(err.error || "添加失败");
      }
      toast.success("已添加到黑名单");
      setForm({ type: "email", value: "", reason: "" });
      await fetchEntries();
    } catch (error) {
      const unknown = error instanceof Error && (["TimeoutError", "AbortError", "TypeError"].includes(error.name) || error.message.includes("结果未知"));
      toast.error(unknown ? (error instanceof Error ? error.message : "添加结果未知，请刷新核对") : error instanceof Error ? error.message : "添加失败");
      if (unknown) await fetchEntries();
    } finally {
      endMutation();
    }
  };

  const handleBatchAdd = async () => {
    const inputSnapshot = batchValue;
    const lines = inputSnapshot.split("\n").map((line) => line.trim()).filter(Boolean);
    if (lines.length === 0) {
      toast.error("请输入至少一条");
      return;
    }
    if (!beginMutation()) return;
    stopBatch.current = false;
    setBatchRunning(true);
    setBatchOutcome("");
    setBatchDetails([]);
    try {
      const { outcomes, stopped } = await runSequentialMutations(lines, (line) => fetch("/api/blacklist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: batchType, value: line }),
        signal: AbortSignal.timeout(15000),
      }), () => stopBatch.current);
      const success = outcomes.filter((outcome) => outcome.status === "success").length;
      const failed = outcomes.filter((outcome) => outcome.status === "failed").map((outcome) => outcome.item);
      const unknown = outcomes.filter((outcome) => outcome.status === "unknown").map((outcome) => outcome.item);
      const rowStatuses = outcomes.map((outcome) => outcome.status === "success" ? "成功" : outcome.status === "failed" ? "失败" : outcome.status === "unknown" ? "结果未知" : "未发送");
      const remaining = outcomes.filter((outcome) => outcome.status === "not-sent").length;
      const result = `成功 ${success}/${lines.length}；失败 ${failed.length}${failed.length ? `（${failed.slice(0, 5).join("、")}${failed.length > 5 ? "…" : ""}）` : ""}；未知 ${unknown.length}${unknown.length ? `（${unknown.slice(0, 5).join("、")}${unknown.length > 5 ? "…" : ""}）` : ""}${stopped ? `；停止后未请求 ${remaining} 条` : ""}`;
      setBatchOutcome(result);
      setBatchDetails(lines.map((value, index) => ({ value, status: rowStatuses[index] })));
      if (!canClearBatchInput(outcomes, stopped)) {
        setBatchValue(inputSnapshot);
        toast.error(`批量添加未全部成功：成功 ${success}，失败 ${failed.length}，未知 ${unknown.length}${stopped ? "，已停止" : ""}`);
      } else {
        setBatchValue("");
        toast.success(`成功添加 ${success}/${lines.length} 条`);
      }
      await fetchEntries();
    } finally {
      setBatchRunning(false);
      endMutation();
    }
  };

  const handleDelete = async () => {
    if (!deleteId || !beginMutation()) return;
    try {
      const res = await fetch(`/api/blacklist/${encodeURIComponent(deleteId)}`, { method: "DELETE", signal: AbortSignal.timeout(15000) });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (res.status >= 500) throw new Error("删除结果未知，已刷新列表核对");
        throw new Error(err.error || "删除失败");
      }
      toast.success("已从黑名单移除");
      setDeleteId(null);
      await fetchEntries();
    } catch (error) {
      const unknown = error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name);
      toast.error(unknown ? "删除结果未知，已刷新列表核对" : error instanceof Error ? error.message : "删除失败");
      await fetchEntries();
    } finally {
      endMutation();
    }
  };

  const handleClearAll = async () => {
    if (!beginMutation()) return;
    const snapshot = [...entries];
    setClearOutcome("");
    setClearDetails([]);
    try {
      const { outcomes } = await runSequentialMutations(snapshot, (entry) => fetch(`/api/blacklist/${encodeURIComponent(entry.id)}`, { method: "DELETE", signal: AbortSignal.timeout(15000) }));
      const success = outcomes.filter((outcome) => outcome.status === "success").length;
      const failed = outcomes.filter((outcome) => outcome.status === "failed");
      const unknown = outcomes.filter((outcome) => outcome.status === "unknown");
      const outcome = `移除成功 ${success}/${snapshot.length}；失败 ${failed.length}${failed.length ? `（${failed.slice(0, 5).map(({ item }) => item.value).join("、")}${failed.length > 5 ? "…" : ""}）` : ""}；未知 ${unknown.length}${unknown.length ? `（${unknown.slice(0, 5).map(({ item }) => item.value).join("、")}${unknown.length > 5 ? "…" : ""}）` : ""}`;
      setClearOutcome(outcome);
      setClearDetails(outcomes.map(({ item, status }) => ({ value: item.value, status: status === "success" ? "成功" : status === "failed" ? "失败" : status === "unknown" ? "结果未知" : "未处理" })));
      if (!failed.length && !unknown.length) {
        toast.success("黑名单已清空");
        setShowClearAlert(false);
      } else {
        toast.error(`未全部移除：成功 ${success}，失败 ${failed.length}，未知 ${unknown.length}`);
      }
      await fetchEntries();
    } finally {
      endMutation();
    }
  };

  const getTypeBadge = (type: string) => {
    switch (type) {
      case "email":
        return <Badge variant="outline" className="bg-blue-500/10 text-blue-600">邮箱</Badge>;
      case "domain":
        return <Badge variant="outline" className="bg-purple-500/10 text-purple-600">域名</Badge>;
      default:
        return <Badge variant="secondary">{type}</Badge>;
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold">黑名单</h1>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div className="col-span-1 animate-pulse bg-muted rounded-lg h-[200px]" />
          <div className="col-span-2 animate-pulse bg-muted rounded-lg h-[400px]" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">黑名单</h1>
          <p className="text-muted-foreground text-sm mt-1">
            管理邮箱和域名黑名单，系统不会向黑名单中的地址发送邮件
          </p>
        </div>
        {entries.length > 0 && (
          <Button
            variant="destructive"
            size="sm"
            onClick={() => { setClearOutcome(""); setShowClearAlert(true); }}
            disabled={busy}
          >
            <Trash2 className="mr-2 h-4 w-4" />
            逐项移除全部
          </Button>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {/* Add Form */}
        <Card className="col-span-1">
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <Plus className="h-4 w-4" />
              添加黑名单
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <Label>类型</Label>
              <Select
                value={form.type}
                onValueChange={(v) => setForm({ ...form, type: v || "email" })}
                disabled={busy}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="email">邮箱</SelectItem>
                  <SelectItem value="domain">域名</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>值 *</Label>
              <Input
                value={form.value}
                onChange={(e) => setForm({ ...form, value: e.target.value })}
                disabled={busy}
                placeholder={
                  form.type === "email"
                    ? "spam@example.com"
                    : "@spam-domain.com"
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleAdd();
                }}
              />
            </div>
            <div>
              <Label>原因（可选）</Label>
              <Input
                value={form.reason}
                onChange={(e) => setForm({ ...form, reason: e.target.value })}
                disabled={busy}
                placeholder="添加原因"
              />
            </div>
            <Button onClick={handleAdd} className="w-full" size="sm" disabled={busy}>
              {busy ? "处理中..." : "添加"}
            </Button>

            <div className="border-t pt-4">
              <Label className="mb-2 block">批量添加</Label>
              <Textarea
                value={batchValue}
                onChange={(e) => setBatchValue(e.target.value)}
                disabled={busy}
                placeholder="每行一个邮箱或域名..."
                className="min-h-[80px]"
              />
              <div className="mt-2">
                <Label>批量类型</Label>
                <Select value={batchType} onValueChange={(v) => v && setBatchType(v)} disabled={busy}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="email">邮箱</SelectItem>
                    <SelectItem value="domain">域名</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Button
                onClick={handleBatchAdd}
                className="w-full mt-2"
                size="sm"
                variant="outline"
                disabled={!batchValue.trim() || busy}
              >
                {busy ? "批量处理中..." : "批量添加"}
              </Button>
              {batchRunning && (
                <Button type="button" variant="ghost" size="sm" className="w-full mt-1" onClick={() => { stopBatch.current = true; }}>
                  停止后续添加
                </Button>
              )}
              {batchOutcome && (
                <div role="status" className="mt-2 space-y-1 break-words text-xs text-muted-foreground">
                  <p>{batchOutcome}</p>
                  {batchDetails.map((item, index) => <p key={`${item.value}-${index}`}>{item.status}: {item.value}</p>)}
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {/* List */}
        <Card className="col-span-2">
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <Shield className="h-4 w-4" />
              黑名单列表 ({entries.length}条)
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {entries.length > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>类型</TableHead>
                    <TableHead>值</TableHead>
                    <TableHead>原因</TableHead>
                    <TableHead>添加时间</TableHead>
                    <TableHead className="w-[60px]">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {entries.map((entry) => (
                    <TableRow key={entry.id}>
                      <TableCell>{getTypeBadge(entry.type)}</TableCell>
                      <TableCell className="font-mono text-sm">
                        {entry.value}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {entry.reason || "-"}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {new Date(entry.createdAt).toLocaleString("zh-CN")}
                      </TableCell>
                      <TableCell>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setDeleteId(entry.id)}
                          disabled={busy}
                        >
                          <Trash2 className="h-3 w-3 text-destructive" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <div className="py-16 text-center text-muted-foreground">
                黑名单为空
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Delete Alert */}
      <AlertDialog open={!!deleteId} onOpenChange={(v) => { if (!v) setDeleteId(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认移除</AlertDialogTitle>
            <AlertDialogDescription>
              确定要从黑名单中移除此项吗？
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete} disabled={busy}>{busy ? "处理中..." : "确认移除"}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Clear All Alert */}
      <AlertDialog open={showClearAlert} onOpenChange={(open) => { if (!busy) setShowClearAlert(open); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认逐项移除黑名单</AlertDialogTitle>
            <AlertDialogDescription>
              将按当前列表逐项移除，并显示成功、失败或结果未知的条目；失败或未知项不会从列表中假装清除。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
            {clearOutcome && (
              <div role="status" className="w-full space-y-1 break-words text-xs text-muted-foreground">
                <p>{clearOutcome}</p>
                {clearDetails.map((item, index) => <p key={`${item.value}-${index}`}>{item.status}: {item.value}</p>)}
              </div>
            )}
            <AlertDialogAction onClick={handleClearAll} disabled={busy}>
              {busy ? "逐项处理中..." : "确认逐项移除"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
