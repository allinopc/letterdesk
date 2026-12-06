import { ACCOUNT_INTERVAL_ERROR, accountIntervalSecondsToMs } from "./account-interval";

export const BATCH_LIMITS = { fileBytes: 1024 * 1024, requestBytes: 256 * 1024, rows: 100, cellLength: 4096 } as const;
export type BatchField = "email" | "authPass" | "host" | "port" | "secure" | "authUser" | "name" | "replyTo" | "dailyLimit" | "hourlyLimit" | "sendInterval" | "weight" | "enabled";
export type AccountBatchRow = Partial<Record<BatchField, string | number | boolean>>;
export interface BatchParseIssue { row: number; message: string }
export interface BatchParseResult { rows: AccountBatchRow[]; issues: BatchParseIssue[] }
export const BATCH_FIELD_LABELS: Record<BatchField, string> = {
  email: "邮箱", authPass: "授权码", host: "SMTP 主机", port: "端口", secure: "SSL/TLS 加密",
  authUser: "认证用户", name: "名称", replyTo: "回复地址", dailyLimit: "每日限额",
  hourlyLimit: "每小时限额", sendInterval: "发送间隔", weight: "权重", enabled: "启用状态",
};
const aliases: Record<BatchField, string[]> = {
  email: ["email", "邮箱", "邮箱地址"],
  authPass: ["authpass", "授权码", "密码", "认证密码", "smtp密码"],
  host: ["host", "smtp主机", "smtp服务器", "主机", "服务器"],
  port: ["port", "端口"], secure: ["secure", "加密", "ssl/tls", "ssl/tls加密"],
  authUser: ["authuser", "认证用户", "用户名"], name: ["name", "名称", "账号名称"],
  replyTo: ["replyto", "回复地址"], dailyLimit: ["dailylimit", "每日限额"],
  hourlyLimit: ["hourlylimit", "每小时限额"], sendInterval: ["sendinterval", "发送间隔", "发送间隔(ms)", "发送间隔（ms）"],
  weight: ["weight", "权重"], enabled: ["enabled", "启用", "启用状态"],
};
type ImportField = BatchField | "sendIntervalSeconds";
const headerKey = (value: string) => value.replace(/^\uFEFF/, "").trim().toLowerCase().replace(/[ _-]/g, "");
const headers = new Map<string, ImportField>(Object.entries(aliases).flatMap(([field, names]) => names.map((name) => [headerKey(name), field as BatchField] as const)));
for (const name of ["sendIntervalSeconds", "发送间隔(秒)", "发送间隔（秒）"]) headers.set(headerKey(name), "sendIntervalSeconds");
const numericFields = new Set<BatchField>(["port", "dailyLimit", "hourlyLimit", "sendInterval", "weight"]);
const booleanFields = new Set<BatchField>(["secure", "enabled"]);
const trueValues = new Set(["true", "1", "是", "启用", "开启"]);
const falseValues = new Set(["false", "0", "否", "禁用", "关闭"]);
const failure = (message: string): BatchParseResult => ({ rows: [], issues: [{ row: 0, message }] });

/** Structure only: account/credential validation remains in shared account-batch.ts. */
export function parseAccountBatchMatrix(matrix: unknown[][]): BatchParseResult {
  const source = matrix.filter((row) => row.some((cell) => cell != null && String(cell).trim() !== ""));
  if (!source.length) return failure("没有可解析的数据，请填写邮箱和授权码。");
  if (source.some((row) => row.length > 13)) return failure("列数超过支持范围，请仅保留支持的 13 个字段。");
  if (source.some((row) => row.some((cell) => cell != null && (typeof cell === "object" || String(cell).length > BATCH_LIMITS.cellLength)))) {
    return failure(`单元格内容过长或类型不支持，每格最多 ${BATCH_LIMITS.cellLength} 个字符。`);
  }
  const first = source[0].map((cell) => String(cell ?? ""));
  const hasHeader = !first[0].includes("@") && first.some((cell) => headers.has(headerKey(cell)));
  const fields: ImportField[] = [];
  if (hasHeader) {
    const seen = new Set<BatchField>();
    const issues: BatchParseIssue[] = [];
    first.forEach((cell, index) => {
      const field = headers.get(headerKey(cell));
      const canonical = field === "sendIntervalSeconds" ? "sendInterval" : field;
      if (!field || !canonical) issues.push({ row: 0, message: `第 ${index + 1} 列的列名不支持，请使用说明中列出的字段。` });
      else if (seen.has(canonical)) issues.push({ row: 0, message: `“${BATCH_FIELD_LABELS[canonical]}”列重复，请只保留一列。` });
      else { fields.push(field); seen.add(canonical); }
    });
    if (!seen.has("email") || !seen.has("authPass")) issues.push({ row: 0, message: "表头必须包含“邮箱”和“授权码”两列。" });
    if (issues.length) return { rows: [], issues };
  } else {
    if (first.length !== 2) return failure("无表头格式只支持两列：第一列邮箱，第二列授权码。更多配置请添加表头。");
    fields.push("email", "authPass");
  }
  const data = hasHeader ? source.slice(1) : source;
  if (!data.length) return failure("只有表头，没有账号数据。");
  if (data.length > BATCH_LIMITS.rows) return failure(`一次最多添加 ${BATCH_LIMITS.rows} 行，请拆分后重试。`);
  const issues: BatchParseIssue[] = [];
  const rows = data.map((cells, index) => {
    const row: AccountBatchRow = {};
    if (cells.length > fields.length) issues.push({ row: index + 1, message: "列数多于表头或两列快捷格式，请检查分隔符与引号。" });
    fields.forEach((field, column) => {
      const value = String(cells[column] ?? "");
      if (field === "authPass") {
        if (cells[column] != null && typeof cells[column] !== "string") issues.push({ row: index + 1, message: "“授权码”单元格必须设为文本，以免数字格式改变内容。" });
        else row[field] = value;
        return;
      }
      const trimmed = value.trim();
      if (!trimmed && field !== "email") return;
      if (field === "sendIntervalSeconds") {
        const milliseconds = accountIntervalSecondsToMs(trimmed);
        if (milliseconds === null) issues.push({ row: index + 1, message: ACCOUNT_INTERVAL_ERROR });
        else row.sendInterval = milliseconds;
      } else if (numericFields.has(field)) {
        if (!/^\d+$/.test(trimmed) || !Number.isSafeInteger(Number(trimmed))) issues.push({ row: index + 1, message: `“${BATCH_FIELD_LABELS[field]}”需填写整数。` });
        else row[field] = Number(trimmed);
      } else if (booleanFields.has(field)) {
        const normalized = trimmed.toLowerCase();
        if (!trueValues.has(normalized) && !falseValues.has(normalized)) issues.push({ row: index + 1, message: `“${BATCH_FIELD_LABELS[field]}”需填写 true/false、1/0 或 是/否。` });
        else row[field] = trueValues.has(normalized);
      } else row[field] = trimmed;
    });
    return row;
  });
  return { rows, issues };
}

export async function parseAccountBatchText(text: string, delimiter: "csv" | "tsv" | "auto"): Promise<BatchParseResult> {
  if (new TextEncoder().encode(text).length > BATCH_LIMITS.fileBytes) return failure("粘贴内容超过 1MB，请减少行数后重试。");
  // papaparse is already installed; the project does not ship its optional type package.
  // @ts-expect-error Existing dependency has no declaration file.
  const imported = await import("papaparse");
  const papa = (imported.default ?? imported) as { parse: (source: string, options: { delimiter: string; skipEmptyLines: boolean }) => { data: unknown[][]; errors: { row?: number }[] } };
  const result = papa.parse(text.replace(/^\uFEFF/, ""), { delimiter: delimiter === "auto" ? (text.includes("\t") ? "\t" : ",") : delimiter === "csv" ? "," : "\t", skipEmptyLines: true });
  if (result.errors.length) return failure("分隔符或引号格式不完整，请检查 CSV/TSV 后重试。未显示原始内容。");
  return parseAccountBatchMatrix(result.data);
}
