export class AiInputError extends Error {}

export interface AiConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

function optionalString(value: unknown, field: string): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new AiInputError(`${field} 必须是字符串`);
  return value.trim();
}

export function parseAiBaseUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new AiInputError("AI Base URL 必须是有效的 HTTP(S) 地址"); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new AiInputError("AI Base URL 仅支持 HTTP(S)，不能包含账号、密码、查询或片段");
  }
  return url;
}

export function resolveAiConfig(overrides: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env): AiConfig {
  const customKey = optionalString(overrides.aiApiKey, "AI API Key");
  const customBase = optionalString(overrides.aiBaseUrl, "AI Base URL");
  const model = optionalString(overrides.aiModel, "AI 模型") || env.DEEPSEEK_MODEL || "deepseek-chat";
  // User-controlled destinations must never inherit a shared server credential.
  if (customBase && !customKey) throw new AiInputError("使用自定义 AI Base URL 时必须填写自己的 AI API Key");
  const baseUrl = customBase || env.DEEPSEEK_BASE_URL || "https://api.deepseek.com/v1";
  parseAiBaseUrl(baseUrl);
  const apiKey = customKey || env.DEEPSEEK_API_KEY || "";
  if (/[\r\n]/.test(apiKey)) throw new AiInputError("AI API Key 格式无效");
  return { apiKey, baseUrl, model };
}
