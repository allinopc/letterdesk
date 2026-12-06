import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { AiInputError } from "@/lib/ai-config";
import { CredentialError, publicSettings } from "@/lib/credentials";
import { mergeCredentialSettings, parseSettings } from "@/lib/credential-settings";

const PUBLIC_SETTING_KEYS = new Set(["theme", "spamWords", "unsubscribeLink", "footerHtml", "language"]);
const LEGACY_AI_SETTING_KEYS = new Set(["aiApiKey", "clearAiApiKey", "aiBaseUrl", "aiModel"]);

function validatePublicSettings(body: Record<string, unknown>) {
  for (const key of Object.keys(body)) {
    if (PUBLIC_SETTING_KEYS.has(key) || LEGACY_AI_SETTING_KEYS.has(key) || key === "cardResearchUrl") continue;
    throw new AiInputError(`不支持设置项：${key}`);
  }
  if (Object.hasOwn(body, "theme") && !["light", "dark", "system"].includes(String(body.theme))) throw new AiInputError("颜色主题无效");
  if (Object.hasOwn(body, "spamWords") && (!Array.isArray(body.spamWords) || body.spamWords.length > 500 || body.spamWords.some(word => typeof word !== "string" || word.length > 200))) throw new AiInputError("敏感词须为最多500个、每个不超过200字符的文本");
  if (Object.hasOwn(body, "unsubscribeLink") && typeof body.unsubscribeLink !== "boolean") throw new AiInputError("退订链接设置须为布尔值");
  if (Object.hasOwn(body, "footerHtml") && (typeof body.footerHtml !== "string" || body.footerHtml.length > 100000)) throw new AiInputError("页脚内容无效或超过长度限制");
  if (Object.hasOwn(body, "language") && body.language !== "zh-CN") throw new AiInputError("当前只支持简体中文");
  if (Object.hasOwn(body, "aiApiKey") && typeof body.aiApiKey !== "string") throw new AiInputError("AI密钥格式无效");
  if (Object.hasOwn(body, "clearAiApiKey") && typeof body.clearAiApiKey !== "boolean") throw new AiInputError("clearAiApiKey 必须是布尔值");
  if (Object.hasOwn(body, "aiBaseUrl") && typeof body.aiBaseUrl !== "string") throw new AiInputError("AI地址格式无效");
  if (Object.hasOwn(body, "aiModel") && typeof body.aiModel !== "string") throw new AiInputError("AI模型格式无效");
}

function errorResponse(error: unknown) {
  if (error instanceof CredentialError) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof AiInputError || error instanceof SyntaxError) return NextResponse.json({ error: error.message }, { status: 400 });
  if (error instanceof Error && error.message === "Unauthorized") return NextResponse.json({ error: "未登录" }, { status: 401 });
  return NextResponse.json({ error: "设置操作失败" }, { status: 500 });
}

export async function GET() {
  try {
    const user = await requireAuth();
    const setting = await prisma.setting.findUnique({ where: { userId: user.id } });
    return NextResponse.json(publicSettings(parseSettings(setting?.data)));
  } catch (error) { return errorResponse(error); }
}

export async function PUT(request: NextRequest) {
  try {
    const user = await requireAuth();
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new AiInputError("设置必须是 JSON 对象");
    validatePublicSettings(body as Record<string, unknown>);
    const previous = await prisma.setting.findUnique({ where: { userId: user.id } });
    const { stored, public: safe } = await mergeCredentialSettings(user.id, parseSettings(previous?.data), body);
    await prisma.setting.upsert({
      where: { userId: user.id },
      create: { userId: user.id, data: JSON.stringify(stored) },
      update: { data: JSON.stringify(stored) },
    });
    return NextResponse.json(safe);
  } catch (error) { return errorResponse(error); }
}
