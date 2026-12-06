import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const PREFIX = "enc:v1:";
export interface CredentialContext { userId: string; purpose: "smtp" | "ai" | "proxy" }
function associatedData(context: CredentialContext) {
  if (!context?.userId || !["smtp", "ai", "proxy"].includes(context.purpose)) throw new CredentialError("凭据所属用户与用途不能为空");
  return Buffer.from(JSON.stringify([PREFIX, context.purpose, context.userId]));
}
export class CredentialError extends Error {
  constructor(message: string, public readonly status = 503) { super(message); }
}

function encryptionKey(): Buffer {
  const raw = process.env.CREDENTIAL_ENCRYPTION_KEY || "";
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32 || key.toString("base64") !== raw) {
    throw new CredentialError("凭据加密不可用：请配置32字节Base64格式的 CREDENTIAL_ENCRYPTION_KEY");
  }
  return key;
}

export function assertCredentialEncryptionReady(): void { encryptionKey(); }

export function validatePlainCredential(value: unknown): asserts value is string {
  if (typeof value !== "string" || !value || value.length > 16384 || /[\r\n\x00]/.test(value)) {
    throw new CredentialError("凭据必须是非空字符串且格式有效", 400);
  }
  if (/^enc:/i.test(value)) throw new CredentialError("不能将加密凭据作为明文提交，请填写新的密钥或密码", 400);
}

export function encryptCredential(value: string, context: CredentialContext): string {
  validatePlainCredential(value);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), nonce);
  cipher.setAAD(associatedData(context));
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return PREFIX + [nonce, cipher.getAuthTag(), ciphertext].map((part) => part.toString("base64url")).join(":");
}

/** Legacy plaintext is readable server-side only until the controlled migration is run. */
export function decryptCredential(value: string, context: CredentialContext): string {
  if (!value) return "";
  if (!/^enc:/i.test(value)) return value;
  const key = encryptionKey();
  try {
    if (!value.startsWith(PREFIX)) throw new Error("version");
    const parts = value.slice(PREFIX.length).split(":");
    if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) throw new Error("format");
    const decoded = parts.map((part) => Buffer.from(part, "base64url"));
    if (decoded.some((part, index) => part.toString("base64url") !== parts[index])) throw new Error("encoding");
    const [nonce, tag, ciphertext] = decoded;
    if (nonce.length !== 12 || tag.length !== 16 || !ciphertext.length) throw new Error("length");
    const decipher = createDecipheriv("aes-256-gcm", key, nonce);
    decipher.setAAD(associatedData(context));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch { throw new CredentialError("凭据无法解密：请核对加密密钥或重新配置该凭据"); }
}

export function credentialForStorage(incoming: unknown, context: CredentialContext, previous = "", clear = false): string {
  if (clear) {
    if (incoming !== undefined && incoming !== "") throw new CredentialError("清除凭据时不能同时提交新值", 400);
    return "";
  }
  if (incoming !== undefined && incoming !== "") {
    validatePlainCredential(incoming);
    return encryptCredential(incoming, context);
  }
  // Preserve encrypted bytes exactly; migrate legacy values when this resource is saved.
  if (!previous) return "";
  const plaintext = decryptCredential(previous, context);
  return previous.startsWith(PREFIX) ? previous : encryptCredential(plaintext, context);
}


export function publicSettings(data: Record<string, unknown>): Record<string, unknown> {
  const { aiApiKey, clearAiApiKey: _clear, hasAiApiKey: _has, cardResearchUrl: _retiredIntegration, ...safe } = data;
  // Old backups may contain this retired integration field; never expose it again.
  void _clear; void _has; void _retiredIntegration;
  return { ...safe, hasAiApiKey: typeof aiApiKey === "string" && Boolean(aiApiKey) };
}
