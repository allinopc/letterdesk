export class AuthInputError extends Error {
  constructor(message: string, public readonly status = 400) { super(message); }
}

const MAX_AUTH_BYTES = 16 * 1024;
export async function readAuthJson(request: Request): Promise<Record<string, unknown>> {
  const declared = request.headers.get("content-length");
  if (declared && Number(declared) > MAX_AUTH_BYTES) throw new AuthInputError("登录或注册请求最多16KiB", 413);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw new AuthInputError("请使用JSON格式提交", 415);
  if (!request.body) throw new AuthInputError("请填写登录或注册信息");
  const reader = request.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > MAX_AUTH_BYTES) { await reader.cancel(); throw new AuthInputError("登录或注册请求最多16KiB", 413); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new AuthInputError("请求格式错误，请提交有效JSON"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new AuthInputError("登录或注册信息必须为JSON对象");
  return parsed as Record<string, unknown>;
}

export function parseAuthInput(input: Record<string, unknown>, registration = false) {
  const allowed = registration ? ["email", "password", "name"] : ["email", "password"];
  if (Object.keys(input).some(key => !allowed.includes(key))) throw new AuthInputError("请求包含不支持的字段");
  if (typeof input.email !== "string" || !input.email.trim() || input.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim())) throw new AuthInputError("请填写有效邮箱");
  if (typeof input.password !== "string" || !input.password || input.password.length > 1024 || input.password.includes("\0")) throw new AuthInputError("请填写有效密码");
  // Existing passwords remain usable on login; new bcrypt passwords cannot silently truncate.
  if (registration && (input.password.length < 6 || Buffer.byteLength(input.password, "utf8") > 72)) throw new AuthInputError("密码至少6位且UTF-8编码不超过72字节");
  if (registration && input.name !== undefined && (typeof input.name !== "string" || input.name.length > 100 || /[\x00-\x1F]/.test(input.name))) throw new AuthInputError("姓名最多100字且不能含控制字符");
  return { email: input.email.trim(), emailKey: input.email.trim().toLowerCase(), password: input.password, name: typeof input.name === "string" ? input.name.trim() : "" };
}
