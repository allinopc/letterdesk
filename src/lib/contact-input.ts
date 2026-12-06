import { serializeContactVariables } from "./contact-variables";
export class ContactInputError extends Error { constructor(message: string, public status = 400) { super(message); } }
export function parseContactInput(input: unknown, requireEmail = false) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new ContactInputError("联系人参数需为对象");
  const body = input as Record<string, unknown>;
  const data: { name?: string | null; email?: string; tags?: string; variables?: string; customer?: string | null; groupId?: string | null } = {};
  for (const key of ["name", "customer"] as const) if (Object.hasOwn(body, key)) {
    const value = body[key]; if (value !== null && (typeof value !== "string" || value.length > 500 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value))) throw new ContactInputError(key === "name" ? "姓名格式无效，最多500字" : "客户名称格式无效，最多500字");
    data[key] = value as string | null;
  }
  if (Object.hasOwn(body, "email") || requireEmail) {
    const value = body.email; if (typeof value !== "string" || value.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())) throw new ContactInputError("请填写有效的邮箱地址");
    data.email = value.trim();
  }
  if (Object.hasOwn(body, "tags")) {
    if (!Array.isArray(body.tags) || body.tags.length > 100 || body.tags.some(value => typeof value !== "string" || !value.trim() || value.length > 100)) throw new ContactInputError("标签需为文字列表，每项最多100字");
    data.tags = JSON.stringify([...new Set(body.tags)]);
  }
  if (Object.hasOwn(body, "variables")) data.variables = serializeContactVariables(body.variables);
  if (Object.hasOwn(body, "groupId")) {
    const value = body.groupId;
    if (value !== null && (typeof value !== "string" || value.length > 200)) throw new ContactInputError("分组参数无效");
    data.groupId = value === "none" || value === "" ? null : value as string | null;
  }
  return data;
}
