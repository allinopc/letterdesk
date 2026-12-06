import { isValidTemplateVariableName } from "./template-content";

export type CandidateVariable = { key: string; mode: "random" | "sequential"; values: string[] };
export const CANDIDATE_LIMITS = { variables: 100, values: 200, valueLength: 2000, bytes: 200 * 1024, subjects: 50 } as const;
const RESERVED_KEYS = new Set(["name", "email", "customer"]);
export class TemplateCandidatesError extends Error {}

export function candidateLines(text: string): string[] {
  return text.replace(/\r\n?/g, "\n").split("\n").filter(line => line.trim() !== "");
}

export function parseCandidateVariables(value: unknown): CandidateVariable[] {
  if (!Array.isArray(value) || value.length > CANDIDATE_LIMITS.variables) throw new TemplateCandidatesError("候选变量需为列表，最多100个变量");
  const keys = new Set<string>();
  const result = value.map((entry): CandidateVariable => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new TemplateCandidatesError("候选变量格式错误");
    const { key, mode, values } = entry as Record<string, unknown>;
    if (typeof key !== "string" || !isValidTemplateVariableName(key)) throw new TemplateCandidatesError("变量名需以中文、字母或下划线开头，最多80字，可含数字、点和横线");
    if (RESERVED_KEYS.has(key)) throw new TemplateCandidatesError("name、email、customer 是联系人内置变量，请使用其他变量名");
    if (keys.has(key)) throw new TemplateCandidatesError("同一范围内的变量名不能重复");
    keys.add(key);
    if (mode !== "random" && mode !== "sequential") throw new TemplateCandidatesError("取值方式只能选择随机或顺序");
    if (!Array.isArray(values) || !values.length || values.length > CANDIDATE_LIMITS.values || values.some(line => typeof line !== "string" || !line.trim() || line.length > CANDIDATE_LIMITS.valueLength || /[\x00-\x1f\x7f]/.test(line))) throw new TemplateCandidatesError("每个变量需1–200条非空内容，一行一条，每条最多2000字且不能含控制字符");
    return { key, mode, values: [...values] as string[] };
  });
  if (new TextEncoder().encode(JSON.stringify(result)).length > CANDIDATE_LIMITS.bytes) throw new TemplateCandidatesError("候选变量总大小不能超过200KB");
  return result;
}

export function readCandidateVariables(raw?: string | null): CandidateVariable[] {
  try { return parseCandidateVariables(JSON.parse(raw || "[]")); }
  catch (error) { if (error instanceof TemplateCandidatesError) throw error; throw new TemplateCandidatesError("已保存的候选变量格式无效，请检查变量设置"); }
}

export function parseSubjectVariants(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > CANDIDATE_LIMITS.subjects || value.some(subject => typeof subject !== "string" || !subject.trim() || subject.length > 500 || /[\r\n\x00-\x1f\x7f]/.test(subject))) throw new TemplateCandidatesError("轮换主题最多50条，每条需为非空单行文字，最多500字");
  return [...value] as string[];
}

export function readSubjectVariants(raw: string | null | undefined, fallback: string): string[] {
  try { const subjects = parseSubjectVariants(JSON.parse(raw || "[]")); return subjects.length ? subjects : [fallback]; }
  catch (error) { if (error instanceof TemplateCandidatesError) throw error; throw new TemplateCandidatesError("已保存的轮换主题格式无效，请检查模板"); }
}

export function mergeCandidateVariables(global: CandidateVariable[], local: CandidateVariable[]): CandidateVariable[] {
  return [...new Map([...global, ...local].map(entry => [entry.key, entry])).values()];
}

// Selection is performed once per recipient, then the same values render every part of that email.
export function selectCandidateValues(definitions: CandidateVariable[], ordinal: number, randomIndex: (key: string, length: number) => number): Record<string, string> {
  if (!Number.isSafeInteger(ordinal) || ordinal < 0) throw new TemplateCandidatesError("邮件序号无效");
  return Object.fromEntries(definitions.map(({ key, mode, values }) => {
    const index = mode === "sequential" ? ordinal % values.length : randomIndex(key, values.length);
    if (!Number.isInteger(index) || index < 0 || index >= values.length) throw new TemplateCandidatesError("候选内容选择结果无效");
    return [key, values[index]];
  }));
}
