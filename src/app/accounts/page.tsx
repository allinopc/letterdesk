"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, LoaderCircle, Pencil, PlugZap, Plus, RefreshCw, Search, Server, Square, SquareCheck, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { nextShanghaiMidnight } from "@/lib/account-usage";
import { accountIntervalMsToSeconds } from "@/lib/account-interval";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { AccountBatchDialog } from "@/components/account-batch-dialog";
import { AccountEditor } from "@/components/account-editor";
import { AccountCheckSettings, readAccountCheckSettings, DEFAULT_CHECK_SETTINGS, type AccountCheckSettingsValue } from "@/components/account-check-settings";
import { AccountGroupManager, type AccountGroup } from "@/components/account-group-manager";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SMTP_PROVIDERS } from "@/lib/smtp-providers";
import { AccountProxyDialog } from "@/components/account-proxy-dialog";
import { AccountBulkSettings } from "@/components/account-bulk-settings";
import type { BulkAccountPatch } from "@/lib/account-bulk-settings";
import { proxyLabel } from "@/components/account-proxy-fields";
import type { ProxyItem } from "@/components/proxy-selector";
import { AccountActivityTime, AccountCheckResult, accountCheckState, testAccountConnection, type Account, type ConnectionCheck } from "@/components/account-check-result";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";

type BusyAction = "test" | "toggle" | "delete" | "batch";
type BatchKind = "test" | "disable" | "enable" | "proxy";
type OperationResult = { id: string; name: string; status: "success" | "failed" | "unknown" | "skipped" | "stopped"; detail: string };
type Confirmation = { kind: "single-test"; id: string }
  | { kind: Exclude<BatchKind, "proxy">; ids: string[]; label: string }
  | { kind: "proxy"; ids: string[]; label: string; proxyId: string | null };
const RESULT_LABELS: Record<OperationResult["status"], string> = { success: "成功", failed: "失败", unknown: "未知", skipped: "已跳过", stopped: "已停止" };

export default function AccountsPage() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [query, setQuery] = useState("");
  const [enabledFilter, setEnabledFilter] = useState("all");
  const [checkFilter, setCheckFilter] = useState("all");
  const [hostFilter, setHostFilter] = useState("all");
  const [proxyFilter, setProxyFilter] = useState("all");
  const [groupFilter, setGroupFilter] = useState("all");
  const [providerFilter, setProviderFilter] = useState("all");
  const [groups, setGroups] = useState<AccountGroup[]>([]);
  const [groupError, setGroupError] = useState("");
  const [checkSettings, setCheckSettings] = useState<AccountCheckSettingsValue | null>(null);
  const [groupDialog, setGroupDialog] = useState<{ ids: string[]; hiddenCount: number } | null>(null);
  const [targetGroup, setTargetGroup] = useState("__unset__");
  const [groupSaving, setGroupSaving] = useState(false);
  const [bulkSettings, setBulkSettings] = useState<{ ids: string[]; hidden: number } | null>(null);
  const [groupAssignError, setGroupAssignError] = useState("");
  const [proxyDialog, setProxyDialog] = useState<{ ids: string[]; hiddenCount: number } | null>(null);
  const [proxyItems, setProxyItems] = useState<ProxyItem[]>([]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [editor, setEditor] = useState<{ account: Account | null } | null>(null);
  const [deleteAccount, setDeleteAccount] = useState<Account | null>(null);
  const [busy, setBusy] = useState<Record<string, BusyAction>>({});
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number; label: string } | null>(null);
  const [batchResults, setBatchResults] = useState<OperationResult[]>([]);
  const [batchStopped, setBatchStopped] = useState(false);
  const [batchCurrentId, setBatchCurrentId] = useState<string | null>(null);
  const locks = useRef(new Set<string>());
  const batchLock = useRef(false);
  const stopBatch = useRef(false);
  const requestVersion = useRef(0);
  const mounted = useRef(true);

  const fetchGroups = useCallback(async () => {
    try {
      const response = await fetch("/api/account-groups", { cache: "no-store", signal: AbortSignal.timeout(15000) });
      const data: unknown = response.ok ? await response.json() : null;
      if (!Array.isArray(data) || !data.every((group) => group && typeof group.id === "string" && typeof group.name === "string")) throw new Error();
      if (mounted.current) { setGroups(data); setGroupError(""); }
    } catch { if (mounted.current) setGroupError("账号分组加载失败，请刷新重试。"); }
  }, []);
  const fetchCheckSettings = useCallback(async () => {
    try { const response = await fetch("/api/accounts/check-settings", { cache: "no-store", signal: AbortSignal.timeout(15000) }); const value = response.ok ? readAccountCheckSettings(await response.json()) : null; if (value && mounted.current) setCheckSettings(value); } catch { /* Settings dialog exposes a retry. */ }
  }, []);
  const fetchProxyItems = useCallback(async () => {
    try {
      const response = await fetch("/api/proxies", { cache: "no-store", signal: AbortSignal.timeout(15000) });
      if (!response.ok) return;
      const data: unknown = await response.json();
      if (Array.isArray(data)) setProxyItems(data as ProxyItem[]);
    } catch { /* Account loading remains available while the optional proxy filter is offline. */ }
  }, []);
  const fetchAccounts = useCallback(async (signal?: AbortSignal) => {
    const version = ++requestVersion.current;
    setRefreshing(true);
    try {
      const response = await fetch("/api/accounts", { signal: signal ?? AbortSignal.timeout(15000), cache: "no-store" });
      if (!response.ok) throw new Error("accounts fetch failed");
      const data: unknown = await response.json();
      if (!Array.isArray(data)) throw new Error("invalid accounts response");
      if (mounted.current && !signal?.aborted && version === requestVersion.current) {
        setAccounts(data);
        const latestIds = new Set((data as Account[]).map((account) => account.id));
        setSelectedIds((current) => new Set([...current].filter((id) => latestIds.has(id))));
        setLoadError("");
      }
    } catch {
      if (mounted.current && !signal?.aborted && version === requestVersion.current) setLoadError("获取账号列表失败，当前信息可能不是最新。请刷新重试。");
    } finally {
      if (mounted.current && !signal?.aborted && version === requestVersion.current) { setLoading(false); setRefreshing(false); }
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    let refreshing = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      if (refreshing || controller.signal.aborted || locks.current.size || batchLock.current) return;
      refreshing = true;
      void fetchAccounts(controller.signal).finally(() => { refreshing = false; });
    };
    const scheduleMidnightRefresh = () => {
      if (timer) clearTimeout(timer);
      const now = new Date();
      timer = setTimeout(() => { refresh(); scheduleMidnightRefresh(); }, Math.max(50, Math.min(2147483647, nextShanghaiMidnight(now).getTime() - now.getTime() + 25)));
    };
    const handleVisibility = () => { if (document.visibilityState === "visible") refresh(); };
    void fetchAccounts(controller.signal); void fetchProxyItems(); void fetchGroups(); void fetchCheckSettings(); scheduleMidnightRefresh();
    window.addEventListener("focus", refresh); document.addEventListener("visibilitychange", handleVisibility);
    return () => { mounted.current = false; stopBatch.current = true; controller.abort(); if (timer) clearTimeout(timer); window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", handleVisibility); };
  }, [fetchAccounts, fetchProxyItems, fetchGroups, fetchCheckSettings]);
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => { if (batchLock.current || locks.current.size) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", guard); return () => window.removeEventListener("beforeunload", guard);
  }, []);
  function lock(id: string, action: BusyAction) {
    if (batchLock.current || locks.current.has(id)) return false;
    locks.current.add(id); setBusy((current) => ({ ...current, [id]: action })); return true;
  }
  function unlock(id: string) {
    locks.current.delete(id);
    if (mounted.current) setBusy((current) => { const next = { ...current }; delete next[id]; return next; });
  }
  async function runSingleTest(id: string) {
    if (batchLock.current || !lock(id, "test")) return;
    try {
      const outcome = await testAccountConnection(id);
      if (outcome.passed) toast.success(outcome.message);
      else if (outcome.check?.state === "failed") toast.error(outcome.autoDisabled ? `${outcome.message}账号已自动停用。` : outcome.message);
      else toast.warning(outcome.message);
      await fetchAccounts();
    } finally { unlock(id); }
  }
  async function updateAccount(account: Account, action: "toggle") {
    if (!lock(account.id, action)) return;
    try {
      const response = await fetch(`/api/accounts/${encodeURIComponent(account.id)}`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !account.enabled }), signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) { toast.error("启用状态更新失败，请刷新核对"); return; }
      toast.success(account.enabled ? "账号已禁用" : "账号已启用");
      await fetchAccounts();
    } catch { toast.error("网络异常，暂不能确认操作结果。请刷新列表核对。"); }
    finally { unlock(account.id); }
  }
  async function handleDelete() {
    const account = deleteAccount;
    if (!account || !lock(account.id, "delete")) return;
    try {
      const response = await fetch(`/api/accounts/${encodeURIComponent(account.id)}`, { method: "DELETE", signal: AbortSignal.timeout(15000) });
      if (!response.ok) { toast.error("删除失败，账号仍保留。请稍后重试。"); return; }
      setAccounts((current) => current.filter((item) => item.id !== account.id)); setSelectedIds((current) => { const next = new Set(current); next.delete(account.id); return next; });
      setDeleteAccount(null); toast.success("账号已删除");
      await fetchAccounts();
    } catch { toast.error("网络异常，暂不能确认删除结果。请刷新列表核对。"); }
    finally { unlock(account.id); }
  }
  async function handleSaved(saved: Account | null, autoCheck: boolean) {
    if (saved) setAccounts((current) => [saved, ...current.filter((item) => item.id !== saved.id)]);
    if (autoCheck && saved) await runSingleTest(saved.id); else await fetchAccounts();
  }

  const normalizedQuery = query.trim().toLocaleLowerCase();
  const hosts = useMemo(() => [...new Set(accounts.map((account) => account.host.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [accounts]);
  const filtered = useMemo(() => accounts.filter((account) => {
    const matchesQuery = !normalizedQuery || [account.name, account.email, account.host, account.authUser, account.proxy?.host ?? "", account.proxy?.username ?? ""].some((value) => value.toLocaleLowerCase().includes(normalizedQuery));
    const matchesProxy = proxyFilter === "all" || (proxyFilter === "none"
      ? !account.proxyId && !account.proxy
      : proxyFilter === "legacy" ? !account.proxyId && !!account.proxy : account.proxyId === proxyFilter);
    return matchesQuery && (enabledFilter === "all" || account.enabled === (enabledFilter === "enabled"))
      && (checkFilter === "all" || accountCheckState(account) === checkFilter)
      && (hostFilter === "all" || account.host === hostFilter) && matchesProxy
      && (groupFilter === "all" || (groupFilter === "none" ? !account.groupId : account.groupId === groupFilter))
      && (providerFilter === "all" || (providerFilter === "custom" ? !account.provider : account.provider?.id === providerFilter));
  }), [accounts, normalizedQuery, enabledFilter, checkFilter, hostFilter, proxyFilter, groupFilter, providerFilter]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pageAccounts = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const pageIds = pageAccounts.map((account) => account.id);
  const pageSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.has(id));
  const selectedOnPage = pageIds.filter(id => selectedIds.has(id)).length;
  const selectedMatching = filtered.filter(account => selectedIds.has(account.id)).length;
  const selectedHidden = selectedIds.size - selectedMatching;
  const selectedAccounts = useMemo(() => accounts.filter((account) => selectedIds.has(account.id)), [accounts, selectedIds]);
  const selectedPassed = selectedAccounts.filter((account) => !account.enabled && accountCheckState(account) === "passed").length;
  const enabledCount = accounts.filter((account) => account.enabled).length;
  const passedCount = accounts.filter((account) => accountCheckState(account) === "passed").length;
  const pendingCount = accounts.filter((account) => ["none", "stale", "unknown"].includes(accountCheckState(account))).length;
  const proxyCount = accounts.filter((account) => account.proxyId || account.proxy).length;
  const hasFilters = !!query || enabledFilter !== "all" || checkFilter !== "all" || hostFilter !== "all" || proxyFilter !== "all" || groupFilter !== "all" || providerFilter !== "all";
  const selectClass = "h-10 w-full min-w-0 rounded-sm border border-input bg-card px-3 text-sm";
  function toggleSelection(id: string) {
    setSelectedIds((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }
  function togglePageSelection() {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (pageSelected) pageIds.forEach((id) => next.delete(id)); else pageIds.forEach((id) => next.add(id));
      return next;
    });
  }
  function requestBatch(kind: Exclude<BatchKind, "proxy">, ids: string[], label: string) {
    if (!ids.length || batchLock.current || locks.current.size) return;
    setConfirmation({ kind, ids: [...ids], label });
  }
  function requestSingleTest(id: string) {
    if (!batchLock.current && !locks.current.size) setConfirmation({ kind: "single-test", id });
  }
  async function runBatch(confirmationValue: Extract<Confirmation, { kind: BatchKind }>) {
    if (batchLock.current || locks.current.size) return;
    batchLock.current = true;
    setBatchRunning(true); setBatchStopped(false); stopBatch.current = false;
    const currentById = new Map(accounts.map((account) => [account.id, account]));
    const acquired = new Set<string>();
    const results: OperationResult[] = [];
    for (const id of confirmationValue.ids) {
      if (!locks.current.has(id)) { locks.current.add(id); acquired.add(id); }
    }
    setBusy((current) => {
      const next = { ...current };
      acquired.forEach((id) => { next[id] = "batch"; });
      return next;
    });
    setBatchProgress({ done: 0, total: confirmationValue.ids.length, label: confirmationValue.label });
    setBatchCurrentId(null);
    setBatchResults([]);
    const successIds = new Set<string>();
    try {
      for (const [index, id] of confirmationValue.ids.entries()) {
        if (!mounted.current) break;
        const account = currentById.get(id);
        let result: OperationResult;
        if (stopBatch.current) {
          result = { id, name: account?.name ?? "已移除账号", status: "stopped", detail: "用户停止后续操作。" };
        } else if (!account || !acquired.has(id)) {
          result = { id, name: account?.name ?? "已移除账号", status: "skipped", detail: !account ? "账号已不存在。" : "账号正有其它操作，未重复处理。" };
        } else if (confirmationValue.kind === "test") {
          setBatchCurrentId(id);
          const outcome = await testAccountConnection(id);
          await fetchAccounts();
          if (!outcome.started) result = { id, name: account.name, status: "skipped", detail: outcome.message };
          else if (outcome.passed) { result = { id, name: account.name, status: "success", detail: outcome.message }; successIds.add(id); }
          else if (outcome.check?.state === "failed") result = { id, name: account.name, status: "failed", detail: outcome.message };
          else result = { id, name: account.name, status: "unknown", detail: outcome.message };
        } else if (confirmationValue.kind === "proxy") {
          setBatchCurrentId(id);
          try {
            const response = await fetch(`/api/accounts/${encodeURIComponent(id)}`, {
              method: "PUT", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ proxyId: confirmationValue.proxyId }), signal: AbortSignal.timeout(15000),
            });
            if (response.ok) {
              result = { id, name: account.name, status: "success", detail: confirmationValue.proxyId ? "已绑定代理库条目，连接配置需重新检测。" : "已解除代理库绑定，改为直连；请重新检测。" };
              successIds.add(id);
            } else if (response.status === 409) result = { id, name: account.name, status: "skipped", detail: "账号正忙，未修改代理配置。" };
            else result = { id, name: account.name, status: "failed", detail: `代理保存失败（HTTP ${response.status}），请核对配置后重试。` };
          } catch { result = { id, name: account.name, status: "unknown", detail: "网络中断，代理保存结果未知；请刷新核对，当前选择保留。" }; }
        } else {
          setBatchCurrentId(id);
          const shouldEnable = confirmationValue.kind === "enable";
          if (shouldEnable && (account.enabled || accountCheckState(account) !== "passed")) {
            result = { id, name: account.name, status: "skipped", detail: account.enabled ? "账号已启用，无需批量启用。" : "当前配置尚未检测通过，已跳过。" };
          } else if (!shouldEnable && !account.enabled) {
            result = { id, name: account.name, status: "skipped", detail: "账号已禁用，无需重复停用。" };
          } else {
            try {
              const response = await fetch(`/api/accounts/${encodeURIComponent(id)}`, {
                method: "PUT", headers: { "Content-Type": "application/json" },
                body: JSON.stringify(shouldEnable ? { enabled: true, requirePassedCheck: true } : { enabled: false }),
                signal: AbortSignal.timeout(15000),
              });
              if (response.ok) { result = { id, name: account.name, status: "success", detail: shouldEnable ? "账号已启用。" : "账号已停用。" }; successIds.add(id); }
              else if (response.status === 409) result = { id, name: account.name, status: "skipped", detail: shouldEnable ? "账号检测状态已变化或账号正忙，服务端未执行。" : "账号正忙，服务端未执行。" };
              else result = { id, name: account.name, status: "failed", detail: `请求失败（HTTP ${response.status}），账号状态请刷新确认。` };
            } catch { result = { id, name: account.name, status: "unknown", detail: "网络中断，操作结果未知；请刷新列表核对。" }; }
          }
        }
        setBatchCurrentId(null);
        results.push(result);
        setBatchResults([...results]);
        setBatchProgress({ done: index + 1, total: confirmationValue.ids.length, label: confirmationValue.label });
      }
      if (successIds.size) setSelectedIds((current) => { const next = new Set(current); successIds.forEach((id) => next.delete(id)); return next; });
      if (confirmationValue.kind !== "test") {
        await fetchAccounts();
        if (confirmationValue.kind === "proxy") await fetchProxyItems();
      }
      const counts = results.reduce((acc, item) => ({ ...acc, [item.status]: acc[item.status] + 1 }), { success: 0, failed: 0, unknown: 0, skipped: 0, stopped: 0 });
      const summary = `批量处理结束：成功 ${counts.success}，失败 ${counts.failed}，未知 ${counts.unknown}，跳过 ${counts.skipped}，未处理 ${counts.stopped}${confirmationValue.kind === "proxy" ? "。未自动检测，请按代理筛选后批量检测。" : ""}`;
      if (mounted.current) { if (counts.failed || counts.unknown) toast.warning(summary); else toast.info(summary); }
    } finally {
      acquired.forEach((id) => locks.current.delete(id));
      if (mounted.current) setBusy((current) => { const next = { ...current }; acquired.forEach((id) => delete next[id]); return next; });
      const wasStopped = stopBatch.current;
      batchLock.current = false; stopBatch.current = false;
      if (mounted.current) { setBatchRunning(false); setBatchStopped(wasStopped); setBatchCurrentId(null); }
    }
  }
  async function confirmAction() {
    const current = confirmation;
    if (!current) return;
    setConfirmation(null);
    if (current.kind === "single-test") await runSingleTest(current.id);
    else await runBatch(current);
  }
  async function assignGroup() {
    if (!groupDialog || targetGroup === "__unset__" || batchLock.current || locks.current.size) return;
    const target = { ids: [...groupDialog.ids], groupId: targetGroup || null };
    batchLock.current = true; setGroupSaving(true); setGroupAssignError("");
    try {
      const response = await fetch("/api/accounts/group", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(target), signal: AbortSignal.timeout(30000) });
      const data: unknown = response.ok ? await response.json() : null;
      const results = data && typeof data === "object" && "results" in data ? (data as { results: { id: string; status: string; message?: string }[] }).results : null;
      if (!Array.isArray(results) || results.length !== target.ids.length || new Set(results.map((item) => item.id)).size !== target.ids.length || !results.every((item) => target.ids.includes(item.id) && ["success", "failed"].includes(item.status))) throw new Error();
      const successful = new Set(results.filter((item) => item.status === "success").map((item) => item.id));
      setSelectedIds((current) => new Set([...current].filter((id) => !successful.has(id))));
      setBatchProgress({ done: results.length, total: results.length, label: `分配分组：${groups.find((group) => group.id === target.groupId)?.name ?? "未分组"}` });
      setBatchResults(results.map((item) => ({ id: item.id, name: accounts.find((account) => account.id === item.id)?.name ?? "账号", status: item.status as "success" | "failed", detail: item.status === "success" ? "分组已更新。" : "分组未更新，请刷新核对后重试。" })));
      setGroupDialog(null); await Promise.all([fetchAccounts(), fetchGroups()]);
      if (successful.size === results.length) toast.success(`已更新 ${successful.size} 个账号分组`); else toast.warning(`成功 ${successful.size}，失败 ${results.length - successful.size}；失败账号保持选中。`);
    } catch { setGroupAssignError("分组分配未完成，选择已保留。请刷新核对后重试。"); } finally { batchLock.current = false; setGroupSaving(false); }
  }
  async function saveBulkSettings(patch: BulkAccountPatch) {
    if (!bulkSettings || batchLock.current || locks.current.size) throw new Error("账号正在处理其他操作，请稍后重试");
    const ids = [...bulkSettings.ids]; batchLock.current = true; setGroupSaving(true);
    try {
      const response = await fetch("/api/accounts/bulk-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids, patch }), signal: AbortSignal.timeout(60000) });
      const value = await response.json();
      if (!response.ok) throw new Error(typeof value.error === "string" ? value.error : "批量设置未完成");
      const results: { id: string; status: string; message: string }[] = value.results;
      if (!Array.isArray(results) || results.length !== ids.length || !results.every((row, index) => row.id === ids[index] && ["success", "unchanged", "failed", "unknown"].includes(row.status))) throw new Error("结果响应异常，请刷新核对后重试");
      const succeeded = new Set(results.filter(row => ["success", "unchanged"].includes(row.status)).map(row => row.id));
      setSelectedIds(current => new Set([...current].filter(id => !succeeded.has(id))));
      setBatchResults(results.map(row => ({ id: row.id, name: accounts.find(account => account.id === row.id)?.name ?? "账号", status: row.status === "unchanged" ? "skipped" : row.status as "success" | "failed" | "unknown", detail: row.message })));
      setBatchProgress({ done: results.length, total: ids.length, label: "批量修改账号参数" });
      setBulkSettings(null); await fetchAccounts();
      toast.info(`参数更新：成功 ${results.filter(row => row.status === "success").length}，不变 ${results.filter(row => row.status === "unchanged").length}，失败或未知 ${results.length - succeeded.size}；未成功账号保持选择。`);
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : "网络中断，结果未知"}。选择已保留，请刷新核对参数后决定是否重试。`);
    } finally { batchLock.current = false; setGroupSaving(false); }
  }
  function stopCurrentBatch() {
    if (!batchLock.current) return;
    stopBatch.current = true; setBatchStopped(true);
  }

  return <div className="min-w-0 space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="space-y-2"><h1 className="text-2xl font-bold">发件账号</h1><p className="max-w-3xl text-sm text-muted-foreground">按平台和分组管理 SMTP 账号。检测只验证连接与认证，不发送邮件；明确失败自动停用，未知结果保持状态。自动启用及定期检测可在检测设置中调整。</p></div>
      <div className="flex flex-wrap items-center gap-2"><Button variant="outline" disabled={refreshing || Object.keys(busy).length > 0 || batchRunning} onClick={() => void fetchAccounts()}><RefreshCw aria-hidden="true" className={refreshing ? "animate-spin" : ""} />刷新</Button><AccountCheckSettings value={checkSettings} onChanged={setCheckSettings} disabled={batchRunning || groupSaving} /><AccountGroupManager groups={groups} onChanged={() => { void fetchGroups(); void fetchAccounts(); }} disabled={batchRunning || groupSaving || !!groupError} /><AccountBatchDialog disabled={batchRunning || groupSaving || !checkSettings || !!groupError} groups={groups} checkSettings={checkSettings ?? DEFAULT_CHECK_SETTINGS} onImported={() => { void fetchAccounts(); void fetchGroups(); }} /><Button disabled={batchRunning || groupSaving || !checkSettings || !!groupError} onClick={() => setEditor({ account: null })}><Plus aria-hidden="true" />添加账号</Button></div>
    </div>
    {!checkSettings && !loading && <p className="text-xs text-muted-foreground" role="status">检测设置尚未读取，请打开“检测设置”重试后再添加或编辑账号。</p>}
    {!loading && <p className="text-sm text-muted-foreground" role="status">共 <span className="font-medium tabular-nums text-foreground">{accounts.length}</span> 个账号 · 已启用 {enabledCount} · 检测通过 {passedCount} · 待检测 / 待确认 {pendingCount} · 已配置代理 {proxyCount} / 未配置 {accounts.length - proxyCount}</p>}
    <div className="grid min-w-0 gap-3 rounded-lg border bg-card p-3 sm:grid-cols-2 xl:grid-cols-4">
      <div className="min-w-0 space-y-2 sm:col-span-2"><Label htmlFor="account-search">搜索账号</Label><div className="relative"><Search aria-hidden="true" className="pointer-events-none absolute left-3 top-3 size-4 text-muted-foreground" /><Input id="account-search" className="pl-10" value={query} onChange={(event) => { setPage(1); setQuery(event.target.value); }} placeholder="名称、邮箱、SMTP / 代理地址或用户名" /></div></div>
      <div className="space-y-2"><Label htmlFor="account-enabled-filter">启用状态</Label><select id="account-enabled-filter" className={selectClass} value={enabledFilter} onChange={(event) => { setPage(1); setEnabledFilter(event.target.value); }}><option value="all">全部状态</option><option value="enabled">已启用</option><option value="disabled">已禁用</option></select></div>
      <div className="space-y-2"><Label htmlFor="account-check-filter">检测状态</Label><select id="account-check-filter" className={selectClass} value={checkFilter} onChange={(event) => { setPage(1); setCheckFilter(event.target.value); }}><option value="all">全部检测状态</option>{([ ["none", "未检测"], ["passed", "检测通过"], ["failed", "检测失败"], ["unknown", "结果未知"], ["stale", "配置已变更"] ] as [ConnectionCheck["state"], string][]).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></div>
      <div className="space-y-2"><Label htmlFor="account-group-filter">账号分组</Label><select id="account-group-filter" className={selectClass} value={groupFilter} onChange={(event) => { setPage(1); setGroupFilter(event.target.value); }}><option value="all">全部分组</option><option value="none">未分组</option>{groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select></div>
      <div className="space-y-2"><Label htmlFor="account-provider-filter">邮箱平台</Label><select id="account-provider-filter" className={selectClass} value={providerFilter} onChange={(event) => { setPage(1); setProviderFilter(event.target.value); }}><option value="all">全部平台</option><option value="custom">自定义 / 未识别</option>{SMTP_PROVIDERS.map((provider) => <option key={provider.id} value={provider.id}>{provider.label}</option>)}</select></div>
      <div className="space-y-2"><Label htmlFor="account-host-filter">SMTP 主机</Label><select id="account-host-filter" className={selectClass} value={hostFilter} onChange={(event) => { setPage(1); setHostFilter(event.target.value); }}><option value="all">全部 SMTP 主机</option>{hosts.map((host) => <option key={host} value={host}>{host}</option>)}</select></div>
      <div className="space-y-2"><Label htmlFor="account-proxy-filter">发信代理</Label><select id="account-proxy-filter" className={selectClass} value={proxyFilter} onChange={(event) => { setPage(1); setProxyFilter(event.target.value); }}><option value="all">全部代理配置</option><option value="none">未配置代理（直连）</option>{proxyItems.map((proxy) => <option key={proxy.id} value={proxy.id}>{proxy.name} · {proxy.protocol.toUpperCase()} {proxy.host}:{proxy.port}</option>)}{accounts.some((account) => account.proxy && !account.proxyId) && <option value="legacy">旧版未纳管代理</option>}</select></div>
    </div>
    {groupError && <p role="alert" className="text-sm text-destructive">{groupError} <Button size="sm" variant="ghost" onClick={() => void fetchGroups()}>重新读取分组</Button></p>}
    {loadError && <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md bg-destructive/10 p-4 text-sm text-destructive"><span className="flex-1">{loadError}</span><Button variant="outline" disabled={refreshing} onClick={() => void fetchAccounts()}>重新加载</Button></div>}

    <Card className="min-w-0"><CardContent className="space-y-3 p-3 sm:p-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-sm"><span className="font-medium">匹配 {filtered.length} / 总计 {accounts.length}</span><span className="text-muted-foreground">第 {currentPage} / {pageCount} 页 · 时间为北京时间</span><span aria-live="polite" className="rounded-full bg-muted px-2 py-1 text-xs">已选 {selectedIds.size} · 本页 {selectedOnPage} · 当前匹配 {selectedMatching} · 筛选外隐藏 {selectedHidden}</span>{selectedIds.size > 0 && <Button size="sm" variant="ghost" disabled={batchRunning} onClick={() => setSelectedIds(new Set())}><X aria-hidden="true" />清空已选</Button>}</div>
        <div className="flex flex-wrap items-center gap-2"><Label className="text-xs" htmlFor="account-page-size">每页</Label><select id="account-page-size" className="h-9 rounded-sm border border-input bg-card px-2 text-sm" value={pageSize} onChange={(event) => { setPage(1); setPageSize(Number(event.target.value)); }}><option value={25}>25</option><option value={50}>50</option><option value={100}>100</option></select><Button size="sm" variant="outline" disabled={!filtered.length || batchRunning} onClick={() => setSelectedIds((current) => new Set([...current, ...filtered.map((account) => account.id)]))}>选择全部匹配</Button></div>
      </div>
      <div className="flex min-w-0 flex-wrap gap-2 border-y py-3">
        <Button size="sm" disabled={!selectedIds.size || batchRunning} onClick={() => requestBatch("test", [...selectedIds], `检测所选 ${selectedIds.size} 个账号`)}><PlugZap aria-hidden="true" />检测所选</Button>
        <Button size="sm" variant="outline" disabled={!filtered.length || batchRunning} onClick={() => requestBatch("test", filtered.map((account) => account.id), `检测全部匹配 ${filtered.length} 个账号`)}><Search aria-hidden="true" />检测全部匹配</Button>
        <Button size="sm" variant="outline" disabled={!selectedIds.size || batchRunning} onClick={() => requestBatch("disable", [...selectedIds], `停用所选 ${selectedIds.size} 个账号`)}>批量停用所选</Button>
        <Button size="sm" variant="outline" disabled={!selectedPassed || batchRunning} onClick={() => requestBatch("enable", selectedAccounts.filter((account) => !account.enabled && accountCheckState(account) === "passed").map((account) => account.id), `启用检测通过的所选账号（${selectedPassed} 个）`)}>启用所选检测通过账号（{selectedPassed}）</Button>
        <Button size="sm" variant="outline" disabled={!selectedIds.size || batchRunning || Object.keys(busy).length > 0} onClick={() => { if (!batchLock.current && !locks.current.size) setProxyDialog({ ids: [...selectedIds], hiddenCount: selectedHidden }); }}>批量分配代理</Button>
        <Button size="sm" variant="outline" disabled={!selectedIds.size || batchRunning || groupSaving || !!groupError || Object.keys(busy).length > 0} onClick={() => { setTargetGroup("__unset__"); setGroupAssignError(""); setGroupDialog({ ids: [...selectedIds], hiddenCount: selectedHidden }); }}>批量分组</Button>
        <Button size="sm" variant="outline" disabled={!selectedIds.size || batchRunning || groupSaving || Object.keys(busy).length > 0} onClick={() => { if (!batchLock.current && !locks.current.size) setBulkSettings({ ids: [...selectedIds], hidden: selectedHidden }); }}>批量修改参数</Button>
        <Button size="sm" variant="ghost" disabled={!pageIds.length || batchRunning} onClick={togglePageSelection}>{pageSelected ? <SquareCheck aria-hidden="true" /> : <Square aria-hidden="true" />}{pageSelected ? "取消选择本页" : "选择本页"}</Button>
        {batchRunning && <Button size="sm" variant="destructive" disabled={batchStopped} onClick={stopCurrentBatch}>{batchStopped ? "等待当前结果…" : "停止后续"}</Button>}
      </div>
      {batchProgress && <div className="space-y-2 rounded-md bg-muted/60 p-3" role="status" aria-live="polite"><div className="flex flex-wrap items-center justify-between gap-2 text-sm"><span className="font-medium">{batchRunning ? <LoaderCircle aria-hidden="true" className="mr-2 inline size-4 animate-spin" /> : batchStopped ? <Check aria-hidden="true" className="mr-2 inline size-4" /> : null}{batchProgress.label}</span><span className="tabular-nums">{batchProgress.done} / {batchProgress.total}{!batchRunning ? " · 已结束" : batchStopped ? " · 已请求停止，等待当前结果" : ""}</span></div><progress className="h-2 w-full accent-primary" max={batchProgress.total} value={batchProgress.done} /><div className="max-h-48 space-y-1 overflow-y-auto" aria-label="逐账号操作结果">{batchResults.map((result) => <div key={`${result.id}-${result.status}`} className="flex min-w-0 items-start gap-2 text-xs"><span className="w-12 shrink-0">{RESULT_LABELS[result.status]}</span><span className="min-w-0 flex-1 truncate" title={`${result.name} · ${result.detail}`}>{result.name} · {result.detail.slice(0, 160)}</span></div>)}</div></div>}
      {loading ? <div role="status" aria-label="正在加载发件账号" className="h-40 animate-pulse rounded-md bg-muted" /> : filtered.length ? <>
        <p className="text-xs text-muted-foreground xl:hidden">表格可左右滑动，查看最近活动与账号操作。</p>
        <div className="max-w-full overflow-x-auto overscroll-x-contain rounded-md border">
          <table className="w-full min-w-[1180px] table-fixed text-left text-sm">
            <thead className="bg-muted/60 text-xs text-muted-foreground"><tr><th scope="col" className="w-10 px-3 py-3"><input aria-label="选择当前页账号" aria-checked={selectedOnPage > 0 && !pageSelected ? "mixed" : pageSelected} ref={(element) => { if (element) element.indeterminate = selectedOnPage > 0 && !pageSelected; }} type="checkbox" checked={pageSelected} disabled={batchRunning} onChange={togglePageSelection} /></th><th scope="col" className="w-[180px] px-3 py-3">账号</th><th scope="col" className="w-[200px] px-3 py-3">SMTP / 认证</th><th scope="col" className="w-[148px] px-3 py-3">额度 / 参数</th><th scope="col" className="w-[148px] px-3 py-3">连接检测</th><th scope="col" className="w-[200px] px-3 py-3">最近活动<span className="mt-1 block font-normal">北京时间（UTC+8）</span></th><th scope="col" className="w-[112px] px-3 py-3">启用</th><th scope="col" className="w-[152px] px-3 py-3">操作</th></tr></thead>
            <tbody className="divide-y">
              {pageAccounts.map((account) => <tr key={account.id} className="align-top hover:bg-muted/30">
                <td className="px-3 py-3"><input type="checkbox" aria-label={`选择 ${account.name}`} checked={selectedIds.has(account.id)} disabled={batchRunning} onChange={() => toggleSelection(account.id)} /></td>
                <td className="min-w-0 px-3 py-3"><p className="break-words font-medium">{account.name}</p><p className="mt-1 break-all text-xs text-muted-foreground">{account.email}</p><p className="mt-1 text-xs text-muted-foreground">{account.provider?.label ?? "自定义 SMTP"} · {account.group?.name ?? groups.find((group) => group.id === account.groupId)?.name ?? "未分组"}</p>{account.replyTo && <p className="mt-1 break-all text-xs text-muted-foreground">回复：{account.replyTo}</p>}</td>
                <td className="min-w-0 px-3 py-3"><p className="break-all font-medium">{account.host}:{account.port}</p><p className="mt-1 text-xs text-muted-foreground">{account.secure ? "SSL/TLS" : "STARTTLS"} · {account.authUser}</p><p className="mt-1 text-xs text-muted-foreground">{account.hasAuthPass ? "密码已配置" : "未配置密码"}</p><p className={`mt-2 break-all text-xs ${account.proxyId && account.proxyEnabled === false ? "font-medium text-destructive" : "text-muted-foreground"}`} title="代理地址为配置出口，未验证公网出口 IP">出口：{account.proxyId ? `${account.proxyName ?? proxyItems.find((item) => item.id === account.proxyId)?.name ?? "代理库"} · ${account.proxy ? proxyLabel(account.proxy) : "地址待加载"}${account.proxyEnabled === false ? " · 代理已停用" : ""}` : proxyLabel(account.proxy)}</p></td>
                <td className="px-3 py-3 text-xs"><p className="tabular-nums">今日 {account.todaySent} / {account.dailyLimit}</p><p className="mt-1 text-muted-foreground">每小时 {account.hourlyLimit} · 间隔 {accountIntervalMsToSeconds(account.sendInterval)} 秒</p><p className="mt-1 text-muted-foreground">权重 {account.weight}</p></td>
                <td className="min-w-0 px-3 py-3"><AccountCheckResult check={account.connectionCheck} busy={busy[account.id] === "test" || (batchRunning && batchCurrentId === account.id && batchProgress?.label.startsWith("检测"))} compact showTime={false} /></td>
                <td className="px-3 py-3 text-xs"><dl className="space-y-3"><div><dt className="text-muted-foreground">上次可用性检测</dt><dd className="mt-1"><AccountActivityTime value={account.connectionCheck?.checkedAt} empty="暂无检测记录" /></dd></div><div title="取发送账本最近一次成功时间（含归档）；成功表示SMTP服务器已接受，不保证最终送达。"><dt className="text-muted-foreground">上次发件成功</dt><dd className="mt-1"><AccountActivityTime value={account.lastSuccessfulSendAt} empty="暂无成功记录" /></dd></div></dl></td>
                <td className="px-3 py-3"><div className="flex items-center gap-2"><Switch aria-label={`${account.enabled ? "禁用" : "启用"}账号 ${account.name}`} checked={account.enabled} disabled={!!busy[account.id] || batchRunning} onCheckedChange={() => void updateAccount(account, "toggle")} /><Badge variant={account.enabled ? "default" : "secondary"}>{account.enabled ? "启用" : "停用"}</Badge></div></td>
                <td className="px-3 py-3"><div className="flex flex-wrap gap-1"><Button variant="outline" size="sm" disabled={!!busy[account.id] || batchRunning} title="检测失败会自动停用账号" onClick={() => requestSingleTest(account.id)}>{busy[account.id] === "test" || (batchRunning && batchCurrentId === account.id && batchProgress?.label.startsWith("检测")) ? <LoaderCircle aria-hidden="true" className="animate-spin" /> : <PlugZap aria-hidden="true" />}检测</Button><Button variant="ghost" size="sm" disabled={!!busy[account.id] || batchRunning || groupSaving || !checkSettings || !!groupError} onClick={() => setEditor({ account })}><Pencil aria-hidden="true" />编辑</Button><Button variant="ghost" size="sm" className="text-destructive" disabled={!!busy[account.id] || batchRunning} onClick={() => setDeleteAccount(account)}><Trash2 aria-hidden="true" />删除</Button></div></td>
              </tr>)}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-xs text-muted-foreground">显示 {(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, filtered.length)} / {filtered.length}</p><div className="flex gap-2"><Button size="sm" variant="outline" disabled={currentPage <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}><ChevronLeft aria-hidden="true" />上一页</Button><Button size="sm" variant="outline" disabled={currentPage >= pageCount} onClick={() => setPage((value) => Math.min(pageCount, value + 1))}>下一页<ChevronRight aria-hidden="true" /></Button></div></div>
      </> : !loadError && <div className="space-y-3 py-10 text-center"><Server aria-hidden="true" className="mx-auto size-6 text-muted-foreground" /><p>{hasFilters ? "没有符合筛选条件的账号" : "还没有发件账号"}</p><p className="text-sm text-muted-foreground">{hasFilters ? "调整关键词或筛选条件后再查看。" : "添加 SMTP 发件账号，或下载模板批量录入。"}</p>{hasFilters ? <Button variant="outline" onClick={() => { setQuery(""); setEnabledFilter("all"); setCheckFilter("all"); setHostFilter("all"); setProxyFilter("all"); setGroupFilter("all"); setProviderFilter("all"); }}>清除筛选</Button> : <Button disabled={!checkSettings || !!groupError} onClick={() => setEditor({ account: null })}><Plus aria-hidden="true" />添加第一个账号</Button>}</div>}
    </CardContent></Card>
    {bulkSettings && <AccountBulkSettings count={bulkSettings.ids.length} hidden={bulkSettings.hidden} onClose={() => { if (!batchLock.current) setBulkSettings(null); }} onSubmit={saveBulkSettings} />}
    {editor && <AccountEditor account={editor.account} groups={groups} checkSettings={checkSettings ?? DEFAULT_CHECK_SETTINGS} onClose={() => setEditor(null)} onSaved={handleSaved} />}
    {proxyDialog && <AccountProxyDialog ids={proxyDialog.ids} hiddenCount={proxyDialog.hiddenCount} onClose={() => setProxyDialog(null)} onAssign={(ids, proxyId) => { setProxyDialog(null); void runBatch({ kind: "proxy", ids, proxyId, label: `${proxyId ? `绑定代理 ${proxyItems.find((item) => item.id === proxyId)?.name ?? "代理"} 至` : "解除代理改为直连"}所选 ${ids.length} 个账号` }); }} />}
    <Dialog open={!!groupDialog} onOpenChange={(open) => { if (!open && !groupSaving) setGroupDialog(null); }}><DialogContent className="sm:max-w-lg"><DialogHeader><DialogTitle>批量分配账号分组</DialogTitle><DialogDescription>固定处理本次选中的 {groupDialog?.ids.length ?? 0} 个账号，其中筛选外隐藏 {groupDialog?.hiddenCount ?? 0} 个。只更改分组，不检测、不更改启用状态。</DialogDescription></DialogHeader><label className="space-y-2" htmlFor="account-target-group"><span className="text-sm">目标分组</span><select id="account-target-group" className={selectClass} value={targetGroup} disabled={groupSaving} onChange={(event) => setTargetGroup(event.target.value)}><option value="__unset__" disabled>请选择目标分组</option><option value="">未分组</option>{groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label>{groupAssignError && <p role="alert" className="text-sm text-destructive">{groupAssignError}</p>}<div className="flex justify-end gap-2"><Button variant="outline" disabled={groupSaving} onClick={() => setGroupDialog(null)}>取消</Button><Button disabled={groupSaving || targetGroup === "__unset__"} onClick={() => void assignGroup()}>{groupSaving ? "保存中…" : "确认分配"}</Button></div></DialogContent></Dialog>
    <AlertDialog open={!!confirmation} onOpenChange={(open) => { if (!open && !batchRunning) setConfirmation(null); }}><AlertDialogContent className="max-h-[90dvh] overflow-y-auto"><AlertDialogHeader><AlertDialogTitle>{confirmation?.kind === "single-test" ? "确认检测 SMTP 连接？" : confirmation?.kind === "test" ? `确认${confirmation.label}？` : confirmation ? `确认${confirmation.label}？` : "确认账号操作"}</AlertDialogTitle><AlertDialogDescription>{confirmation?.kind === "single-test" ? "将连接 SMTP 并验证认证，不会发送邮件。按检测设置，通过后可能自动启用并被已排队任务使用；明确失败自动停用，超时、未知结果或限流保持原状态。" : confirmation?.kind === "test" ? `目标范围：${confirmation.label}。操作按账号逐项串行执行，可停止后续账号；检测不会发送邮件。按检测设置，通过后可能自动启用并被已排队任务使用。明确检测失败且所测配置未变化时，服务端会自动停用该账号；超时、未知结果或 HTTP 429/409 未发起的请求不会自动停用。` : confirmation?.kind === "enable" ? `目标范围：${confirmation.label}。仅处理当前配置检测通过且尚未启用的所选账号，服务端会再次核验检测状态；其余账号将跳过。` : confirmation?.kind === "disable" ? `目标范围：${confirmation.label}。仅停用当前仍启用的所选账号；操作串行执行。` : ""}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>取消</AlertDialogCancel><Button disabled={batchRunning} onClick={() => void confirmAction()}>{confirmation?.kind === "single-test" ? "确认检测" : "确认执行"}</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>
    <AlertDialog open={!!deleteAccount} onOpenChange={(open) => { if (!open && deleteAccount && !busy[deleteAccount.id]) setDeleteAccount(null); }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>删除发件账号？</AlertDialogTitle><AlertDialogDescription>将删除 {deleteAccount?.name}（{deleteAccount?.email}）。此操作不可撤销，失败时会保留账号。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={!!deleteAccount && !!busy[deleteAccount.id]}>取消</AlertDialogCancel><Button variant="destructive" disabled={!!deleteAccount && !!busy[deleteAccount.id]} onClick={() => void handleDelete()}>{deleteAccount && busy[deleteAccount.id] === "delete" ? "正在删除…" : "确认删除"}</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </div>;
}
