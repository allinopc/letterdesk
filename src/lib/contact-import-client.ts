import { contactVariablesFromImportRow, parseContactCsvText, validateContactVariableImportHeaders } from "./contact-variables";
export const CONTACT_FILE_BYTES = 10 * 1024 * 1024;
export const CONTACT_FILE_ROWS = 10000;
export type ContactFileRow = Record<string, string>;
export type ContactImportOutcome = { row: number; email: string; status: string; message?: string };
export function contactImportPayload(rows: ContactFileRow[], groupId: string) {
  return rows.map((row, index) => {
    let variables; try { variables = contactVariablesFromImportRow(row); } catch (error) { throw new Error(`第${index + 1}行：${error instanceof Error ? error.message : "变量格式错误"}`); }
    const present = (...keys: string[]) => keys.some(key => Object.hasOwn(row, key));
    const value = (...keys: string[]) => keys.find(key => Object.hasOwn(row, key)) ? row[keys.find(key => Object.hasOwn(row, key))!] : "";
    return { email: value("email", "邮箱", "Email", "EMAIL"), groupId: !groupId || groupId === "none" ? null : groupId,
      ...(present("name", "姓名") ? { name: value("name", "姓名") || null } : {}), ...(present("customer", "客户") ? { customer: value("customer", "客户") || null } : {}),
      ...(present("tags", "标签") ? { tags: value("tags", "标签").split(/[,，]/).map(tag => tag.trim()).filter(Boolean) } : {}), ...(variables === undefined ? {} : { variables }) };
  });
}
export function contactImportChunks<T>(rows: T[], maxRows = 200, maxBytes = 1024 * 1024) {
  const chunks: { start: number; rows: T[] }[] = []; let part: T[] = [], bytes = 2, start = 0;
  for (const [index, row] of rows.entries()) {
    const size = new TextEncoder().encode(JSON.stringify(row)).byteLength + 1;
    if (size + 2 > maxBytes) throw new Error(`第${index + 1}行过大，请减少自定义变量内容`);
    if (part.length && (part.length >= maxRows || bytes + size > maxBytes)) { chunks.push({ start, rows: part }); part = []; bytes = 2; start = index; }
    part.push(row); bytes += size;
  }
  if (part.length) chunks.push({ start, rows: part });
  return chunks;
}
export function csvForContactRows(rows: ContactFileRow[]) {
  const headers = [...new Set(rows.flatMap(row => Object.keys(row)))];
  const cell = (value: string) => { const safe = /^[\s]*[=+@-]/.test(value) ? "'" + value : value; return '"' + safe.replaceAll('"', '""') + '"'; };
  return "\uFEFF" + [headers, ...rows.map(row => headers.map(key => row[key] ?? ""))].map(row => row.map(cell).join(",")).join("\r\n");
}
export async function readContactFile(file: File): Promise<ContactFileRow[]> {
  if (file.size > CONTACT_FILE_BYTES) throw new Error("文件最大10MiB，请拆分后导入");
  if (!/\.(csv|tsv|txt|xls|xlsx)$/i.test(file.name)) throw new Error("请选择CSV、TSV或Excel文件");
  const buffer = await file.arrayBuffer(); let rows: ContactFileRow[];
  if (/\.xlsx?$/i.test(file.name)) {
    const XLSX = await import("xlsx");
    const book = XLSX.read(buffer, { type: "array", sheetRows: CONTACT_FILE_ROWS + 2, cellFormula: false, cellHTML: false, cellStyles: false, bookVBA: false });
    if (book.SheetNames.length !== 1) throw new Error("请仅保留一个工作表，避免漏导其他工作表");
    const sheet = book.Sheets[book.SheetNames[0]];
    const range = XLSX.utils.decode_range(String(sheet["!fullref"] || sheet["!ref"] || "A1"));
    if (range.e.r > CONTACT_FILE_ROWS || range.e.c >= 105) throw new Error("最多10000行数据、105列，请拆分文件");
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: "", blankrows: false });
    const headers = (matrix.shift() || []).map(value => String(value ?? "").trim());
    validateContactVariableImportHeaders(headers);
    const nonempty = headers.filter(Boolean); if (new Set(nonempty).size !== nonempty.length) throw new Error("文件包含重复表头，请删除或重命名重复列");
    rows = matrix.map(values => Object.fromEntries(headers.filter(Boolean).map(key => [key, String(values[headers.indexOf(key)] ?? "")])));
  } else {
    const bytes = new Uint8Array(buffer); let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { text = new TextDecoder("gbk").decode(bytes); }
    rows = await parseContactCsvText(text.replace(/^\uFEFF/, ""));
  }
  if (!rows.length) throw new Error("文件中没有可导入的数据行");
  if (rows.length > CONTACT_FILE_ROWS) throw new Error("最多导入10000行，请拆分文件");
  if (!Object.keys(rows[0]).some(key => ["email", "邮箱", "Email", "EMAIL"].includes(key))) throw new Error("缺少邮箱列，请使用“邮箱”或email表头");
  return rows;
}
