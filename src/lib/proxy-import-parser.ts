export const PROXY_IMPORT_LIMITS = { rows: 1000, bytes: 1024 * 1024, cellLength: 4096 } as const;

export type ProxyImportRow = {
  name: string;
  protocol: string;
  host: string;
  port: number | string;
  username: string;
  password: string;
  note: string;
  enabled: boolean | string;
};
export type ProxyImportIssue = { row: number; message: string };
export type ProxyImportParseResult = { rows: ProxyImportRow[]; issues: ProxyImportIssue[] };

type Field = keyof ProxyImportRow;
const FIELDS: Field[] = ["name", "protocol", "host", "port", "username", "password", "note", "enabled"];
const LABELS: Record<Field, string> = { name: "名称", protocol: "协议", host: "主机/IP", port: "端口", username: "用户名", password: "密码", note: "备注", enabled: "启用状态" };
const aliases: Record<Field, string[]> = {
  name: ["name", "名称", "代理名称"], protocol: ["protocol", "协议", "代理协议"], host: ["host", "主机", "主机/IP", "ip", "代理主机", "代理ip", "代理IP"],
  port: ["port", "端口", "代理端口"], username: ["username", "用户名", "代理用户名"], password: ["password", "密码", "代理密码"],
  note: ["note", "备注", "说明"], enabled: ["enabled", "启用", "启用状态"],
};
const normalizeHeader = (value: string) => value.replace(/^\uFEFF/, "").trim().toLowerCase().replace(/[\s_/-]/g, "");

export function detectProxyImportFormat(text: string): "csv" | "tsv" {
  const firstLine = text.replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0] ?? "";
  const tabs = (firstLine.match(/\t/g) ?? []).length;
  const commas = (firstLine.match(/,/g) ?? []).length;
  return tabs > commas ? "tsv" : "csv";
}
const headerMap = new Map<string, Field>(Object.entries(aliases).flatMap(([field, names]) => names.map((name) => [normalizeHeader(name), field as Field])));
const TRUE_VALUES = new Set(["true", "1", "yes", "是", "启用", "开启"]);
const FALSE_VALUES = new Set(["false", "0", "no", "否", "禁用", "关闭"]);
const failed = (message: string): ProxyImportParseResult => ({ rows: [], issues: [{ row: 0, message }] });

/** Parse a CSV/TSV matrix without echoing any imported cell values (especially passwords). */
export function parseProxyImportMatrix(matrix: unknown[][]): ProxyImportParseResult {
  const source = matrix.filter((row) => row.some((cell) => cell != null && String(cell).trim() !== ""));
  if (!source.length) return failed("没有可解析的数据，请填写代理配置。");
  if (source.length > PROXY_IMPORT_LIMITS.rows + 1) return failed(`一次最多导入 ${PROXY_IMPORT_LIMITS.rows} 行，请拆分文件。`);
  if (source.some((row) => row.length > FIELDS.length)) return failed("列数超过支持范围，请使用模板中的 8 个字段。");
  if (source.some((row) => row.some((cell) => cell != null && (typeof cell === "object" || String(cell).length > PROXY_IMPORT_LIMITS.cellLength)))) {
    return failed(`单元格内容过长或类型不支持，每格最多 ${PROXY_IMPORT_LIMITS.cellLength} 个字符。`);
  }
  const first = source[0].map((cell) => String(cell ?? ""));
  const firstFields = first.map(cell => headerMap.get(normalizeHeader(cell)));
  const hasHeader = ["protocol", "host", "port"].every(field => firstFields.includes(field as Field));
  let columns = FIELDS;
  let data = source;
  if (hasHeader) {
    const seen = new Set<Field>();
    const issues: ProxyImportIssue[] = [];
    const mapped: Field[] = [];
    first.forEach((cell, index) => {
      const field = headerMap.get(normalizeHeader(cell));
      if (!field) issues.push({ row: 0, message: `第 ${index + 1} 列表头不受支持，请使用模板字段。` });
      else if (seen.has(field)) issues.push({ row: 0, message: `“${LABELS[field]}”列重复，请只保留一列。` });
      else { mapped.push(field); seen.add(field); }
    });
    for (const field of ["protocol", "host", "port"] as const) {
      if (!seen.has(field)) issues.push({ row: 0, message: `表头缺少必需字段“${LABELS[field]}”。` });
    }
    if (issues.length) return { rows: [], issues };
    columns = mapped;
    data = source.slice(1);
  }
  if (!data.length) return failed("只有表头，没有代理数据。");
  if (data.length > PROXY_IMPORT_LIMITS.rows) return failed(`一次最多导入 ${PROXY_IMPORT_LIMITS.rows} 行，请拆分文件。`);
  const issues: ProxyImportIssue[] = [];
  const rows = data.map((cells, index) => {
    if (cells.length > columns.length) issues.push({ row: index + 1, message: "数据列多于表头，请检查分隔符与引号。" });
    const row: ProxyImportRow = { name: "", protocol: "", host: "", port: "", username: "", password: "", note: "", enabled: true };
    columns.forEach((field, column) => {
      if (["username", "password"].includes(field) && cells[column] != null && typeof cells[column] !== "string") issues.push({ row: index + 1, message: `“${LABELS[field]}”须设为文本，避免数值格式改变认证内容。` });
      const raw = String(cells[column] ?? "");
      const value = field === "password" ? raw : raw.trim();
      if (field === "password") {
        row.password = raw;
      } else if (field === "port") {
        if (/^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 65535) row.port = Number(value);
        else { row.port = value; issues.push({ row: index + 1, message: "“端口”必须为 1–65535 的整数。" }); }
      } else if (field === "enabled") {
        const normalized = value.toLowerCase();
        if (!value) row.enabled = true;
        else if (FALSE_VALUES.has(normalized)) row.enabled = false;
        else if (TRUE_VALUES.has(normalized)) row.enabled = true;
        else { row.enabled = value; issues.push({ row: index + 1, message: "“启用状态”需填写 true/false、1/0 或 是/否。" }); }
      } else {
        row[field] = value;
      }
      if (raw.length > PROXY_IMPORT_LIMITS.cellLength) issues.push({ row: index + 1, message: `“${LABELS[field]}”超过长度限制。` });
    });
    return row;
  });
  return { rows, issues };
}

export async function parseProxyImportText(text: string, format: "csv" | "tsv"): Promise<ProxyImportParseResult> {
  if (new TextEncoder().encode(text).length > PROXY_IMPORT_LIMITS.bytes) return failed("导入内容超过 1MB，请拆分后重试。");
  // papaparse is already part of this project; it safely handles quotes and embedded delimiters.
  // @ts-expect-error Existing dependency has no declaration file.
  const imported = await import("papaparse");
  const papa = (imported.default ?? imported) as { parse: (source: string, options: { delimiter: string; skipEmptyLines: boolean }) => { data: unknown[][]; errors: { row?: number }[] } };
  const parsed = papa.parse(text.replace(/^\uFEFF/, ""), { delimiter: format === "csv" ? "," : "\t", skipEmptyLines: true });
  if (parsed.errors.length) return failed("CSV/TSV 分隔符或引号格式不完整。未显示原始内容。");
  return parseProxyImportMatrix(parsed.data);
}
