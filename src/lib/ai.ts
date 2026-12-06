import { prisma } from "./db";
import { AiInputError, resolveAiConfig, type AiConfig } from "./ai-config";
import { decryptCredential } from "./credentials";
export type { AiConfig } from "./ai-config";

// Preserve encrypted legacy settings compatibility without any generation or outbound workflow.
export async function getAiConfig(userId: string): Promise<AiConfig> {
  const setting = await prisma.setting.findUnique({ where: { userId } });
  let overrides: Record<string, unknown> = {};
  try { if (setting?.data) overrides = JSON.parse(setting.data); }
  catch { throw new AiInputError("历史设置格式错误，请重新保存设置"); }
  if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) throw new AiInputError("历史设置格式错误");
  return resolveAiConfig({ ...overrides, aiApiKey: typeof overrides.aiApiKey === "string" ? decryptCredential(overrides.aiApiKey, { userId, purpose: "ai" }) : overrides.aiApiKey });
}
