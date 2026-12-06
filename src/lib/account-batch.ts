import { detectSmtpProvider } from "./smtp-providers";

export const MAX_BATCH_ROWS = 100;
export const MAX_BATCH_REQUEST_BYTES = 256 * 1024;

export const ACCOUNT_BATCH_DEFAULTS_FIELDS = [
  "host",
  "port",
  "secure",
  "dailyLimit",
  "hourlyLimit",
  "sendInterval",
  "weight",
  "enabled",
] as const;

export const ACCOUNT_BATCH_ROW_FIELDS = [
  "name",
  "email",
  "authPass",
  "authUser",
  "host",
  "port",
  "secure",
  "replyTo",
  "dailyLimit",
  "hourlyLimit",
  "sendInterval",
  "weight",
  "enabled",
] as const;

export interface AccountBatchDefaults {
  host?: string;
  port?: number;
  secure?: boolean;
  dailyLimit?: number;
  hourlyLimit?: number;
  sendInterval?: number;
  weight?: number;
  enabled?: boolean;
}

export interface AccountBatchRowInput {
  name?: string;
  email?: string;
  authPass?: string;
  authUser?: string;
  host?: string;
  port?: number;
  secure?: boolean;
  replyTo?: string | null;
  dailyLimit?: number;
  hourlyLimit?: number;
  sendInterval?: number;
  weight?: number;
  enabled?: boolean;
}

export interface ResolvedAccountBatchRow {
  name: string;
  email: string;
  authPass: string;
  authUser: string;
  host: string;
  port: number;
  secure: boolean;
  replyTo: string | null;
  dailyLimit: number;
  hourlyLimit: number;
  sendInterval: number;
  weight: number;
  enabled: boolean;
}

export interface PreparedBatchRow {
  row: number;
  email?: string;
  resolved?: ResolvedAccountBatchRow;
  errors: string[];
  duplicate?: boolean;
}

export interface PreparedBatch {
  defaults: AccountBatchDefaults;
  rows: PreparedBatchRow[];
  topLevelErrors: string[];
}

const RANGE_RULES: Record<string, [number, number]> = {
  port: [1, 65535],
  dailyLimit: [0, 2147483647],
  hourlyLimit: [0, 2147483647],
  sendInterval: [1000, 86400000],
  weight: [1, 10000],
};

const EMAIL_LOCAL = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+$/;
const HOST_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function unknownFields(value: Record<string, unknown>, allowed: readonly string[]): string[] {
  return Object.keys(value).filter((key) => !allowed.includes(key));
}

function fieldError(field: string, message: string): string {
  return `${field}${message}`;
}

function validateString(value: unknown, field: string, max: number, options: { allowEmpty?: boolean; allowWhitespaceOnly?: boolean } = {}): string | null {
  if (typeof value !== "string") return fieldError(field, "必须是字符串");
  if (!options.allowEmpty && (options.allowWhitespaceOnly ? value.length === 0 : !value.trim())) return fieldError(field, "不能为空");
  if (value.length > max) return fieldError(field, `长度不能超过${max}个字符`);
  if (/[\r\n\x00]/.test(value)) return fieldError(field, "不能包含换行或控制字符");
  return null;
}

function validIPv4(value: string): boolean {
  if (!IPV4.test(value)) return false;
  return value.split(".").every((part) => Number(part) <= 255);
}

function validIPv6(value: string): boolean {
  if (!value.includes(":") || /[^0-9a-f:.]/i.test(value)) return false;
  try {
    const url = new URL(`http://[${value}]/`);
    return url.hostname.startsWith("[") && url.hostname.endsWith("]");
  } catch {
    return false;
  }
}

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function isValidEmail(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 320 || /\s|[\r\n\x00]/.test(value)) return false;
  const at = value.lastIndexOf("@");
  if (at <= 0 || at !== value.indexOf("@")) return false;
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
  if (!EMAIL_LOCAL.test(local) || !domain || domain.length > 253) return false;
  if (domain.startsWith("[") && domain.endsWith("]")) return validIPv6(domain.slice(1, -1));
  if (validIPv4(domain)) return true;
  const labels = domain.split(".");
  return labels.length >= 2 && labels.every((label) => HOST_LABEL.test(label)) && labels.at(-1)!.length >= 2;
}

export function isValidHost(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 253) return false;
  if (/\s|[\r\n\x00/\\?#@]/.test(value) || value.includes("://")) return false;
  const host = value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
  if (validIPv4(host) || validIPv6(host)) return true;
  if (host.includes(":")) return false;
  const labels = host.split(".");
  return labels.length >= 2 && labels.every((label) => HOST_LABEL.test(label));
}

function validateInteger(value: unknown, field: string): string | null {
  const range = RANGE_RULES[field];
  if (!range || value === undefined) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < range[0] || value > range[1]) {
    return fieldError(field, `必须是${range[0]}..${range[1]}范围内的整数`);
  }
  return null;
}

function validateBoolean(value: unknown, field: string): string | null {
  return value !== undefined && typeof value !== "boolean" ? fieldError(field, "必须是布尔值") : null;
}

function validateCommonFields(value: Record<string, unknown>, fields: readonly string[], requireCredentials: boolean): string[] {
  const errors: string[] = [];
  if (unknownFields(value, fields).length) errors.push("存在不支持的字段");
  for (const field of Object.keys(RANGE_RULES)) {
    const error = validateInteger(value[field], field);
    if (error) errors.push(error);
  }
  for (const field of ["secure", "enabled"]) {
    const error = validateBoolean(value[field], field);
    if (error) errors.push(error);
  }
  for (const field of ["name", "email", "authUser", "host"]) {
    if (value[field] !== undefined) {
      const error = validateString(value[field], field, field === "email" || field === "authUser" ? 320 : field === "host" ? 253 : 200);
      if (error) errors.push(error);
    }
  }
  if (value.replyTo !== undefined && value.replyTo !== null) {
    const error = validateString(value.replyTo, "replyTo", 320);
    if (error) errors.push(error);
  }
  if (requireCredentials) {
    if (value.email === undefined) errors.push("email不能为空");
    if (value.authPass === undefined) errors.push("authPass不能为空");
  }
  if (value.authPass !== undefined) {
    const error = validateString(value.authPass, "authPass", 16384, { allowWhitespaceOnly: true });
    if (error) errors.push(error);
    else if (/^enc:/i.test(value.authPass as string)) errors.push("authPass不能提交加密凭据");
  }
  if (value.email !== undefined && !isValidEmail(value.email)) errors.push("email格式无效");
  if (value.host !== undefined && !isValidHost(value.host)) errors.push("host格式无效");
  if (value.replyTo !== undefined && value.replyTo !== null && !isValidEmail(value.replyTo)) errors.push("replyTo格式无效");
  if (value.name !== undefined && typeof value.name === "string" && !value.name.trim()) errors.push("name不能为空");
  if (value.authUser !== undefined && typeof value.authUser === "string" && !value.authUser.trim()) errors.push("authUser不能为空");
  return errors;
}

function resolvedValue<T>(row: Record<string, unknown>, defaults: Record<string, unknown>, field: string, fallback: T): T {
  if (hasOwn(row, field)) return row[field] as T;
  if (hasOwn(defaults, field)) return defaults[field] as T;
  return fallback;
}

function localPart(email: string): string {
  return email.slice(0, email.indexOf("@"));
}

export function prepareBatchRows(body: unknown): PreparedBatch {
  const topLevelErrors: string[] = [];
  if (!isRecord(body)) return { defaults: {}, rows: [], topLevelErrors: ["请求必须是JSON对象"] };
  if (unknownFields(body, ["defaults", "rows", "groupId"]).length) topLevelErrors.push("存在不支持的字段");
  if (hasOwn(body, "groupId") && body.groupId !== null && (typeof body.groupId !== "string" || !body.groupId || body.groupId.length > 200)) topLevelErrors.push("账号分组无效");
  if (!hasOwn(body, "rows") || !Array.isArray(body.rows)) topLevelErrors.push("rows必须是数组");
  if (Array.isArray(body.rows) && body.rows.length === 0) topLevelErrors.push("rows不能为空");
  if (Array.isArray(body.rows) && body.rows.length > MAX_BATCH_ROWS) topLevelErrors.push(`rows最多${MAX_BATCH_ROWS}行`);

  let defaults: AccountBatchDefaults = {};
  if (body.defaults !== undefined) {
    if (!isRecord(body.defaults)) topLevelErrors.push("defaults必须是JSON对象");
    else {
      const errors = validateCommonFields(body.defaults, ACCOUNT_BATCH_DEFAULTS_FIELDS, false);
      if (errors.length) topLevelErrors.push(`defaults: ${errors.join("；")}`);
      else defaults = body.defaults as AccountBatchDefaults;
    }
  }
  if (topLevelErrors.length) return { defaults, rows: [], topLevelErrors };

  const rows: PreparedBatchRow[] = (body.rows as unknown[]).map((raw, index): PreparedBatchRow => {
    const row = index + 1;
    if (!isRecord(raw)) return { row, errors: ["行必须是JSON对象"] };
    const errors = validateCommonFields(raw, ACCOUNT_BATCH_ROW_FIELDS, true);
    const email = typeof raw.email === "string" && isValidEmail(raw.email) ? normalizeEmail(raw.email) : undefined;
    if (errors.length || !email) return { row, email, errors };
    const provider = detectSmtpProvider(email);
    const mergedHost = resolvedValue<string | undefined>(raw, defaults as Record<string, unknown>, "host", provider?.host);
    const applicableProvider = provider?.host === mergedHost ? provider : undefined;
    if (mergedHost === undefined) errors.push("host无法按邮箱后缀识别，请选择邮箱平台或填写SMTP主机");
    else if (!isValidHost(mergedHost)) errors.push("host格式无效");
    const resolved: ResolvedAccountBatchRow = {
      name: resolvedValue(raw, defaults as Record<string, unknown>, "name", localPart(email)),
      email,
      authPass: raw.authPass as string,
      authUser: resolvedValue(raw, defaults as Record<string, unknown>, "authUser", email),
      host: mergedHost || "",
      port: resolvedValue(raw, defaults as Record<string, unknown>, "port", applicableProvider?.port ?? 465),
      secure: resolvedValue(raw, defaults as Record<string, unknown>, "secure", applicableProvider?.secure ?? true),
      replyTo: resolvedValue<string | null>(raw, defaults as Record<string, unknown>, "replyTo", null),
      dailyLimit: resolvedValue(raw, defaults as Record<string, unknown>, "dailyLimit", 500),
      hourlyLimit: resolvedValue(raw, defaults as Record<string, unknown>, "hourlyLimit", 50),
      sendInterval: resolvedValue(raw, defaults as Record<string, unknown>, "sendInterval", 3000),
      weight: resolvedValue(raw, defaults as Record<string, unknown>, "weight", 1),
      enabled: resolvedValue(raw, defaults as Record<string, unknown>, "enabled", false),
    };
    for (const field of ["authUser", "name"] as const) {
      const error = validateString(resolved[field], field, field === "name" ? 200 : 320);
      if (error) errors.push(error);
    }
    if (!isValidEmail(resolved.replyTo) && resolved.replyTo !== null) errors.push("replyTo格式无效");
    for (const field of Object.keys(RANGE_RULES)) {
      const error = validateInteger(resolved[field as keyof ResolvedAccountBatchRow], field);
      if (error) errors.push(error);
    }
    for (const field of ["secure", "enabled"] as const) {
      const error = validateBoolean(resolved[field], field);
      if (error) errors.push(error);
    }
    return errors.length ? { row, email, errors } : { row, email, resolved, errors: [] };
  });

  const seen = new Set<string>();
  for (const prepared of rows) {
    if (!prepared.resolved) continue;
    if (seen.has(prepared.resolved.email)) {
      prepared.resolved = undefined;
      prepared.duplicate = true;
      prepared.errors = ["本批次邮箱重复，已跳过后续行"];
    } else seen.add(prepared.resolved.email);
  }
  return { defaults, rows, topLevelErrors: [] };
}
