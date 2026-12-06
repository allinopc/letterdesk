"use client";

import { Label } from "@/components/ui/label";

export type ProxyItem = {
  id: string;
  name: string;
  note: string;
  enabled: boolean;
  version: number;
  protocol: "http" | "socks5";
  host: string;
  port: number;
  username: string;
  hasPassword: boolean;
  accountCount: number;
  createdAt: string;
  updatedAt: string;
};

export function proxyEndpoint(proxy: Pick<ProxyItem, "protocol" | "host" | "port">) {
  const host = proxy.host.includes(":") && !proxy.host.startsWith("[") ? `[${proxy.host}]` : proxy.host;
  return `${proxy.protocol === "http" ? "HTTP CONNECT" : "SOCKS5"} ${host}:${proxy.port}`;
}

export function ProxySelector({
  value,
  proxies,
  disabled = false,
  loading = false,
  error,
  legacy = false,
  onChange,
}: {
  value: string | null;
  proxies: ProxyItem[];
  disabled?: boolean;
  loading?: boolean;
  error?: string;
  legacy?: boolean;
  onChange: (value: string | null) => void;
}) {
  const selected = proxies.find((proxy) => proxy.id === value);
  return <fieldset className="min-w-0 space-y-3 border-t pt-4" disabled={disabled || loading || !!error}>
    <legend className="pr-2 font-medium">发信代理库</legend>
    <div className="space-y-2"><Label htmlFor="account-proxy-library">代理出口</Label><select id="account-proxy-library" className="h-10 w-full min-w-0 rounded-sm border border-input bg-card px-3 text-sm" value={value ?? ""} onChange={(event) => onChange(event.target.value === "__unset__" ? "__unset__" : event.target.value || null)}>
      {value === "__unset__" && <option value="__unset__">请选择代理或直连…</option>}
      <option value="">服务器直连</option>
      {legacy && value === "__legacy__" && <option value="__legacy__">现有未纳管代理（保持不变）</option>}
      {value && value !== "__legacy__" && !proxies.some((proxy) => proxy.id === value) && <option value={value}>当前代理绑定（暂不可读取，保持不变）</option>}
      {proxies.map((proxy) => <option key={proxy.id} value={proxy.id} disabled={!proxy.enabled && proxy.id !== value}>{proxy.name} · {proxyEndpoint(proxy)}{proxy.enabled ? "" : " · 已停用"}</option>)}
    </select></div>
    {loading && <p role="status" className="text-xs text-muted-foreground">正在加载代理库…</p>}
    {error && <p role="alert" className="text-xs text-destructive">代理库读取失败：{error}。为保留现有配置，绑定选择已锁定；可稍后重试。</p>}
    {legacy && !selected && value && <p className="rounded-md bg-muted p-3 text-xs text-muted-foreground">此账号仍使用旧的独立代理配置，保存其他字段会保留它。选择代理库条目或服务器直连会明确替换旧配置。</p>}
    {selected && <p className={`text-xs ${selected.enabled ? "text-muted-foreground" : "text-destructive"}`}>{selected.enabled ? `使用 ${proxyEndpoint(selected)} · 关联账号 ${selected.accountCount} 个。` : `此代理已停用，当前账号保留该绑定但不能用于新的发送。`}</p>}
    {legacy && value === "__legacy__" && <p className="rounded-md bg-muted p-3 text-xs text-muted-foreground">此邮箱仍保留旧版独立代理配置。保存其他字段不会改动它；请选择 IP 代理库条目或服务器直连，以明确更换代理来源。</p>}
    {!error && !loading && !proxies.some((proxy) => proxy.enabled) && <p className="text-xs text-muted-foreground">暂无可分配的启用代理。</p>}
    <a className="inline-flex min-h-9 items-center text-sm text-primary underline underline-offset-2" href="/proxies">前往 IP 代理管理</a>
  </fieldset>;
}
