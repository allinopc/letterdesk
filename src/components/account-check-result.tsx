"use client";

import { Badge } from "@/components/ui/badge";
import type { AccountProxy } from "@/components/account-proxy-fields";

export type ConnectionCheck = {
  state: "none" | "passed" | "failed" | "unknown" | "stale";
  checkedAt: string | null;
  code: string | null;
  phase: string | null;
  message: string;
  autoDisabled?: boolean;
  autoEnabled?: boolean;
};
export interface Account {
  id: string; name: string; email: string; host: string; port: number; secure: boolean;
  authUser: string; hasAuthPass: boolean; replyTo: string | null;
  dailyLimit: number; hourlyLimit: number; sendInterval: number; weight: number;
  enabled: boolean; todaySent: number; todaySentDate: string | null; createdAt: string;
  connectionCheck?: ConnectionCheck;
  lastSuccessfulSendAt?: string | null;
  proxy?: AccountProxy | null;
  proxyId?: string | null;
  proxyName?: string | null;
  proxyEnabled?: boolean | null;
  groupId?: string | null;
  group?: { id: string; name: string } | null;
  provider?: { id: string; label: string; host: string; port: number; secure: boolean; authMode: "password" | "app-password" | "oauth2"; note: string } | null;
  disabledByCheck?: boolean;
}
export type AccountCheckOutcome = {
  check: ConnectionCheck | null;
  passed: boolean;
  started: boolean;
  message: string;
  autoDisabled: boolean;
  autoEnabled: boolean;
};
const labels: Record<ConnectionCheck["state"], string> = {
  none: "未检测", passed: "检测通过", failed: "检测失败", unknown: "结果未知", stale: "配置已变更",
};
export function accountCheckState(account: Pick<Account, "connectionCheck">) {
  return account.connectionCheck?.state ?? "none";
}
export function readConnectionCheck(value: unknown): ConnectionCheck | null {
  if (!value || typeof value !== "object") return null;
  const data = value as Record<string, unknown>;
  if (typeof data.state !== "string" || !Object.hasOwn(labels, data.state)) return null;
  return {
    state: data.state as ConnectionCheck["state"],
    checkedAt: typeof data.checkedAt === "string" && Number.isFinite(Date.parse(data.checkedAt)) ? data.checkedAt : null,
    code: typeof data.code === "string" ? data.code.slice(0, 80) : null,
    phase: typeof data.phase === "string" ? data.phase.slice(0, 80) : null,
    message: typeof data.message === "string" ? data.message.slice(0, 500) : "暂无检测详情。",
    autoDisabled: data.autoDisabled === true,
    autoEnabled: data.autoEnabled === true,
  };
}
function unknownCheck(message: string): ConnectionCheck {
  return { state: "unknown", checkedAt: null, code: null, phase: null, message };
}
export async function testAccountConnection(id: string): Promise<AccountCheckOutcome> {
  try {
    const response = await fetch(`/api/accounts/${encodeURIComponent(id)}?action=test`, {
      method: "POST", cache: "no-store", signal: AbortSignal.timeout(25000),
    });
    if (!response.ok) {
      const message = response.status === 429 ? "检测过于频繁，本次未发起，请稍后手动重测。"
        : response.status === 409 ? "账号正忙，本次未发起，请稍后手动重测。"
        : response.status === 401 ? "登录已失效，未能确认检测结果。"
        : "检测请求未完成，未能确认结果，请稍后手动重测。";
      const notStarted = response.status === 429 || response.status === 409 || response.status === 401;
      return { check: notStarted ? null : unknownCheck(message), passed: false, started: !notStarted, message, autoDisabled: false, autoEnabled: false };
    }
    const body = await response.json();
    const passed = body?.success === true;
    const supplied = readConnectionCheck(body?.connectionCheck);
    const check = supplied && (passed ? supplied.state === "passed" : supplied.state !== "passed")
      ? supplied : unknownCheck("检测响应不完整，无法确认连接与认证结果，请手动重测。");
    const autoDisabled = body?.autoDisabled === true || supplied?.autoDisabled === true;
    const autoEnabled = check.state === "passed" && (body?.autoEnabled === true || supplied?.autoEnabled === true);
    check.autoDisabled = autoDisabled; check.autoEnabled = autoEnabled;
    const message = check.state === "passed" ? `${check.message}${autoEnabled ? " 本次检测后已自动启用。" : " 启用状态保持不变。"}` : check.message;
    return { check, passed: passed && check.state === "passed", started: true, message, autoDisabled, autoEnabled };
  } catch {
    const message = "连接检测超时或网络中断，结果未知。请刷新记录后再决定是否重测。";
    return { check: unknownCheck(message), passed: false, started: true, message, autoDisabled: false, autoEnabled: false };
  }
}
export function AccountActivityTime({ value, empty }: { value?: string | null; empty: string }) {
  const date = value ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) return <span className="text-muted-foreground">{empty}</span>;
  const formatted = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(date);
  const [day, clock] = formatted.split(" ");
  return <time className="tabular-nums" dateTime={date.toISOString()} title="北京时间（UTC+8）"><span className="whitespace-nowrap">{day}</span>{" "}<span className="whitespace-nowrap">{clock}</span></time>;
}
export function AccountCheckResult({ check, busy = false, compact = false, showTime = true }: { check?: ConnectionCheck | null; busy?: boolean; compact?: boolean; showTime?: boolean }) {
  const state = check?.state ?? "none";
  const proxyFailure = (state === "failed" || state === "unknown") && (check?.phase?.toUpperCase() === "PROXY" || /^PROXY[_-]/i.test(check?.code ?? ""));
  const detail = busy ? "正在按配置连接出口并验证 SMTP 认证，不会发送邮件。" : check?.message || "暂无近期检测记录。";
  return <div className={`min-w-0 ${compact ? "space-y-1" : "space-y-2"} text-sm`} role="status" aria-live="polite">
    <Badge variant={state === "passed" ? "default" : state === "failed" ? "destructive" : "secondary"}>
      {busy ? "检测中…" : labels[state]}
    </Badge>
    {check?.autoDisabled && <span className="ml-1 inline-flex rounded-full bg-destructive/10 px-2 py-1 text-[10px] font-medium text-destructive">已自动停用</span>}
    {!busy && state === "passed" && <p className="text-xs text-muted-foreground">{check?.autoEnabled ? "本次检测后已自动启用" : "启用状态保持不变"}</p>}
    {!busy && proxyFailure && <p className="text-xs font-medium text-destructive">代理连接阶段异常</p>}
    <p className={`${compact ? "line-clamp-2" : ""} break-words text-xs text-muted-foreground`} title={compact ? detail : undefined}>
      {detail}
    </p>
    {!compact && !busy && state === "passed" && <p className="text-xs text-muted-foreground">连接与认证通过不代表已验证公网出口 IP 或邮件最终送达。</p>}
    {showTime && <p className="text-xs text-muted-foreground">上次可用性检测时间：<br /><AccountActivityTime value={check?.checkedAt} empty="暂无检测记录" /></p>}
  </div>;
}
