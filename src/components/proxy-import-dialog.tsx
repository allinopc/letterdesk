"use client";

import { useEffect, useRef, useState } from "react";
import { FilePlus2, LoaderCircle, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { PROXY_IMPORT_LIMITS, detectProxyImportFormat, parseProxyImportText, parseProxyImportMatrix, type ProxyImportRow } from "@/lib/proxy-import-parser";

type PreviewStatus = "ready" | "invalid" | "duplicate";
type SaveStatus = "created" | "invalid" | "duplicate" | "failed";
type PreviewResult = { row: number; status: PreviewStatus; name?: string; protocol?: string; host?: string; port?: number; username?: string; hasPassword?: boolean; message: string };
type SaveResult = { row: number; status: SaveStatus; id?: string; name?: string; protocol?: string; host?: string; port?: number; username?: string; hasPassword?: boolean; message: string };
type PreviewResponse = { total: number; valid: number; invalid: number; duplicate: number; results: PreviewResult[] };
type SaveResponse = { total: number; created: number; invalid: number; duplicate: number; failed?: number; results: SaveResult[] };

function isPreview(value: unknown): value is PreviewResponse {
  if (!value || typeof value !== "object") return false;
  const data = value as PreviewResponse;
  return Number.isInteger(data.total) && Array.isArray(data.results) && data.results.length === data.total
    && [data.valid, data.invalid, data.duplicate].every((number) => Number.isInteger(number) && number >= 0)
    && data.results.every((item) => item && Number.isInteger(item.row) && ["ready", "invalid", "duplicate"].includes(item.status) && typeof item.message === "string");
}
function isSaved(value: unknown): value is SaveResponse {
  if (!value || typeof value !== "object") return false;
  const data = value as SaveResponse;
  return Number.isInteger(data.total) && Array.isArray(data.results) && data.results.length === data.total
    && [data.created, data.invalid, data.duplicate].every((number) => Number.isInteger(number) && number >= 0)
    && data.results.every((item) => item && Number.isInteger(item.row) && ["created", "invalid", "duplicate", "failed"].includes(item.status) && typeof item.message === "string");
}
const previewLabels: Record<PreviewStatus, string> = { ready: "可导入", invalid: "格式无效", duplicate: "身份重复，跳过" };
const resultLabels: Record<SaveStatus, string> = { created: "已添加", invalid: "格式无效", duplicate: "身份重复，跳过", failed: "添加失败" };
function hideSecrets<T extends { message: string }>(item: T, rows: ProxyImportRow[]): T {
  const secrets = rows.map((row) => row.password).filter(Boolean);
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(item)) {
    if (typeof value !== "string") { safe[key] = value; continue; }
    let text = value.slice(0, key === "message" ? 500 : 4096);
    for (const secret of secrets) text = text.split(secret).join("[已隐藏]");
    safe[key] = text;
  }
  return safe as T;
}
function safePreviewResponse(value: PreviewResponse, rows: ProxyImportRow[]): PreviewResponse {
  return { total: value.total, valid: value.valid, invalid: value.invalid, duplicate: value.duplicate, results: value.results.map((item) => hideSecrets({ row: item.row, status: item.status, name: item.name, protocol: item.protocol, host: item.host, port: item.port, username: item.username, hasPassword: item.hasPassword, message: item.message }, rows)) };
}
function safeSaveResponse(value: SaveResponse, rows: ProxyImportRow[]): SaveResponse {
  return { total: value.total, created: value.created, invalid: value.invalid, duplicate: value.duplicate, results: value.results.map((item) => hideSecrets({ row: item.row, status: item.status, id: item.id, name: item.name, protocol: item.protocol, host: item.host, port: item.port, username: item.username, hasPassword: item.hasPassword, message: item.message }, rows)) };
}

export function ProxyImportDialog({ onImported }: { onImported: () => void }) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"input" | "preview" | "result">("input");
  const [raw, setRaw] = useState("");
  const [rows, setRows] = useState<ProxyImportRow[]>([]);
  const [parsed, setParsed] = useState(false);
  const parseSequence = useRef(0);
  const parseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [saved, setSaved] = useState<SaveResponse | null>(null);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const lock = useRef(false);
  const dirty = !!raw || rows.length > 0 || !!preview;
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => { if (dirty || lock.current) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty]);
  function reset() {
    if (parseTimer.current) clearTimeout(parseTimer.current);
    ++parseSequence.current;
    setRaw(""); setRows([]); setParsed(false); setPreview(null); setSaved(null); setError(""); setStep("input");
  }
  function closeAndClear() { if (lock.current) return; reset(); setDiscardOpen(false); setOpen(false); }
  function requestClose() { if (lock.current) return; if (dirty) setDiscardOpen(true); else closeAndClear(); }
  async function parseText(text: string, sourceFormat: "csv" | "tsv", fileLocked = false, sequence = ++parseSequence.current) {
    if (lock.current && !fileLocked) return;
    if (!fileLocked) lock.current = true;
    setWorking(true); setError(""); setRows([]); setPreview(null); setParsed(false);
    try {
      const result = await parseProxyImportText(text, sourceFormat);
      if (sequence !== parseSequence.current) return;
      if (result.issues.length) { setError(result.issues.slice(0, 8).map((issue) => `${issue.row ? `第 ${issue.row} 行：` : ""}${issue.message}`).join("；")); return; }
      setRows(result.rows); setParsed(true); setRaw("");
    } catch {
      if (sequence === parseSequence.current) setError("解析未完成。请检查格式后重试；密码不会显示在错误信息中。");
    } finally { if (!fileLocked) lock.current = false; if (sequence === parseSequence.current && !fileLocked) setWorking(false); }
  }
  function scheduleParse(text: string, sourceFormat: "csv" | "tsv") {
    if (parseTimer.current) clearTimeout(parseTimer.current);
    const sequence = ++parseSequence.current;
    setRows([]); setParsed(false); setPreview(null); setError("");
    if (!text.trim()) return;
    parseTimer.current = setTimeout(() => { void parseText(text, sourceFormat, false, sequence); }, 450);
  }
  async function readFile(file?: File) {
    if (!file || lock.current) return;
    if (file.size > PROXY_IMPORT_LIMITS.bytes) { setError("文件不能超过 1MB。"); return; }
    const extension = file.name.split(".").pop()?.toLowerCase();
    if (!["csv", "tsv", "xlsx"].includes(extension ?? "")) { setError("仅支持 CSV、TSV 或 XLSX 文件。"); return; }
    lock.current = true; setWorking(true); setError(""); setRows([]); setParsed(false); setPreview(null);
    try {
      if (extension === "xlsx") {
        setWorking(true);
        const XLSX = await import("xlsx");
        const workbook = XLSX.read(await file.arrayBuffer(), { type: "array", sheetRows: PROXY_IMPORT_LIMITS.rows + 2, cellFormula: false, cellHTML: false, cellStyles: false, bookVBA: false });
        if (workbook.SheetNames.length !== 1) throw new Error("sheet");
        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        const range = XLSX.utils.decode_range(String(sheet["!fullref"] || sheet["!ref"] || "A1"));
        if (range.e.r > PROXY_IMPORT_LIMITS.rows || range.e.c >= 8 || Object.values(sheet).some((cell) => cell && typeof cell === "object" && "t" in cell && cell.t !== "s" && cell.t !== "n" && cell.t !== "b")) throw new Error("dimensions");
        const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: "", blankrows: false });
        const result = parseProxyImportMatrix(matrix);
        if (result.issues.length) { setError(result.issues.slice(0, 8).map(issue => `${issue.row ? `第 ${issue.row} 行：` : ""}${issue.message}`).join("；")); return; }
        setRows(result.rows); setParsed(true); setRaw("");
      } else {
        const text = await file.text();
        const detected = extension === "tsv" ? "tsv" : extension === "csv" ? detectProxyImportFormat(text) : detectProxyImportFormat(text);
        await parseText(text, detected, true, ++parseSequence.current);
      }
    } catch {
      setWorking(false);
      setError("文件无法解析。请使用单工作表、最多 1000 行与 8 列的 CSV、TSV 或 XLSX；未显示原始内容。");
    } finally { lock.current = false; setWorking(false); }
  }
  async function requestPreview() {
    if (lock.current || !parsed || !rows.length) return;
    lock.current = true; setWorking(true); setError("");
    try {
      const response = await fetch("/api/proxies/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rows, preview: true }), signal: AbortSignal.timeout(30000), cache: "no-store" });
      if (!response.ok) { setError(response.status === 401 ? "登录已失效，请重新登录。" : "预检失败；未保存代理，请核对输入后重试。"); return; }
      const result: unknown = await response.json();
      if (!isPreview(result)) { setError("预检响应格式异常，未提交任何代理。请刷新并重新预检。"); return; }
      setPreview(safePreviewResponse(result, rows)); setStep("preview");
    } catch { setError("预检请求中断，未执行写入。请重新预检后再确认。"); }
    finally { lock.current = false; setWorking(false); }
  }
  async function confirmImport() {
    if (lock.current || !preview?.valid) return;
    lock.current = true; setWorking(true); setError("");
    try {
      const response = await fetch("/api/proxies/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rows, preview: false }), signal: AbortSignal.timeout(45000) });
      if (!response.ok) { setError(response.status === 401 ? "登录已失效，未能确认导入结果。" : "导入失败，请刷新代理库核对后再决定是否重试。重复身份会由服务端安全跳过。"); return; }
      const result: unknown = await response.json();
      if (!isSaved(result)) { setError("导入响应格式异常。请刷新代理库核对后再决定是否重试；重复身份不会覆盖旧凭据。"); return; }
      setSaved(safeSaveResponse(result, rows)); setRows([]); setRaw(""); setParsed(false); setPreview(null); setStep("result");
      try { onImported(); } catch { /* Keep the verified import response visible. */ }
      const fails = Math.max(0, result.total - result.invalid - result.duplicate - result.created);
      if (result.invalid + fails > 0) toast.warning(`代理导入完成：已添加 ${result.created}，重复跳过 ${result.duplicate}，无效 ${result.invalid}，失败 ${fails}`);
      else toast.success(`代理导入完成：已添加 ${result.created}，重复跳过 ${result.duplicate}`);
    } catch { setError("网络中断，导入结果未知。请先刷新代理库核对；重复身份会跳过，不会覆盖旧凭据。"); }
    finally { lock.current = false; setWorking(false); }
  }
  function publicPreview(item: PreviewResult | SaveResult) {
    const address = item.host && item.port ? `${item.host.includes(":") && !item.host.startsWith("[") ? `[${item.host}]` : item.host}:${item.port}` : "";
    return [item.protocol?.toUpperCase(), address, item.username ? `用户 ${item.username}` : "无认证", item.hasPassword ? "密码已提供（隐藏）" : "无密码"].filter(Boolean).join(" · ");
  }
  return <>
    <Dialog open={open} onOpenChange={(next) => { if (next) setOpen(true); else requestClose(); }}>
      <DialogTrigger render={<Button variant="outline" />}><FilePlus2 aria-hidden="true" />批量导入</DialogTrigger>
      <DialogContent showCloseButton={false} className="flex h-[90dvh] min-h-0 max-h-[90dvh] min-w-0 flex-col overflow-hidden p-0 sm:max-w-3xl">
        <DialogHeader className="shrink-0 border-b p-4 pr-12"><DialogTitle>批量导入 IP 代理</DialogTitle><DialogDescription>最多 {PROXY_IMPORT_LIMITS.rows} 行，支持 CSV、TSV、XLSX 与 Excel 复制粘贴。密码只在本次写入请求中传输，不展示在预览、结果或错误信息里。</DialogDescription></DialogHeader>
        <Button variant="ghost" size="icon" aria-label="关闭代理导入" disabled={working} className="absolute right-2 top-2" onClick={requestClose}><X aria-hidden="true" /></Button>
        <div className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto p-4">
          {step === "input" && <div className="space-y-5">
            <div className="space-y-2 rounded-md border p-3"><h3 className="font-medium">导入模板</h3><p className="text-xs text-muted-foreground">模板列：名称、协议、主机/IP、端口、用户名、密码、备注、启用状态。示例地址不可连接且默认停用。</p><div className="flex flex-wrap gap-2"><Button variant="outline" nativeButton={false} render={<a href="/api/proxies/template?kind=blank" download />}>下载空白模板</Button><Button variant="outline" nativeButton={false} render={<a href="/api/proxies/template?kind=example" download />}>下载填写示例</Button></div></div>
            <div className="space-y-2"><Label htmlFor="proxy-import-raw">粘贴代理表格（自动识别逗号或制表符）</Label><Textarea id="proxy-import-raw" className="min-h-36 font-mono text-xs" value={raw} disabled={working || parsed} autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} placeholder="名称,协议,主机/IP,端口,用户名,密码,备注,启用状态" onChange={(event) => { const text = event.target.value; setRaw(text); const detected = detectProxyImportFormat(text); scheduleParse(text, detected); }} /><p className="text-xs text-muted-foreground">粘贴后自动解析；也可直接从 Excel 复制表格。成功后输入框会清空，密码不会显示。</p></div>
            <div className="flex flex-wrap items-end gap-3"><div className="min-w-0 flex-1 space-y-2"><Label htmlFor="proxy-import-file">或选择本地文件（≤1MB / 1000 行）</Label><Input id="proxy-import-file" type="file" accept=".csv,.tsv,.xlsx" disabled={working || parsed} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; void readFile(file); }} /></div></div>
            {parsed && <div className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-muted p-3"><p className="text-sm">已解析 {rows.length} 行。表格不显示任何密码。</p><Button variant="ghost" size="sm" onClick={() => { setRows([]); setParsed(false); setPreview(null); setStep("input"); }}>重新录入</Button></div>}
          </div>}
          {step === "preview" && preview && <div className="space-y-4"><div><h3 className="font-medium">导入预检</h3><p className="mt-1 text-sm text-muted-foreground">共 {preview.total} 行 · 可导入 {preview.valid} · 无效 {preview.invalid} · 重复跳过 {preview.duplicate}</p></div><p className="rounded-md bg-muted p-3 text-xs text-muted-foreground">此步骤只读预检，尚未写入代理。重复身份会跳过且不会更改已有密码。点击确认后提交每行原始密码；预览列表不会呈现密码值。</p><ul className="max-h-[52dvh] divide-y overflow-y-auto rounded-md border">{preview.results.map((item) => <li key={item.row} className="space-y-1 p-3"><div className="flex flex-wrap items-center justify-between gap-2"><span className="break-all font-medium">第 {item.row} 行 · {item.name || "未提供名称"}</span><span className={`text-xs ${item.status === "invalid" ? "text-destructive" : "text-muted-foreground"}`}>{previewLabels[item.status]}</span></div><p className="break-all text-xs text-muted-foreground">{publicPreview(item)}</p><p className="break-words text-xs text-muted-foreground">{item.message.slice(0, 180)}</p></li>)}</ul></div>}
          {step === "result" && saved && <div className="space-y-4"><div><h3 className="font-medium">导入结果</h3><p role="status" className="mt-1 text-sm">共 {saved.total} 行 · 已添加 {saved.created} · 重复跳过 {saved.duplicate} · 无效 {saved.invalid} · 失败 {Math.max(0, saved.total - saved.created - saved.duplicate - saved.invalid)}</p></div><p className="rounded-md bg-muted p-3 text-xs text-muted-foreground">输入密码已从弹窗状态清除。已有代理的凭据不会被覆盖；请在代理库核对添加结果。</p><ul className="max-h-[52dvh] divide-y overflow-y-auto rounded-md border">{saved.results.map((item) => <li key={item.row} className="space-y-1 p-3"><div className="flex flex-wrap items-center justify-between gap-2"><span className="break-all font-medium">第 {item.row} 行 · {item.name || "代理"}</span><span className={`text-xs ${item.status === "failed" || item.status === "invalid" ? "text-destructive" : "text-muted-foreground"}`}>{resultLabels[item.status]}</span></div><p className="break-all text-xs text-muted-foreground">{publicPreview(item)}</p><p className="break-words text-xs text-muted-foreground">{item.message.slice(0, 180)}</p></li>)}</ul></div>}
          {error && <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t bg-muted/50 p-4"><Button variant="outline" disabled={working} onClick={requestClose}>{step === "result" ? "关闭" : "取消"}</Button>{step === "input" && <Button disabled={!parsed || !rows.length || working} onClick={() => void requestPreview()}>{working && <LoaderCircle aria-hidden="true" className="animate-spin" />}预检 {rows.length || ""} 条</Button>}{step === "preview" && <><Button variant="outline" disabled={working} onClick={() => { setStep("input"); setError(""); }}>返回修改</Button><Button disabled={working || !preview?.valid} onClick={() => void confirmImport()}>{working && <LoaderCircle aria-hidden="true" className="animate-spin" />}确认添加 {preview?.valid ?? 0} 个代理</Button></>}{step === "result" && <Button onClick={() => { reset(); setStep("input"); }}>继续导入</Button>}</div>
      </DialogContent>
    </Dialog>
    <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>丢弃代理导入草稿？</AlertDialogTitle><AlertDialogDescription>关闭后将清除解析数据、预检结果和代理密码。尚未确认时不会写入。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>继续导入</AlertDialogCancel><Button variant="destructive" onClick={closeAndClear}>丢弃并清除</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </>;
}
