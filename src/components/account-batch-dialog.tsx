"use client";

import { useEffect, useRef, useState } from "react";
import { FilePlus2, LoaderCircle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { testAccountConnection } from "@/components/account-check-result";
import { BATCH_FIELD_LABELS, BATCH_LIMITS, parseAccountBatchMatrix, parseAccountBatchText, type AccountBatchRow, type BatchParseResult } from "@/lib/account-batch-parser";
import { isValidEmail, prepareBatchRows, type AccountBatchDefaults, type PreparedBatchRow } from "@/lib/account-batch";

import { ACCOUNT_INTERVAL_ERROR, accountIntervalMsToSeconds, accountIntervalSecondsToMs } from "@/lib/account-interval";
import { SMTP_PROVIDERS, detectSmtpProvider } from "@/lib/smtp-providers";
import { DEFAULT_CHECK_SETTINGS, type AccountCheckSettingsValue } from "@/components/account-check-settings";
import type { AccountGroup } from "@/components/account-group-manager";

type Defaults = { host: string; port: number; secure: boolean; dailyLimit: number; hourlyLimit: number; sendIntervalSeconds: string; weight: number; enabled: boolean };
type BatchResult = { total: number; created: number; skipped: number; failed: number; results: { row: number; status: "created" | "skipped" | "invalid" | "failed"; email?: string; id?: string; message: string }[] };
type BatchCheck = { state: "pending" | "checking" | "passed" | "failed" | "unknown"; message: string };
const checkLabels = { pending: "未检测", checking: "检测中…", passed: "检测通过", failed: "检测失败", unknown: "结果未知" };
const initialDefaults: Defaults = { host: "", port: 465, secure: true, dailyLimit: 500, hourlyLimit: 50, sendIntervalSeconds: "3", weight: 1, enabled: false };
function payloadDefaults(defaults: Defaults, sharedConnection = false): AccountBatchDefaults | null {
  const { host, port, secure, sendIntervalSeconds, ...rest } = defaults;
  const sendInterval = accountIntervalSecondsToMs(sendIntervalSeconds);
  if (sendInterval === null) return null;
  return { ...rest, sendInterval, ...(sharedConnection ? { port, secure, ...(host.trim() ? { host: host.trim() } : {}) } : {}) };
}
function friendlyIssue(message: string) {
  return message.replace(/authPass|authUser|replyTo|dailyLimit|hourlyLimit|sendInterval|enabled|secure|weight|email|host|port|name|defaults/g, (field) => field === "defaults" ? "共用配置" : BATCH_FIELD_LABELS[field as keyof typeof BATCH_FIELD_LABELS]);
}
function duplicateRow(row: PreparedBatchRow) {
  return row.duplicate === true;
}
const statusLabels = { created: "已添加", skipped: "已跳过重复项", invalid: "配置不符合要求", failed: "未能添加，请检查后重试" };
function verifiedResult(value: unknown, total: number): BatchResult | null {
  if (!value || typeof value !== "object") return null;
  const data = value as BatchResult;
  if (data.total !== total || ![data.created, data.skipped, data.failed].every((n) => Number.isInteger(n) && n >= 0) || data.created + data.skipped + data.failed !== total || !Array.isArray(data.results) || data.results.length !== total) return null;
  const seen = new Set<number>();
  for (const item of data.results) {
    if (!item || !Number.isInteger(item.row) || item.row < 1 || item.row > total || seen.has(item.row) || !Object.hasOwn(statusLabels, item.status) || typeof item.message !== "string" || (item.email !== undefined && (typeof item.email !== "string" || !isValidEmail(item.email))) || (item.id !== undefined && typeof item.id !== "string")) return null;
    seen.add(item.row);
  }
  if (data.results.filter((item) => item.status === "created").length !== data.created || data.results.filter((item) => item.status === "skipped").length !== data.skipped || data.results.filter((item) => ["invalid", "failed"].includes(item.status)).length !== data.failed) return null;
  return data;
}

export function AccountBatchDialog({ onImported, groups = [], checkSettings = DEFAULT_CHECK_SETTINGS, disabled = false }: { onImported: () => void; groups?: AccountGroup[]; checkSettings?: AccountCheckSettingsValue; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"input" | "preview" | "result">("input");
  const [raw, setRaw] = useState("");
  const [sharedConnection, setSharedConnection] = useState(false);
  const [groupId, setGroupId] = useState("");
  const [rows, setRows] = useState<AccountBatchRow[]>([]);
  const [secretOverrides, setSecretOverrides] = useState<Record<number, string>>({});
  const effectiveRows = rows.map((row, index) => secretOverrides[index] ? { ...row, authPass: secretOverrides[index] } : row);
  const secrets = [...rows.map((row) => row.authPass), ...Object.values(secretOverrides)].filter((value): value is string => typeof value === "string" && value.length > 0);
  const [defaults, setDefaults] = useState<Defaults>({ ...initialDefaults });
  const [error, setError] = useState("");
  const [parsing, setParsing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [result, setResult] = useState<BatchResult | null>(null);
  const [autoCheck, setAutoCheck] = useState(checkSettings.checkAfterSave);
  const [checks, setChecks] = useState<Record<string, BatchCheck>>({});
  const [checking, setChecking] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const operation = useRef(0);
  const lastParsedRaw = useRef("");
  const submitLock = useRef(false);
  const checkLock = useRef(false);
  const stopChecks = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; stopChecks.current = true; };
  }, []);
  const dirty = !!raw || rows.length > 0 || Object.keys(secretOverrides).length > 0 || JSON.stringify(defaults) !== JSON.stringify(initialDefaults) || sharedConnection || !!groupId;
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => { if (dirty || submitLock.current || checkLock.current) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", guard); return () => window.removeEventListener("beforeunload", guard);
  }, [dirty]);
  async function runChecks(items: BatchResult["results"]) {
    const created = items.filter((item): item is typeof item & { id: string } => item.status === "created" && !!item.id);
    if (!created.length || checkLock.current) return;
    checkLock.current = true; stopChecks.current = false; setChecking(true); setStopping(false);
    setChecks(Object.fromEntries(created.map((item) => [item.id, { state: "pending", message: "等待检测；仅检测本次新建账号。" }])));
    try {
      for (const item of created) {
        if (stopChecks.current || !active.current) break;
        setChecks((current) => ({ ...current, [item.id]: { state: "checking", message: "正在连接并验证 SMTP 认证，不发送邮件。" } }));
        const outcome = await testAccountConnection(item.id);
        if (!active.current) break;
        setChecks((current) => ({ ...current, [item.id]: { state: outcome.passed ? "passed" : outcome.check?.state === "failed" ? "failed" : outcome.started ? "unknown" : "pending", message: outcome.message } }));
      }
    } finally {
      checkLock.current = false;
      if (active.current) {
        setChecking(false);
        try { onImported(); } catch { /* Keep the verified result visible if refresh fails. */ }
      }
    }
  }
  function reset() {
    operation.current += 1; lastParsedRaw.current = "";
    setRaw(""); setRows([]); setSecretOverrides({}); setDefaults({ ...initialDefaults }); setError("");
    setStep("input"); setResult(null); setConfirmed(false); setParsing(false);
    setChecks({}); setAutoCheck(checkSettings.checkAfterSave); setSharedConnection(false); setGroupId(""); setStopping(false); stopChecks.current = false;
  }
  function closeAndClear() { if (submitLock.current || checkLock.current) return; reset(); setDiscardOpen(false); setOpen(false); }
  function changeOpen(next: boolean) {
    if (submitLock.current || checkLock.current) return;
    if (!next) { if (dirty) setDiscardOpen(true); else closeAndClear(); }
    else { setAutoCheck(checkSettings.checkAfterSave); setOpen(true); }
  }
  function acceptParsed(parsed: BatchParseResult) {
    setSecretOverrides({});
    if (parsed.issues.length) {
      setRows([]); setSecretOverrides({});
      setError(parsed.issues.slice(0, 5).map((issue) => `${issue.row ? `第 ${issue.row} 行：` : ""}${issue.message}`).join(" "));
      return;
    }
    setRows(parsed.rows); setError("");
  }
  useEffect(() => {
    if (!open || step !== "input" || !raw || lastParsedRaw.current === raw) return;
    const current = operation.current;
    const timer = window.setTimeout(() => {
      setParsing(true);
      void parseAccountBatchText(raw, "auto").then((parsed) => { if (current === operation.current) { lastParsedRaw.current = raw; acceptParsed(parsed); } }).catch(() => { if (current === operation.current) setError("解析未完成，请检查输入后重试。草稿已保留。"); }).finally(() => { if (current === operation.current) setParsing(false); });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [raw, open, step]);
  async function parseFile(file?: File) {
    if (!file) return;
    if (file.size > BATCH_LIMITS.fileBytes) { setError("文件不能超过 1MB。"); return; }
    const extension = file.name.split(".").pop()?.toLowerCase();
    if (!["csv", "tsv", "xlsx", "xls"].includes(extension ?? "")) { setError("仅支持 CSV、TSV、XLSX 或 XLS 文件。"); return; }
    const current = ++operation.current;
    setParsing(true); setError("");
    try {
      let parsed: BatchParseResult;
      if (extension === "csv" || extension === "tsv") parsed = await parseAccountBatchText(await file.text(), "auto");
      else {
        const XLSX = await import("xlsx");
        const workbook = XLSX.read(await file.arrayBuffer(), { type: "array", sheetRows: 102, cellFormula: false, cellHTML: false, cellStyles: false, bookVBA: false });
        if (workbook.SheetNames.length !== 1) throw new Error("sheets");
        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        const range = XLSX.utils.decode_range(String(sheet["!fullref"] || sheet["!ref"] || "A1"));
        if (range.e.r >= 101 || range.e.c >= 13 || Object.values(sheet).some((cell) => cell && typeof cell === "object" && "t" in cell && cell.t !== "s" && cell.t !== "n" && cell.t !== "b")) throw new Error("dimensions");
        parsed = parseAccountBatchMatrix(XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: "", blankrows: false }));
      }
      if (current === operation.current) {
        if (parsed.issues.length) setError(parsed.issues.slice(0, 5).map((issue) => `${issue.row ? `第 ${issue.row} 行：` : ""}${issue.message}`).join(" "));
        else { lastParsedRaw.current = ""; setRaw(""); acceptParsed(parsed); }      }
    } catch { if (current === operation.current) setError("文件无法解析。请使用单个工作表、最多 100 行数据及支持的列名；授权码单元格请设为文本。"); }
    finally { if (current === operation.current) setParsing(false); }
  }
  function preview() {
    if (!rows.length) { setError("请先解析粘贴内容或选择文件。"); return; }
    const sharedDefaults = payloadDefaults(defaults, sharedConnection);
    if (!sharedDefaults) { setError(ACCOUNT_INTERVAL_ERROR); return; }
    const checked = prepareBatchRows({ defaults: sharedDefaults, rows: effectiveRows });
    const issues = [...checked.topLevelErrors.map(friendlyIssue), ...checked.rows.filter((row) => !duplicateRow(row)).flatMap((row) => row.errors.map((message) => `第 ${row.row} 行：${friendlyIssue(message)}`))];
    if (issues.length) { setError(issues.slice(0, 8).join("；")); return; }
    setError(""); setConfirmed(false); setStep("preview");
  }
  async function submit() {
    if (submitLock.current || !confirmed) return;
    const sharedDefaults = payloadDefaults(defaults, sharedConnection);
    if (!sharedDefaults) { setError(ACCOUNT_INTERVAL_ERROR); return; }
    const body = JSON.stringify({ defaults: sharedDefaults, rows: effectiveRows, groupId: groupId || null });
    if (new TextEncoder().encode(body).length > BATCH_LIMITS.requestBytes) { setError("提交数据超过 256KiB，请拆分为更小批次。"); return; }
    submitLock.current = true; setSubmitting(true); setError("");
    try {
      const response = await fetch("/api/accounts/batch", { method: "POST", headers: { "Content-Type": "application/json" }, body, signal: AbortSignal.timeout(30000) });
      if (!response.ok) {
        setError(response.status === 401 ? "登录已失效，请重新登录后再提交。" : response.status === 503 ? "服务端凭据保护暂不可用，本批次未写入。请联系管理员配置后重试。" : "本次提交未完成，请返回修正配置后重试。输入仅暂存在当前弹窗内。");
        return;
      }
      const verified = verifiedResult(await response.json(), rows.length);
      if (!verified) { setError("返回结果格式异常，无法确认本次结果。请先刷新账号列表核对，再决定是否重试。"); return; }
      // Keep only allowlisted result fields; no credentials survive into the result step.
      const safeResult: BatchResult = { total: verified.total, created: verified.created, skipped: verified.skipped, failed: verified.failed, results: verified.results.map((item) => ({ row: item.row, status: item.status, id: item.status === "created" ? item.id : undefined, email: item.email && !secrets.some((secret) => item.email?.includes(secret)) ? item.email : undefined, message: statusLabels[item.status] })) };
      setResult(safeResult);
      const failedIndexes = new Set(verified.results.filter((item) => item.status === "failed" || item.status === "invalid").map((item) => item.row - 1));
      setRows(effectiveRows.filter((_row, index) => failedIndexes.has(index))); setSecretOverrides({}); setRaw(""); lastParsedRaw.current = "";
      if (!failedIndexes.size) { setDefaults({ ...initialDefaults }); setSharedConnection(false); setGroupId(""); }
      setConfirmed(false); setStep("result");
      try { onImported(); } catch { /* The verified write result stays visible if list refresh fails. */ }
      if (autoCheck) void runChecks(safeResult.results);
    } catch { setError("网络或响应异常，暂不能确认结果。请先核对账号列表；重试时已有邮箱会被跳过。"); }
    finally { submitLock.current = false; setSubmitting(false); }
  }
  function updateRow(index: number, field: "email" | "host", value: string) {
    setRows((current) => current.map((row, i) => {
      if (i !== index) return row;
      const updated = { ...row, [field]: value.trim() };
      if (field === "host" && !value.trim()) delete updated.host;
      return updated;
    }));
  }
  const prepared = step === "preview" ? prepareBatchRows({ defaults: payloadDefaults(defaults, sharedConnection), rows: effectiveRows }).rows : [];
  const enabledCount = prepared.filter((row) => row.resolved?.enabled).length;
  const oauthRows = effectiveRows.filter((row) => typeof row.email === "string" && detectSmtpProvider(row.email)?.authMode === "oauth2").length;
  function publicValue(value: string | number | boolean | undefined, fallback = "—") {
    const text = value === undefined ? fallback : String(value);
    return secrets.some((secret) => text.includes(secret)) ? "已隐藏" : text;
  }
  return <>
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger render={<Button variant="secondary" disabled={disabled} />}><FilePlus2 aria-hidden="true" />批量添加</DialogTrigger>
      <DialogContent showCloseButton={false} className="flex max-h-[90dvh] min-w-0 flex-col overflow-hidden p-0 sm:max-w-3xl">
        <DialogHeader className="shrink-0 border-b p-4 pr-12"><DialogTitle>批量添加发件账号</DialogTitle><DialogDescription>每行一个账号，粘贴后自动识别，导入前核对。文件在本机解析。</DialogDescription></DialogHeader>
        <Button variant="ghost" size="icon" aria-label="关闭批量添加" className="absolute top-2 right-2" disabled={submitting || checking} onClick={() => changeOpen(false)}><X aria-hidden="true" /></Button>
        <div className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto p-4">
        <p className="rounded-md bg-muted p-3 text-sm text-muted-foreground">预览不会导入或检测。确认导入后可检测新增账号，{checkSettings.autoEnableOnPass ? "通过后将自动启用，可能被已排队任务使用。" : "通过后保持启用状态。"}重复邮箱跳过，不覆盖已有配置。</p>
        {step === "input" && <div className="min-w-0 space-y-6">
          <div className="space-y-2"><Label htmlFor="batch-raw">粘贴账号</Label><Textarea id="batch-raw" className="min-h-40 font-mono text-sm" value={raw} autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} placeholder={"邮箱\t授权码\nuser@qq.com\t邮箱授权码"} onChange={(event) => { operation.current += 1; lastParsedRaw.current = ""; setRaw(event.target.value); setRows([]); setSecretOverrides({}); setError(""); setParsing(!!event.target.value); }} aria-describedby="batch-format-help" /><p id="batch-format-help" className="text-xs text-muted-foreground">支持从 Excel 复制两列或粘贴 CSV，自动识别分隔符。常见邮箱只需邮箱和授权码；未知后缀需补 SMTP。授权码原样保留，关闭弹窗后清除。</p></div>
          <div className="flex flex-wrap items-center gap-2"><Button size="sm" variant="outline" nativeButton={false} render={<a href="/api/accounts/batch/template?kind=blank&format=simple" download />}>下载简单模板</Button><Button size="sm" variant="outline" nativeButton={false} render={<a href="/api/accounts/batch/template?kind=blank&format=full" download />}>下载完整模板</Button><Button size="sm" variant="ghost" nativeButton={false} render={<a href="/api/accounts/batch/template?kind=example&format=simple" download />}>填写示例</Button></div>
          <div className="space-y-2"><Label htmlFor="batch-file">或选择文件（≤1MB / 100 行，选后自动识别）</Label><Input id="batch-file" type="file" accept=".csv,.tsv,.xlsx,.xls" disabled={parsing} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; void parseFile(file); }} /></div>
          <div className="space-y-2"><Label htmlFor="batch-group">导入到分组</Label><select id="batch-group" className="h-11 w-full rounded-sm border border-input bg-card px-3" value={groupId} onChange={(event) => { setGroupId(event.target.value); setError(""); }}><option value="">未分组</option>{groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select></div>
          <p role="status" className="text-xs text-muted-foreground">{parsing ? "正在识别账号…" : rows.length ? `已识别 ${rows.length} 行，可继续预览核对。` : "尚未识别账号。"}</p>
          <details className="rounded-md border p-3 text-xs text-muted-foreground"><summary className="cursor-pointer py-1 font-medium text-foreground">支持的列名与格式</summary><p className="mt-2 leading-relaxed">中文列名：{Object.values(BATCH_FIELD_LABELS).join("、")}。英文：{Object.keys(BATCH_FIELD_LABELS).join("、")}。首行有表头时必须含 email 与 authPass，其他未知列会拒绝。布尔值用 true/false、1/0 或是/否；配额、端口与毫秒间隔用整数。旧列 sendInterval、发送间隔及发送间隔(ms)（含全角括号）仍按毫秒解析，无单位列也是毫秒。秒请使用 sendIntervalSeconds、发送间隔(秒) 或发送间隔（秒），范围 1–86400，最多 3 位小数；毫秒与秒列不可同时提供。XLS/XLSX 仅单工作表；授权码列请设为文本。</p></details>
          <details className="rounded-md border p-3"><summary className="cursor-pointer py-1 font-medium">高级：共用 SMTP 配置</summary><fieldset className="mt-3 space-y-3"><label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={sharedConnection} onChange={(event) => setSharedConnection(event.target.checked)} />使用共用 SMTP 配置</label><p className="text-xs text-muted-foreground">默认按邮箱平台识别。启用后仅补充每行未填字段；自定义域请明确选择平台或填写主机。</p><select aria-label="共用邮箱平台" className="h-11 w-full rounded-sm border border-input bg-card px-3" defaultValue="" disabled={!sharedConnection} onChange={(event) => { const provider = SMTP_PROVIDERS.find((item) => item.id === event.target.value); if (provider) setDefaults({ ...defaults, host: provider.host, port: provider.port, secure: provider.secure }); }}><option value="">选择平台或手动填写</option>{SMTP_PROVIDERS.map((provider) => <option key={provider.id} value={provider.id}>{provider.label}{provider.authMode === "oauth2" ? "（要求 OAuth，当前密码认证不支持）" : ""}</option>)}</select><div className="grid gap-3 sm:grid-cols-3"><div className="space-y-2 sm:col-span-2"><Label htmlFor="batch-host">SMTP 主机</Label><Input id="batch-host" disabled={!sharedConnection} placeholder="smtp.example.com" value={defaults.host} onChange={(e) => setDefaults({ ...defaults, host: e.target.value })} /></div><div className="space-y-2"><Label htmlFor="batch-port">端口</Label><Input id="batch-port" disabled={!sharedConnection} type="number" min={1} max={65535} value={defaults.port} onChange={(e) => setDefaults({ ...defaults, port: Number(e.target.value) })} /></div></div><label className="flex min-h-11 items-center gap-2" htmlFor="batch-secure"><input id="batch-secure" disabled={!sharedConnection} type="checkbox" checked={defaults.secure} onChange={(e) => setDefaults({ ...defaults, secure: e.target.checked })} />SSL/TLS 直连（通常 465）；关闭时使用 STARTTLS（通常 587）</label></fieldset></details>
          <details className="rounded-md border p-3"><summary className="cursor-pointer py-1 font-medium">默认发送参数</summary><div className="mt-4 grid grid-cols-2 gap-3">{(["dailyLimit", "hourlyLimit", "weight"] as const).map((field) => <div className="space-y-2" key={field}><Label htmlFor={`batch-${field}`}>{BATCH_FIELD_LABELS[field]}</Label><Input id={`batch-${field}`} type="number" value={defaults[field]} onChange={(e) => setDefaults({ ...defaults, [field]: Number(e.target.value) })} /></div>)}<div className="space-y-2"><Label htmlFor="batch-sendIntervalSeconds">发送间隔（秒）</Label><Input id="batch-sendIntervalSeconds" type="number" min={1} max={86400} step={0.001} value={defaults.sendIntervalSeconds} onChange={(e) => setDefaults({ ...defaults, sendIntervalSeconds: e.target.value })} aria-describedby="batch-interval-help" /></div></div><p id="batch-interval-help" className="mt-3 text-xs text-muted-foreground">1–86400 秒，最多 3 位小数；实际发送间隔取账号与任务设置中的较大值。</p></details>
          {rows.length > 0 && <details className="rounded-md border p-3"><summary className="cursor-pointer py-1 font-medium">已解析 {rows.length} 行 · 可修正邮箱、主机或替换授权码</summary><p className="my-3 text-xs text-muted-foreground">原始授权码不回填；替换框留空或清空后恢复原始导入值，返回修正会保留尚未清空的替换值。关闭弹窗全部清空。行数仅指数据行，不计表头。</p><div className="max-h-64 space-y-4 overflow-y-auto">{rows.map((row, index) => <fieldset key={index} className="grid gap-3 border-t pt-3 sm:grid-cols-3"><legend className="text-xs">第 {index + 1} 行</legend><div className="space-y-2"><Label htmlFor={`batch-email-${index}`}>邮箱</Label><Input id={`batch-email-${index}`} value={typeof row.email === "string" && !secrets.some((secret) => row.email?.toString().includes(secret)) ? row.email : ""} onChange={(e) => updateRow(index, "email", e.target.value)} /></div><div className="space-y-2"><Label htmlFor={`batch-host-${index}`}>SMTP 主机</Label><Input id={`batch-host-${index}`} value={typeof row.host === "string" && !secrets.some((secret) => row.host?.toString().includes(secret)) ? row.host : ""} placeholder="自动识别 / 共用配置" onChange={(e) => updateRow(index, "host", e.target.value)} /></div><div className="space-y-2"><Label htmlFor={`batch-secret-${index}`}>替换授权码</Label><Input id={`batch-secret-${index}`} type="password" autoComplete="new-password" value={secretOverrides[index] ?? ""} placeholder="留空使用原始导入值" onChange={(e) => setSecretOverrides((current) => ({ ...current, [index]: e.target.value }))} /></div></fieldset>)}</div></details>}
        </div>}
        {step === "preview" && <div className="space-y-4">
          <h3 className="font-medium">准备添加 {rows.length} 个账号</h3><p className="text-sm">分组：{groups.find((group) => group.id === groupId)?.name ?? "未分组"}</p>
          <p className="text-xs text-muted-foreground">授权码仅显示“已提供”。服务端会进行最终校验；已存在的邮箱在提交时跳过。</p>
          <ul className="max-h-80 divide-y overflow-y-auto rounded-md border">{prepared.map((item) => <li key={item.row} className="space-y-2 p-3"><p className="break-all font-medium">{item.row}. {publicValue(item.email, "邮箱格式需修正")}</p>{item.resolved ? <><p className="break-all text-xs text-muted-foreground">名称：{publicValue(item.resolved.name)} · 认证：{publicValue(item.resolved.authUser)} · SMTP：{publicValue(item.resolved.host)}:{publicValue(item.resolved.port)} · {item.resolved.secure ? "SSL/TLS" : "STARTTLS"} · 授权码已提供 · {item.resolved.enabled ? "导入后启用" : "导入后禁用"}</p><p className="text-xs text-muted-foreground">每日 {publicValue(item.resolved.dailyLimit)} / 每小时 {publicValue(item.resolved.hourlyLimit)} / 间隔 {publicValue(accountIntervalMsToSeconds(item.resolved.sendInterval))} 秒 / 权重 {publicValue(item.resolved.weight)} · 回复地址：{publicValue(item.resolved.replyTo ?? undefined)}</p></> : <p className="text-xs text-muted-foreground">本批次重复邮箱，将跳过且不覆盖前一行。</p>}</li>)}</ul>
          {oauthRows > 0 && <p className="rounded-md bg-muted p-3 text-sm">{oauthRows} 个账号所属平台要求 OAuth。当前工具使用账号密码认证，尚未接入微软 OAuth 登录，普通密码或授权码可能无法通过认证。</p>}
          {enabledCount > 0 && <p className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">文件显式指定 {enabledCount} 个账号启用。启用后可被已有发送任务使用；连接检测不发邮件；明确失败将自动停用对应账号，结果未知保持原状态。</p>}
          <label htmlFor="batch-auto-check" className="flex min-h-11 items-start gap-3 rounded-md bg-muted p-3"><input id="batch-auto-check" type="checkbox" className="mt-1" checked={autoCheck} disabled={submitting} onChange={(event) => setAutoCheck(event.target.checked)} /><span>仅检测本次新增账号<span className="mt-1 block text-xs text-muted-foreground">导入后依次检测，{checkSettings.autoEnableOnPass ? "通过后自动启用，可能被已排队任务使用；" : "通过后保持启用状态；"}明确失败自动停用，未知不改状态。不发邮件；重复账号不检测，可停止后续。</span></span></label>
          <label htmlFor="batch-confirm" className="flex min-h-11 items-start gap-3 py-3"><input id="batch-confirm" type="checkbox" className="mt-1" checked={confirmed} disabled={submitting} onChange={(e) => setConfirmed(e.target.checked)} /><span>我已核对邮箱、SMTP 与启用状态，确认将这 {rows.length} 行提交添加。</span></label>
        </div>}
        {step === "result" && result && <div className="space-y-4"><h3 className="font-medium">本次处理结果</h3><p role="status">共 {result.total} 行：已添加 {result.created}、重复跳过 {result.skipped}、未添加 {result.failed}。</p><p className="text-xs text-muted-foreground">{rows.length ? "仅未添加行的草稿暂留当前弹窗，可返回修正；已添加与重复行的授权码已清除。关闭后全部清除。" : "本次录入的授权码已从弹窗状态清除。请在账号列表核对已添加的账号。"}</p>
          {checking && <p role="status" className="rounded-md bg-muted p-3 text-sm">{stopping ? "已停止后续检测，正在等待已发起的检测返回。" : "正在依次检测本次新增账号，不发送邮件。可停止后续检测；完成前请勿关闭。"}</p>}
          {!checking && stopping && <p role="status" className="text-sm text-muted-foreground">后续检测已停止；未开始的账号仍显示“未检测”。</p>}
          <ul className="divide-y rounded-md border">{result.results.map((item) => {
            const check = item.id ? checks[item.id] : undefined;
            return <li className="space-y-2 p-3" key={item.row}><p className="break-all">第 {item.row} 行{item.email ? ` · ${item.email}` : ""}</p><p className={`text-xs ${item.status === "invalid" || item.status === "failed" ? "text-destructive" : "text-muted-foreground"}`}>{statusLabels[item.status]}</p>{item.status === "created" && <div role="status" className="space-y-1 text-xs"><p className={check?.state === "failed" ? "font-medium text-destructive" : "font-medium"}>{check ? checkLabels[check.state] : "未检测"}</p><p className="break-words text-muted-foreground">{check?.message || (item.id ? "可在账号列表手动检测。" : "缺少新增账号标识，未发起检测；请在账号列表核对。")}</p></div>}</li>;
          })}</ul></div>}
        {error && <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t bg-muted/50 p-4">
          {step === "input" && <><Button variant="outline" disabled={parsing} onClick={() => changeOpen(false)}>取消</Button><Button onClick={preview} disabled={parsing || !rows.length}>预览 {rows.length || ""} 个账号</Button></>}
          {step === "preview" && <><Button variant="outline" disabled={submitting} onClick={() => { setStep("input"); setConfirmed(false); setError(""); }}>返回修正</Button><Button disabled={!confirmed || submitting} onClick={submit}>{submitting ? <><LoaderCircle className="animate-spin" aria-hidden="true" />正在提交，请勿关闭…</> : `确认添加 ${rows.length} 个账号`}</Button></>}
          {step === "result" && <>{checking && <Button variant="outline" disabled={stopping} onClick={() => { stopChecks.current = true; setStopping(true); }}>停止后续检测</Button>}{rows.length > 0 && <Button variant="outline" disabled={submitting || checking} onClick={() => { setResult(null); setStep("input"); setError(""); }}>修正未添加的 {rows.length} 行</Button>}{!rows.length && <Button variant="outline" disabled={submitting || checking} onClick={reset}>继续录入</Button>}<Button disabled={submitting || checking} onClick={() => changeOpen(false)}>{checking ? "等待检测结束…" : "完成"}</Button></>}
        </div>
      </DialogContent>
    </Dialog>
    <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>丢弃本次批量录入？</AlertDialogTitle><AlertDialogDescription>关闭将清除当前输入、已解析内容和替换的授权码。这些机密内容不会保留，重新打开后需再次录入。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>继续录入</AlertDialogCancel><Button variant="destructive" onClick={closeAndClear}>丢弃并清除</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </>;
}
