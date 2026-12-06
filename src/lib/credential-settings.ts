import { AiInputError, resolveAiConfig } from "./ai-config";
import { validateAiTarget } from "./ai-http";
import { CredentialError, credentialForStorage, decryptCredential, publicSettings } from "./credentials";

export function parseSettings(raw?: string | null): Record<string, unknown> {
  let data: unknown;
  try { data = raw ? JSON.parse(raw) : {}; } catch { throw new AiInputError("设置格式错误，请重新配置"); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new AiInputError("设置必须是 JSON 对象");
  return data as Record<string, unknown>;
}

export async function mergeCredentialSettings(userId: string, previous: Record<string, unknown>, incoming: Record<string, unknown>) {
  if (!["aiApiKey", "clearAiApiKey", "aiBaseUrl", "aiModel"].some(key => Object.hasOwn(incoming, key))) {
    // Normal settings saves after feature retirement preserve legacy secrets without decrypting or probing an AI endpoint.
    const merged = { ...previous, ...incoming };
    delete merged.cardResearchUrl; delete merged.hasAiApiKey; delete merged.clearAiApiKey;
    return { stored: merged, public: publicSettings(merged) };
  }
  if (incoming.clearAiApiKey !== undefined && typeof incoming.clearAiApiKey !== "boolean") throw new CredentialError("clearAiApiKey 必须是布尔值", 400);
  const oldKey = typeof previous.aiApiKey === "string" ? previous.aiApiKey : "";
  const storedKey = credentialForStorage(incoming.aiApiKey, { userId, purpose: "ai" }, oldKey, incoming.clearAiApiKey === true);
  const merged: Record<string, unknown> = { ...previous, ...incoming, aiApiKey: storedKey };
  delete merged.clearAiApiKey;
  delete merged.hasAiApiKey;
  // Ignore retired integration settings from old exports and remove them on save.
  delete merged.cardResearchUrl;
  // Validate the merged config using the restored user's credential, never a mask/shared key.
  const config = resolveAiConfig({ ...merged, aiApiKey: decryptCredential(storedKey, { userId, purpose: "ai" }) });
  if (merged.aiBaseUrl) await validateAiTarget(config.baseUrl);
  return { stored: merged, public: publicSettings(merged) };
}
