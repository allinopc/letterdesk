import { isValidTemplateVariableName } from "@/lib/template-content";

export const MAX_CONTACT_VARIABLES = 100;
export const MAX_CONTACT_VARIABLE_VALUE_LENGTH = 10000;
export const MAX_CONTACT_VARIABLE_BYTES = 100 * 1024;
export const BUILTIN_CONTACT_VARIABLES = ["name", "email", "customer"] as const;
export type ContactVariableValue = string | number | boolean;
export type ContactVariableRow = { key: string; value: ContactVariableValue };

export class ContactVariablesError extends Error {}

export function serializeContactVariables(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new ContactVariablesError("自定义变量必须是键值对象");
  }
  const entries = Object.entries(value);
  if (entries.length > MAX_CONTACT_VARIABLES) {
    throw new ContactVariablesError("自定义变量最多100项");
  }
  for (const [key, entry] of entries) {
    if (!isValidTemplateVariableName(key)) {
      throw new ContactVariablesError("变量名须以中文、字母或下划线开头，仅含中文、字母、数字、下划线、点或短横线，最长80个字符");
    }
    if (!(typeof entry === "string" || typeof entry === "boolean" ||
          (typeof entry === "number" && Number.isFinite(entry)))) {
      throw new ContactVariablesError("变量值仅支持文本、有限数字或布尔值");
    }
    if (String(entry).length > MAX_CONTACT_VARIABLE_VALUE_LENGTH) {
      throw new ContactVariablesError("每项变量值最多10000个字符");
    }
  }
  const serialized = JSON.stringify(value);
  if (new TextEncoder().encode(serialized).length > MAX_CONTACT_VARIABLE_BYTES) {
    throw new ContactVariablesError("自定义变量总大小不能超过100KB");
  }
  return serialized;
}

export function contactVariablesFromRows(rows: ContactVariableRow[]): Record<string, ContactVariableValue> {
  const keys = new Set<string>();
  for (const row of rows) {
    if ((BUILTIN_CONTACT_VARIABLES as readonly string[]).includes(row.key)) {
      throw new ContactVariablesError("name、email、customer为内置变量，请通过姓名、邮箱、客户基本字段填写");
    }
    if (keys.has(row.key)) throw new ContactVariablesError("变量名不能重复");
    keys.add(row.key);
  }
  const variables = Object.fromEntries(rows.map(({ key, value }) => [key, value]));
  serializeContactVariables(variables);
  return variables;
}

export function readContactVariableRows(raw: string | undefined): { rows: ContactVariableRow[]; blocked: boolean } {
  try {
    const parsed: unknown = JSON.parse(raw ?? "{}");
    serializeContactVariables(parsed);
    const rows = Object.entries(parsed as Record<string, ContactVariableValue>).map(([key, value]) => ({ key, value }));
    contactVariablesFromRows(rows);
    return { rows, blocked: false };
  } catch {
    // 无法无损编辑的历史数据保持原样，不随基本字段保存而重写。
    return { rows: [], blocked: true };
  }
}

export function validateContactVariableImportHeaders(headers: string[]): void {
  contactVariablesFromRows(headers.filter(key => key.startsWith("var.") || key.startsWith("变量."))
    .map(key => ({ key: key.slice(key.indexOf(".") + 1), value: "" })));
}

export async function parseContactCsvText(text: string): Promise<Record<string, string>[]> {
  // @ts-expect-error 项目已有papaparse依赖，未安装其可选类型声明。
  const imported = await import("papaparse");
  const papa = (imported.default ?? imported) as {
    parse: (source: string, options: { delimiter: string; skipEmptyLines: boolean }) => { data: string[][]; errors: unknown[] };
  };
  const source = text.replace(/^\uFEFF/, "");
  const delimiter = source.split(/\r?\n/, 1)[0].includes("\t") ? "\t" : ",";
  const result = papa.parse(source, { delimiter, skipEmptyLines: true });
  if (result.errors.length) throw new ContactVariablesError("CSV引号或分隔符格式错误，请检查文件后重试");
  if (result.data.length === 0) return [];
  const headers = result.data[0].map(header => header.trim());
  validateContactVariableImportHeaders(headers);
  const namedHeaders = headers.filter(Boolean);
  if (new Set(namedHeaders).size !== namedHeaders.length) throw new ContactVariablesError("文件包含重复表头，请删除或重命名重复列");
  if (headers.length > 105 || result.data.length > 10001) throw new ContactVariablesError("最多10000行数据、105列，请拆分文件");
  return result.data.slice(1).map((values, index) => {
    if (values.length > headers.length) throw new ContactVariablesError(`第${index + 1}行列数超过表头，请检查CSV引号或分隔符`);
    return Object.fromEntries(headers.map((header, column) => {
      const value = values[column] ?? "";
      return [header, header.startsWith("var.") || header.startsWith("变量.") ? value : value.trim()];
    }));
  });
}

export function contactVariablesFromImportRow(row: Record<string, string>): Record<string, ContactVariableValue> | undefined {
  const columns = Object.entries(row).filter(([key]) => key.startsWith("var.") || key.startsWith("变量."));
  if (columns.length === 0) return undefined;
  return contactVariablesFromRows(columns.map(([key, value]) => ({ key: key.slice(key.indexOf(".") + 1), value })));
}
