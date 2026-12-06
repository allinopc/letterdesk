import { prisma } from "@/lib/db";
import { hashPassword, signToken, setAuthCookie } from "@/lib/auth";
import { parseAuthInput, readAuthJson } from "@/lib/auth-input";
import { assertAuthOrigin, consumeAuthLimit } from "@/lib/auth-state";
import { authError, authResponse } from "@/lib/auth-http";

export async function POST(request: Request) {
  try {
    assertAuthOrigin(request);
    await consumeAuthLimit(prisma, "register");
    const input = parseAuthInput(await readAuthJson(request), true);
    const adminEmail = process.env.ADMIN_EMAIL?.trim();
    const reservedAdminEmail = !!adminEmail && input.emailKey === adminEmail.toLowerCase();
    const isAdminBootstrap = reservedAdminEmail && !!process.env.ADMIN_PASSWORD && input.email === adminEmail && input.password === process.env.ADMIN_PASSWORD;
    if (reservedAdminEmail && !isAdminBootstrap) return authResponse({ error: "此邮箱不可用于普通注册，请核对管理员初始化配置" }, 403);
    const existing = await prisma.user.findUnique({ where: { email: input.email } });
    if (existing) return authResponse({ error: "邮箱已被注册" }, 409);
    const user = await prisma.user.create({ data: { email: input.email, name: input.name || input.email.split("@")[0], password: await hashPassword(input.password), role: isAdminBootstrap ? "admin" : "user" }, select: { id: true, email: true, name: true, role: true } });
    const token = await signToken({ userId: user.id, email: user.email, role: user.role });
    await setAuthCookie(token);
    return authResponse({ user });
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") return authResponse({ error: "邮箱已被注册" }, 409);
    return authError(error);
  }
}
