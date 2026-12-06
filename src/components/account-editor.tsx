"use client";

import { useEffect, useRef, useState, type FormEvent, type HTMLInputTypeAttribute } from "react";
import { LoaderCircle, X } from "lucide-react";
import { toast } from "sonner";
import { ACCOUNT_INTERVAL_ERROR, accountIntervalMsToSeconds, accountIntervalSecondsToMs } from "@/lib/account-interval";
import { isValidEmail, isValidHost } from "@/lib/account-batch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import type { Account } from "@/components/account-check-result";
import { ProxySelector, type ProxyItem } from "@/components/proxy-selector";
import { SMTP_PROVIDERS, detectSmtpProvider, type SmtpProvider } from "@/lib/smtp-providers";
import { DEFAULT_CHECK_SETTINGS, type AccountCheckSettingsValue } from "@/components/account-check-settings";
import type { AccountGroup } from "@/components/account-group-manager";

type AccountForm = {
  name: string; email: string; host: string; port: string; secure: boolean; authUser: string; authPass: string;
  replyTo: string; dailyLimit: string; hourlyLimit: string; sendIntervalSeconds: string; weight: string; enabled: boolean;
};
type TextField = Exclude<keyof AccountForm, "secure" | "enabled">;
function initialForm(account: Account | null): AccountForm {
  return {
    name: account?.name ?? "", email: account?.email ?? "", host: account?.host ?? "",
    port: String(account?.port ?? 465), secure: account?.secure ?? true, authUser: account?.authUser ?? "", authPass: "",
    replyTo: account?.replyTo ?? "", dailyLimit: String(account?.dailyLimit ?? 500), hourlyLimit: String(account?.hourlyLimit ?? 50),
    sendIntervalSeconds: account ? accountIntervalMsToSeconds(account.sendInterval) : "3", weight: String(account?.weight ?? 1), enabled: account?.enabled ?? false,
  };
}
function validate(form: AccountForm, account: Account | null): Partial<Record<TextField, string>> {
  const errors: Partial<Record<TextField, string>> = {};
  if (!form.name.trim() || form.name.length > 200) errors.name = "请填写名称，最多 200 个字符。";
  if (!isValidEmail(form.email.trim())) errors.email = "请输入有效邮箱地址。";
  if (!isValidHost(form.host.trim())) errors.host = "请输入 SMTP 域名或 IP，不含协议或端口。";
  if (!form.authUser.trim() || form.authUser.length > 320) errors.authUser = "请填写认证用户，最多 320 个字符。";
  if ((!account?.hasAuthPass && !form.authPass.length) || form.authPass.length > 16384 || /[\r\n\x00]/.test(form.authPass) || /^enc:/i.test(form.authPass)) errors.authPass = "请填写有效的 SMTP 密码或授权码。";
  if (form.replyTo.trim() && !isValidEmail(form.replyTo.trim())) errors.replyTo = "请输入有效回复邮箱，或留空。";
  for (const [field, min, max] of [["port", 1, 65535], ["dailyLimit", 0, 2147483647], ["hourlyLimit", 0, 2147483647], ["weight", 1, 10000]] as const) {
    if (!form[field].trim() || !Number.isInteger(Number(form[field])) || Number(form[field]) < min || Number(form[field]) > max) errors[field] = `请输入 ${min}–${max} 的整数。`;
  }
  if (accountIntervalSecondsToMs(form.sendIntervalSeconds) === null) errors.sendIntervalSeconds = ACCOUNT_INTERVAL_ERROR;
  return errors;
}
export function AccountEditor({ account, onClose, onSaved, groups = [], checkSettings = DEFAULT_CHECK_SETTINGS }: {
  account: Account | null;
  groups?: AccountGroup[];
  checkSettings?: AccountCheckSettingsValue;
  onClose: () => void;
  onSaved: (saved: Account | null, autoCheck: boolean) => Promise<void>;
}) {
  const [baseline] = useState(() => initialForm(account));
  const [form, setForm] = useState(baseline);
  const initialProxyId = account?.proxyId ?? (account?.proxy ? "__legacy__" : null);
  const [proxyId, setProxyId] = useState<string | null>(initialProxyId);
  const [proxyBaseline] = useState(initialProxyId);
  const [proxies, setProxies] = useState<ProxyItem[]>([]);
  const [proxyLoading, setProxyLoading] = useState(true);
  const [proxyLoadError, setProxyLoadError] = useState("");
  const [autoCheck, setAutoCheck] = useState(checkSettings.checkAfterSave);
  const [groupId, setGroupId] = useState(account?.groupId ?? "");
  const [providerId, setProviderId] = useState(account?.provider?.id ?? "");
  const manualConnection = useRef(new Set<string>());
  function applyProvider(provider: SmtpProvider, force = false) {
    setProviderId(provider.id);
    setForm((current) => ({ ...current, ...Object.fromEntries(Object.entries({ host: provider.host, port: String(provider.port), secure: provider.secure }).filter(([key]) => force || !manualConnection.current.has(key))) }));
  }
  function changeText(field: TextField, value: string) {
    if (["host", "port", "authUser"].includes(field)) manualConnection.current.add(field);
    setForm((current) => ({ ...current, [field]: value, ...(field === "email" && !account && !manualConnection.current.has("authUser") ? { authUser: value.trim() } : {}), ...(field === "email" && !account && (!current.name || current.name === current.email.trim()) ? { name: value.trim() } : {}) }));
    if (field === "email" && !account) {
      const provider = detectSmtpProvider(value);
      if (provider) applyProvider(provider);
      else { setProviderId(""); setForm((current) => ({ ...current, ...(!manualConnection.current.has("host") ? { host: "" } : {}) })); }
    }
    setError("");
  }
  const selectedProvider = SMTP_PROVIDERS.find((provider) => provider.id === providerId);
  const [touched, setTouched] = useState<Partial<Record<TextField, boolean>>>({});
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveStage, setSaveStage] = useState("正在保存…");
  const [error, setError] = useState("");
  const [discardOpen, setDiscardOpen] = useState(false);
  const lock = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const errors = validate(form, account);
  const dirty = JSON.stringify(form) !== JSON.stringify(baseline) || proxyId !== proxyBaseline || groupId !== (account?.groupId ?? "");
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
    fetch("/api/proxies", { cache: "no-store", signal: AbortSignal.timeout(15000) })
      .then(async (response) => {
        if (!response.ok) throw new Error("proxy list");
        const data: unknown = await response.json();
        if (!Array.isArray(data)) throw new Error("proxy list");
        if (active) { setProxies(data as ProxyItem[]); setProxyLoadError(""); }
      })
      .catch(() => { if (active) setProxyLoadError("代理列表暂不可用"); })
      .finally(() => { if (active) setProxyLoading(false); });
    }, 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, []);
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => { if (dirty || lock.current) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", guard); return () => window.removeEventListener("beforeunload", guard);
  }, [dirty]);
  function requestClose() {
    if (lock.current) return;
    if (dirty) setDiscardOpen(true); else onClose();
  }
  function input(field: TextField, label: string, options: { type?: HTMLInputTypeAttribute; required?: boolean; min?: number; max?: number; step?: number; placeholder?: string; help?: string; maxLength?: number } = {}) {
    const invalid = (submitted || touched[field]) && errors[field];
    const id = `account-${field}`;
    return <div className="min-w-0 space-y-2">
      <Label htmlFor={id}>{label}{options.required ? " *" : ""}</Label>
      <Input id={id} name={field} type={options.type ?? "text"} value={form[field]} disabled={saving}
        required={options.required} min={options.min} max={options.max} step={options.step} maxLength={options.maxLength}
        placeholder={options.placeholder} autoComplete={field === "authPass" ? "new-password" : "off"}
        autoCapitalize="none" spellCheck={false} aria-invalid={!!invalid} aria-describedby={invalid ? `${id}-error` : options.help ? `${id}-help` : undefined}
        onBlur={() => setTouched((current) => ({ ...current, [field]: true }))}
        onChange={(event) => changeText(field, event.target.value)} />
      {invalid && <p id={`${id}-error`} className="text-xs text-destructive">{invalid}</p>}
      {options.help && <p id={`${id}-help`} className="text-xs text-muted-foreground">{options.help}</p>}
    </div>;
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current) return;
    setSubmitted(true); setError("");
    const firstError = Object.keys(errors)[0];
    if (firstError) { formRef.current?.querySelector<HTMLInputElement>(`#account-${firstError}`)?.focus(); return; }
    const proxyChanged = proxyId !== proxyBaseline;
    if (proxyChanged && (proxyLoadError || proxyLoading)) { setError("代理列表未能加载，无法安全更改代理绑定。请刷新后重试；现有绑定不会被修改。"); return; }
    if (proxyChanged && proxyId === "__legacy__") { setError("该账号仍使用旧版代理设置。请先在代理库创建对应代理，再选择其条目或明确改为直连。"); return; }
    const { sendIntervalSeconds, authPass, ...rest } = form;
    const payload = {
      ...rest, name: form.name.trim(), email: form.email.trim(), host: form.host.trim(), authUser: form.authUser.trim(),
      replyTo: form.replyTo.trim() || null, port: Number(form.port), dailyLimit: Number(form.dailyLimit), hourlyLimit: Number(form.hourlyLimit),
      weight: Number(form.weight), sendInterval: accountIntervalSecondsToMs(sendIntervalSeconds), ...(authPass.length ? { authPass } : {}),
      groupId: groupId || null,
      ...(proxyChanged || !account ? { proxyId } : {}),
    };
    const connectionChanged = !account || ["email", "host", "authUser"].some((key) => payload[key as "email" | "host" | "authUser"] !== account[key as "email" | "host" | "authUser"])
      || payload.port !== account.port || payload.secure !== account.secure || authPass.length > 0 || proxyChanged;
    lock.current = true; setSaving(true); setSaveStage("正在保存…");
    let persisted = false;
    try {
      const response = await fetch(account ? `/api/accounts/${encodeURIComponent(account.id)}` : "/api/accounts", {
        method: account ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(30000),
      });
      if (!response.ok) {
        setError(response.status === 401 ? "登录已失效，请重新登录后保存。当前草稿已保留。" : "保存未完成，请检查配置后重试。当前草稿已保留。"); return;
      }
      persisted = true;
      const data = await response.json().catch(() => null);
      const saved = data && typeof data.id === "string" ? data as Account : null;
      setForm((current) => ({ ...current, authPass: "" }));
      toast.success(account ? "账号已更新" : "账号已添加");
      const shouldCheck = autoCheck && connectionChanged && !!saved;
      setSaveStage(shouldCheck ? "账号已保存，正在检测 SMTP 连接与认证…" : "账号已保存，正在刷新列表…");
      await onSaved(saved, shouldCheck);
      if (!saved) toast.warning("账号已保存，但响应不完整，请刷新列表核对；未自动检测。");
      onClose();
    } catch {
      if (persisted) { toast.warning("账号已保存，后续检测或刷新未完成，请在列表核对。"); onClose(); }
      else setError("网络或响应异常，暂不能确认保存结果。草稿已保留；请先刷新列表核对，避免重复添加。");
    } finally { lock.current = false; setSaving(false); }
  }
  return <>
    <Dialog open onOpenChange={(next) => { if (!next) requestClose(); }}>
      <DialogContent showCloseButton={false} className="flex h-[90dvh] min-h-0 max-h-[90dvh] min-w-0 flex-col overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="shrink-0 border-b p-4 pr-12"><DialogTitle>{account ? "编辑发件账号" : "添加发件账号"}</DialogTitle><DialogDescription>配置 SMTP 连接与发送参数。检测不发邮件；明确失败会自动停用，超时或网络中断保持原启用状态。</DialogDescription></DialogHeader>
        <Button variant="ghost" size="icon" aria-label="关闭账号编辑" disabled={saving} className="absolute right-2 top-2" onClick={requestClose}><X aria-hidden="true" /></Button>
        <form ref={formRef} id="account-editor-form" className="min-h-0 min-w-0 flex-1 space-y-6 overflow-y-auto p-4" noValidate onSubmit={submit}>
          <fieldset disabled={saving} className="space-y-4"><legend className="mb-4 font-medium">账号信息</legend>
            <div className="grid gap-4 sm:grid-cols-2">{input("name", "名称", { required: true, maxLength: 200, placeholder: "企业邮箱主账号" })}{input("email", "发件邮箱", { type: "email", required: true, maxLength: 320, placeholder: "sender@example.com" })}</div>
            <div className="space-y-2"><Label htmlFor="account-group">账号分组</Label><select id="account-group" className="h-11 w-full rounded-sm border border-input bg-card px-3" value={groupId} onChange={(event) => setGroupId(event.target.value)}><option value="">未分组</option>{groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select></div>
            {input("replyTo", "回复地址（可选）", { type: "email", maxLength: 320, placeholder: "reply@example.com" })}
          </fieldset>
          <fieldset disabled={saving} className="space-y-4 border-t pt-4"><legend className="pr-2 font-medium">SMTP 连接与认证</legend>
            <div className="space-y-2"><Label htmlFor="account-provider">邮箱平台</Label><select id="account-provider" className="h-11 w-full rounded-sm border border-input bg-card px-3" value={providerId} onChange={(event) => { const provider = SMTP_PROVIDERS.find((item) => item.id === event.target.value); if (provider) { applyProvider(provider, true); ["host", "port", "secure"].forEach((key) => manualConnection.current.add(key)); } else setProviderId(""); }}><option value="">自定义 SMTP / 选择平台</option>{SMTP_PROVIDERS.map((provider) => <option key={provider.id} value={provider.id}>{provider.label}</option>)}</select><p className="text-xs text-muted-foreground">{selectedProvider ? `${selectedProvider.note}${selectedProvider.authMode === "oauth2" ? " 本工具当前使用账号密码认证，不支持该平台要求的 OAuth 登录。" : ""}` : "未知邮箱后缀不会猜测 SMTP 主机。请选择平台，或填写下方连接参数。"}{account ? " 编辑已有账号时不会随邮箱变化覆盖连接参数；选择平台会应用对应配置。" : " 已手动修改的连接字段不会随邮箱变化覆盖。"}</p></div>
            <div className="grid gap-4 sm:grid-cols-3"><div className="sm:col-span-2">{input("host", "SMTP 主机", { required: true, maxLength: 253 })}</div>{input("port", "端口", { type: "number", required: true, min: 1, max: 65535, step: 1 })}</div>
            <label htmlFor="account-secure" className="flex min-h-11 items-center gap-3"><input id="account-secure" type="checkbox" checked={form.secure} onChange={(event) => { manualConnection.current.add("secure"); setForm({ ...form, secure: event.target.checked }); }} />SSL/TLS 直连（465）；关闭时使用 STARTTLS（通常 587）</label>
            <div className="grid gap-4 sm:grid-cols-2">{input("authUser", "认证用户", { required: true, maxLength: 320, placeholder: "通常与发件邮箱相同" })}{input("authPass", "密码 / 授权码", { type: "password", required: !account?.hasAuthPass, help: account?.hasAuthPass ? "已配置密码；留空保持原密码，输入新值才会替换。" : "填写邮箱服务商提供的 SMTP 密码或授权码。" })}</div>
          </fieldset>
          <ProxySelector value={proxyId} proxies={proxies} loading={proxyLoading} error={proxyLoadError} legacy={!!account?.proxy && !account.proxyId} disabled={saving} onChange={(next) => { setProxyId(next); setError(""); }} />
          <fieldset disabled={saving} className="space-y-4 border-t pt-4"><legend className="pr-2 font-medium">发送参数</legend>
            <div className="grid gap-4 sm:grid-cols-2">{input("dailyLimit", "每日限额", { type: "number", min: 0, max: 2147483647, step: 1 })}{input("hourlyLimit", "每小时限额", { type: "number", min: 0, max: 2147483647, step: 1 })}{input("sendIntervalSeconds", "发送间隔（秒）", { type: "number", min: 1, max: 86400, step: 0.001 })}{input("weight", "权重", { type: "number", min: 1, max: 10000, step: 1 })}</div>
            <p className="text-xs text-muted-foreground">间隔为 1–86400 秒，最多 3 位小数；实际发送间隔取账号与任务设置中的较大值。</p>
            <label htmlFor="account-enabled" className="flex min-h-11 items-start gap-3"><input id="account-enabled" className="mt-1" type="checkbox" checked={form.enabled} onChange={(event) => setForm({ ...form, enabled: event.target.checked })} /><span>启用此账号<span className="mt-1 block text-xs text-muted-foreground">{account ? "保持当前启用设置；修改后，已有发送任务可能使用此账号。" : "新账号默认禁用。勾选保存后，已有发送任务可能使用此账号。"}</span></span></label>
          </fieldset>
          <label htmlFor="account-auto-check" className="flex min-h-11 items-start gap-3 rounded-md bg-muted p-3"><input id="account-auto-check" className="mt-1" type="checkbox" disabled={saving} checked={autoCheck} onChange={(event) => setAutoCheck(event.target.checked)} /><span>保存后自动检测 SMTP 连接与认证<span className="mt-1 block text-xs text-muted-foreground">建立 SMTP 连接并认证，明确失败会自动停用账号。仅连接配置变化后检测；{checkSettings.autoEnableOnPass ? "通过后将自动启用，可能被已排队任务使用。" : "通过后保持启用状态。"}</span></span></label>
          {error && <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
        </form>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t bg-muted/50 p-4">
          {saving && <p role="status" className="min-w-0 flex-1 text-xs text-muted-foreground">{saveStage}请等待结果。</p>}
          <Button variant="outline" disabled={saving} onClick={requestClose}>取消</Button><Button type="submit" form="account-editor-form" disabled={saving}>{saving && <LoaderCircle aria-hidden="true" className="animate-spin" />}{saving ? "处理中…" : account ? "保存修改" : "添加账号"}</Button>
        </div>
      </DialogContent>
    </Dialog>
    <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>丢弃未保存的账号配置？</AlertDialogTitle><AlertDialogDescription>关闭后将清除当前草稿，包括输入的密码或授权码。已保存的账号不受影响。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>继续编辑</AlertDialogCancel><Button variant="destructive" onClick={onClose}>丢弃并关闭</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </>;
}
