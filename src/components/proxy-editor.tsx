"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { LoaderCircle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { isValidHost } from "@/lib/account-batch";
import type { ProxyItem } from "@/components/proxy-selector";

export type ProxyDraft = { name: string; note: string; enabled: boolean; protocol: "http" | "socks5"; host: string; port: string; username: string; password: string };
const initialDraft = (item?: ProxyItem | null): ProxyDraft => ({ name: item?.name ?? "", note: item?.note ?? "", enabled: item?.enabled ?? false, protocol: item?.protocol ?? "http", host: item?.host ?? "", port: String(item?.port ?? 8080), username: item?.username ?? "", password: "" });

export function ProxyEditor({ item, onClose, onSaved }: { item: ProxyItem | null; onClose: () => void; onSaved: (item: ProxyItem) => void }) {
  const [baseline] = useState(() => initialDraft(item));
  const [draft, setDraft] = useState(baseline);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const lock = useRef(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  const hostValid = isValidHost(draft.host.trim());
  const portValid = /^\d+$/.test(draft.port) && Number(draft.port) >= 1 && Number(draft.port) <= 65535;
  const usernameBytes = new TextEncoder().encode(draft.username.trim()).length;
  const passwordBytes = new TextEncoder().encode(draft.password).length;
  const protocolLimit = draft.protocol === "socks5" ? 255 : 4096;
  const usernameValid = usernameBytes <= protocolLimit && !/[\x00-\x1f\x7f]/.test(draft.username) && !(draft.protocol === "http" && draft.username.includes(":"));
  const passwordValid = passwordBytes <= protocolLimit && !/[\x00-\x1f\x7f]/.test(draft.password) && !/^enc:/i.test(draft.password);
  const passwordRequired = !!draft.username.trim() && !(!!item && item.protocol === draft.protocol && item.host.toLowerCase() === draft.host.trim().toLowerCase() && item.port === Number(draft.port) && item.username === draft.username.trim() && item.hasPassword);
  const errors = {
    name: !draft.name.trim() || draft.name.length > 160 ? "请填写代理名称，最多 160 个字符。" : "",
    host: !hostValid ? "请输入有效代理域名或 IP，不含协议、端口、用户名或 URL。" : "",
    port: !portValid ? "端口必须为 1–65535 的整数。" : "",
    username: !usernameValid ? draft.protocol === "http" && draft.username.includes(":") ? "HTTP 代理用户名不能包含冒号。" : `代理用户名格式无效或超过 ${protocolLimit} 字节。` : "",
    password: (!draft.username.trim() && draft.password) || (draft.username.trim() && passwordRequired && !draft.password) || (draft.password && !passwordValid)
      ? !draft.username.trim() && draft.password ? "填写代理密码时必须同时填写用户名。" : passwordRequired && !draft.password ? "该代理身份需要密码；如更换身份，请重新填写密码。" : `代理密码格式无效或超过 ${protocolLimit} 字节。`
      : "",
    note: draft.note.length > 1000 ? "备注最多 1000 个字符。" : "",
  };
  const isValid = Object.values(errors).every((message) => !message);

  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => { if (dirty || lock.current) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty]);
  function requestClose() { if (lock.current) return; if (dirty) setDiscardOpen(true); else onClose(); }
  function patch<K extends keyof ProxyDraft>(key: K, value: ProxyDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value, ...(key === "protocol" || key === "host" || key === "port" || key === "username" ? { password: "" } : {}) }));
    setError("");
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current) return;
    setSubmitted(true); setError("");
    if (!isValid) return;
    lock.current = true; setSaving(true);
    const { password, port, ...rest } = draft;
    const body = item ? { ...rest, port: Number(port), version: item.version, ...(password ? { password } : {}) } : { ...rest, port: Number(port), ...(password ? { password } : {}) };
    try {
      const response = await fetch(item ? `/api/proxies/${encodeURIComponent(item.id)}` : "/api/proxies", { method: item ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
      if (!response.ok) {
        const message = response.status === 409 ? "代理记录已变化、被账号占用或有关联发送任务正在运行，请刷新后核对；草稿已保留。" : response.status === 401 ? "登录已失效，请重新登录。草稿已保留。" : "保存失败，配置草稿已保留。请核对后重试。";
        setError(message); return;
      }
      const saved = await response.json() as ProxyItem;
      if (!saved || typeof saved.id !== "string" || typeof saved.version !== "number") { setError("保存响应不完整，请刷新代理列表核对；不要直接重复提交。草稿已保留。"); return; }
      setDraft((current) => ({ ...current, password: "" })); onSaved(saved); onClose();
    } catch {
      setError("网络中断，保存结果暂不能确认。请先刷新代理列表核对；原密码不会回显，避免盲目重复提交。草稿已保留。");
    } finally { lock.current = false; setSaving(false); }
  }
  function fieldError(field: keyof typeof errors) { return submitted ? errors[field] : ""; }
  return <>
    <Dialog open onOpenChange={(open) => { if (!open) requestClose(); }}><DialogContent showCloseButton={false} className="flex h-[90dvh] min-h-0 max-h-[90dvh] min-w-0 flex-col overflow-hidden p-0 sm:max-w-xl">
      <DialogHeader className="shrink-0 border-b p-4 pr-12"><DialogTitle>{item ? "编辑 IP 代理" : "添加 IP 代理"}</DialogTitle><DialogDescription>维护 HTTP CONNECT / SOCKS5 出口。密码只写入服务端，不回显或导出。</DialogDescription></DialogHeader>
      <Button variant="ghost" size="icon" aria-label="关闭代理编辑" disabled={saving} className="absolute right-2 top-2" onClick={requestClose}><X aria-hidden="true" /></Button>
      <form id="proxy-editor-form" onSubmit={submit} noValidate className="min-h-0 min-w-0 flex-1 space-y-5 overflow-y-auto p-4">
        <div className="space-y-2"><Label htmlFor="proxy-name">代理名称 *</Label><Input id="proxy-name" maxLength={160} value={draft.name} disabled={saving} aria-invalid={!!fieldError("name")} onChange={(event) => patch("name", event.target.value)} />{fieldError("name") && <p className="text-xs text-destructive">{fieldError("name")}</p>}</div>
        <div className="space-y-2"><Label htmlFor="proxy-protocol">协议 *</Label><select id="proxy-protocol" className="h-10 w-full rounded-sm border border-input bg-card px-3 text-sm" value={draft.protocol} disabled={saving} onChange={(event) => patch("protocol", event.target.value as ProxyDraft["protocol"])}><option value="http">HTTP CONNECT</option><option value="socks5">SOCKS5</option></select></div>
        <div className="grid min-w-0 gap-4 sm:grid-cols-3"><div className="space-y-2 sm:col-span-2"><Label htmlFor="proxy-host">代理主机或 IP *</Label><Input id="proxy-host" maxLength={253} value={draft.host} disabled={saving} autoCapitalize="none" spellCheck={false} placeholder="proxy.example.com 或 2001:db8::1" aria-invalid={!!fieldError("host")} onChange={(event) => patch("host", event.target.value)} />{fieldError("host") && <p className="text-xs text-destructive">{fieldError("host")}</p>}</div><div className="space-y-2"><Label htmlFor="proxy-port">端口 *</Label><Input id="proxy-port" inputMode="numeric" value={draft.port} disabled={saving} placeholder="8080" aria-invalid={!!fieldError("port")} onChange={(event) => patch("port", event.target.value)} />{fieldError("port") && <p className="text-xs text-destructive">{fieldError("port")}</p>}</div></div>
        <div className="space-y-2"><Label htmlFor="proxy-username">用户名（可选）</Label><Input id="proxy-username" maxLength={draft.protocol === "socks5" ? 255 : 4096} autoComplete="off" autoCapitalize="none" spellCheck={false} value={draft.username} disabled={saving} aria-invalid={!!fieldError("username")} onChange={(event) => patch("username", event.target.value)} />{fieldError("username") && <p className="text-xs text-destructive">{fieldError("username")}</p>}</div>
        <div className="space-y-2"><Label htmlFor="proxy-password">密码</Label><Input id="proxy-password" type="password" maxLength={draft.protocol === "socks5" ? 255 : 4096} autoComplete="new-password" value={draft.password} disabled={saving} placeholder={item?.hasPassword && !passwordRequired ? "已配置；留空保持当前密码" : draft.username ? "填写代理密码" : "无用户名时不需要"} aria-invalid={!!fieldError("password")} onChange={(event) => patch("password", event.target.value)} />{fieldError("password") && <p className="text-xs text-destructive">{fieldError("password")}</p>}{item?.hasPassword && !passwordRequired && <p className="text-xs text-muted-foreground">密码已配置，不会回填；留空保持当前密码。</p>}</div>
        <div className="space-y-2"><Label htmlFor="proxy-note">备注</Label><Textarea id="proxy-note" maxLength={1000} value={draft.note} disabled={saving} onChange={(event) => patch("note", event.target.value)} placeholder="位置、供应商或内部用途（不建议填写密码等秘密）" />{fieldError("note") && <p className="text-xs text-destructive">{fieldError("note")}</p>}</div>
        <label htmlFor="proxy-enabled" className="flex min-h-11 items-start gap-3"><input id="proxy-enabled" type="checkbox" checked={draft.enabled} disabled={saving} onChange={(event) => patch("enabled", event.target.checked)} /><span className="text-sm">启用代理<span className="mt-1 block text-xs text-muted-foreground">停用代理时，服务端会将关联邮箱账号一起停用；重新启用代理不会自动启用邮箱账号。</span></span></label>
        {item && item.accountCount > 0 && <p className="rounded-md bg-muted p-3 text-sm">当前关联 {item.accountCount} 个邮箱账号。变更连接身份将使旧检测结果失效；若关联账号正在发送，服务端会拒绝整次保存。</p>}
        {error && <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
        <p className="text-xs text-muted-foreground">HTTP CONNECT / SOCKS5 代理认证本身不加密。只填写代理服务凭据，不要与 SMTP 邮箱密码混用。代理地址不代表已验证公网出口 IP。</p>
        <Link className="text-sm text-primary underline underline-offset-2" href="/accounts">返回发件账号</Link>
      </form>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t bg-muted/50 p-4"><Button variant="outline" disabled={saving} onClick={requestClose}>取消</Button><Button type="submit" form="proxy-editor-form" disabled={saving}>{saving && <LoaderCircle aria-hidden="true" className="animate-spin" />}{saving ? "正在保存…" : item ? "保存修改" : "添加代理"}</Button></div>
    </DialogContent></Dialog>
    <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>丢弃未保存的代理配置？</AlertDialogTitle><AlertDialogDescription>当前代理地址、认证密码和备注将从此草稿清除；已保存配置不受影响。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>继续编辑</AlertDialogCancel><Button variant="destructive" onClick={onClose}>丢弃并关闭</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </>;
}
