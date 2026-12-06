import { CredentialError } from "./credentials";
import { validateAccountProxyInput, type AccountProxyInput } from "./account-proxy";

export interface AccountInput {
  name?: string; email?: string; host?: string; authUser?: string; authPass?: string;
  port?: number; dailyLimit?: number; hourlyLimit?: number; sendInterval?: number; weight?: number;
  secure?: boolean; enabled?: boolean; clearAuthPass?: boolean; replyTo?: string | null; requirePassedCheck?: boolean;
  proxy?: AccountProxyInput | null;
  proxyId?: string | null;
  groupId?: string | null;
}
export function validateAccountInput(body: unknown): asserts body is AccountInput {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new CredentialError("请求必须是 JSON 对象", 400);
  const values = body as Record<string, unknown>;
  if (Object.hasOwn(values, "proxyConfig")) throw new CredentialError("不能直接提交代理存储字段，请使用代理配置表单", 400);
  if (Object.hasOwn(values, "proxy")) validateAccountProxyInput(values.proxy);
  if (Object.hasOwn(values, "proxyId") && Object.hasOwn(values, "proxy")) throw new CredentialError("代理绑定与旧代理配置不能同时提交", 400);
  if (Object.hasOwn(values, "proxyId") && values.proxyId !== null && (typeof values.proxyId !== "string" || !values.proxyId || values.proxyId.length > 200)) throw new CredentialError("代理ID无效", 400);
  if (Object.hasOwn(values, "groupId") && values.groupId !== null && (typeof values.groupId !== "string" || !values.groupId || values.groupId.length > 200)) throw new CredentialError("账号分组无效", 400);
  const ranges: Record<string, [number, number]> = {
    port: [1, 65535], dailyLimit: [0, 2147483647], hourlyLimit: [0, 2147483647],
    sendInterval: [1000, 86400000], weight: [1, 10000],
  };
  for (const [field, [min, max]] of Object.entries(ranges)) {
    const value = values[field];
    if (value !== undefined && (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)) {
      throw new CredentialError(`${field} 必须是 ${min}..${max} 范围内的整数`, 400);
    }
  }
  for (const field of ["secure", "enabled", "clearAuthPass", "requirePassedCheck"]) {
    if (values[field] !== undefined && typeof values[field] !== "boolean") throw new CredentialError(`${field} 必须是布尔值`, 400);
  }
  if (values.authPass !== undefined && typeof values.authPass !== "string") throw new CredentialError("authPass 必须是字符串", 400);
  if (values.replyTo !== undefined && values.replyTo !== null && typeof values.replyTo !== "string") throw new CredentialError("replyTo 必须是字符串或null", 400);
  for (const field of ["name", "email", "host", "authUser"]) {
    if (values[field] !== undefined && (typeof values[field] !== "string" || !(values[field] as string).trim())) {
      throw new CredentialError(`${field} 必须是非空字符串`, 400);
    }
  }
}
