"use client";

import { isValidHost } from "@/lib/account-batch";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

export type AccountProxy = { protocol: "http" | "socks5"; host: string; port: number; username: string; hasPassword: boolean };
export type ProxyPayload = { protocol: "http" | "socks5"; host: string; port: number; username: string; password?: string } | null;
export type ProxyForm = { enabled: boolean; protocol: "http" | "socks5"; host: string; port: string; username: string; password: string };
type ProxyField = "host" | "port" | "username" | "password";
export type ProxyErrors = Partial<Record<ProxyField, string>>;
export function initialProxyForm(proxy?: AccountProxy | null): ProxyForm {
  return { enabled: !!proxy, protocol: proxy?.protocol ?? "http", host: proxy?.host ?? "", port: String(proxy?.port ?? 8080), username: proxy?.username ?? "", password: "" };
}
function sameIdentity(form: ProxyForm, proxy?: AccountProxy | null) {
  return !!proxy && form.protocol === proxy.protocol && form.host.trim().toLowerCase() === proxy.host.trim().toLowerCase()
    && Number(form.port) === proxy.port && form.username.trim() === proxy.username;
}
export function proxyFormChanged(form: ProxyForm, proxy?: AccountProxy | null) {
  return form.enabled ? !sameIdentity(form, proxy) || !!form.password : !!proxy;
}
export function proxyPayload(form: ProxyForm): ProxyPayload {
  return form.enabled ? { protocol: form.protocol, host: form.host.trim(), port: Number(form.port), username: form.username.trim(), ...(form.password ? { password: form.password } : {}) } : null;
}
export function validateProxyForm(form: ProxyForm, proxy?: AccountProxy | null): ProxyErrors {
  if (!form.enabled) return {};
  const errors: ProxyErrors = {};
  if (!isValidHost(form.host.trim())) errors.host = "请输入代理域名或 IP，不含协议、用户名或端口。";
  if (!/^\d+$/.test(form.port) || Number(form.port) < 1 || Number(form.port) > 65535) errors.port = "请输入 1–65535 的整数端口。";
  if (new TextEncoder().encode(form.username.trim()).length > (form.protocol === "socks5" ? 255 : 4096) || /[\x00-\x1f\x7f]/.test(form.username)) errors.username = "代理用户名格式无效或超过协议长度限制。";
  if (form.protocol === "http" && form.username.includes(":")) errors.username = "HTTP代理用户名不能包含冒号。";
  if (!form.username.trim() && form.password) errors.password = "请先填写代理用户名，或清空代理密码。";
  else if (form.username.trim() && !form.password && !(sameIdentity(form, proxy) && proxy?.hasPassword)) errors.password = "请填写本次代理密码；更换代理地址或用户名后必须重新填写。";
  else if (new TextEncoder().encode(form.password).length > (form.protocol === "socks5" ? 255 : 4096) || /[\x00-\x1f\x7f]/.test(form.password) || /^enc:/i.test(form.password)) errors.password = "请输入有效代理密码。";
  if (form.protocol === "socks5" && new TextEncoder().encode(form.username.trim()).length > 255) errors.username = "SOCKS5 用户名最多 255 字节。";
  if (form.protocol === "socks5" && new TextEncoder().encode(form.password).length > 255) errors.password = "SOCKS5 密码最多 255 字节。";
  return errors;
}
export function proxyLabel(proxy?: AccountProxy | null) {
  if (!proxy) return "直连";
  const host = proxy.host.includes(":") && !proxy.host.startsWith("[") ? `[${proxy.host}]` : proxy.host;
  return `${proxy.protocol === "http" ? "HTTP" : "SOCKS5"} ${host}:${proxy.port}`;
}
export function AccountProxyFields({ value, onChange, original, disabled = false, submitted = false, idPrefix = "account-proxy", batch = false }: {
  value: ProxyForm; onChange: (value: ProxyForm) => void; original?: AccountProxy | null; disabled?: boolean; submitted?: boolean; idPrefix?: string; batch?: boolean;
}) {
  const errors = validateProxyForm(value, original);
  const retaining = sameIdentity(value, original) && original?.hasPassword;
  function change(field: keyof ProxyForm, next: string | boolean) {
    const identityChanged = ["protocol", "host", "port", "username"].includes(field);
    onChange({ ...value, [field]: next, ...(identityChanged ? { password: "" } : {}) });
  }
  function input(field: ProxyField, label: string, options: { type?: string; placeholder?: string; maxLength?: number } = {}) {
    const id = `${idPrefix}-${field}`;
    const error = submitted ? errors[field] : undefined;
    return <div className="min-w-0 space-y-2"><Label htmlFor={id}>{label}</Label><Input id={id} name={id} type={options.type ?? "text"} value={value[field]} disabled={disabled} autoComplete={field === "password" ? "new-password" : "off"} autoCapitalize="none" spellCheck={false} maxLength={options.maxLength} inputMode={field === "port" ? "numeric" : undefined} placeholder={options.placeholder} aria-invalid={!!error} aria-describedby={error ? `${id}-error` : undefined} onChange={(event) => change(field, event.target.value)} />{error && <p id={`${id}-error`} className="text-xs text-destructive">{error}</p>}</div>;
  }
  return <fieldset disabled={disabled} className="min-w-0 space-y-4 border-t pt-4"><legend className="pr-2 font-medium">发信出口 / 代理</legend>
    <div className="flex min-h-11 items-center gap-3"><Switch id={`${idPrefix}-enabled`} checked={value.enabled} disabled={disabled} onCheckedChange={(enabled) => onChange({ ...value, enabled })} /><Label htmlFor={`${idPrefix}-enabled`}>使用发信代理</Label></div>
    {value.enabled ? <>
      <div className="space-y-2"><Label htmlFor={`${idPrefix}-protocol`}>代理协议</Label><select id={`${idPrefix}-protocol`} value={value.protocol} disabled={disabled} className="h-10 w-full rounded-sm border border-input bg-card px-3 text-sm" onChange={(event) => change("protocol", event.target.value)}><option value="http">HTTP CONNECT</option><option value="socks5">SOCKS5</option></select></div>
      <div className="grid min-w-0 gap-4 sm:grid-cols-3"><div className="sm:col-span-2">{input("host", "代理主机或 IP *", { maxLength: 253, placeholder: "proxy.example.com" })}</div>{input("port", "代理端口 *", { maxLength: 5, placeholder: "8080" })}</div>
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">{input("username", "代理用户名（可选）", { maxLength: 255 })}{input("password", "代理密码", { type: "password", placeholder: retaining ? "已配置；留空保持原密码" : "有用户名时必须填写" })}</div>
      <p className="text-xs text-muted-foreground">{batch ? "批量分配不会复用任何账号的旧代理密码；有用户名时必须填写本次新密码。" : retaining ? "密码不会回填；同一代理地址和用户名下留空保持原密码。清空用户名可移除代理认证。" : "更换协议、地址、端口或用户名后，须重新填写代理密码；清空用户名表示不使用认证。"}</p>
      <p className="text-xs text-muted-foreground">代理服务需支持 SMTP 端口。配置地址不是已验证的公网出口 IP；代理失败不会改为直连。HTTP CONNECT / SOCKS5 代理认证本身不加密，请使用可信网络与服务，勿把 SMTP 密码误填为代理密码。</p>
    </> : <p className={original || batch ? "rounded-md bg-destructive/10 p-3 text-xs text-destructive" : "text-xs text-muted-foreground"}>{original || batch ? "保存后将移除发信代理，改为服务器直连 SMTP。已有发送任务可能使用新的连接方式。" : "默认使用服务器直连 SMTP；开启后可指定发信代理地址。"}</p>}
  </fieldset>;
}
