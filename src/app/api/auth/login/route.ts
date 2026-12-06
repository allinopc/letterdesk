import { prisma } from "@/lib/db";
import { hashPassword, verifyPassword, signToken, setAuthCookie } from "@/lib/auth";
import { parseAuthInput, readAuthJson } from "@/lib/auth-input";
import { assertAuthOrigin, consumeAuthLimit } from "@/lib/auth-state";
import { authError, authResponse } from "@/lib/auth-http";

let dummyHash: Promise<string> | undefined;
export async function POST(request: Request) {
  try {
    assertAuthOrigin(request);
    await consumeAuthLimit(prisma, "login");
    const input = parseAuthInput(await readAuthJson(request));
    await consumeAuthLimit(prisma, "login", input.emailKey);
    const user = await prisma.user.findUnique({ where: { email: input.email } });
    // Unknown accounts pay the same password-check cost and return the same error.
    dummyHash ??= hashPassword("unusable-placeholder-password");
    const valid = await verifyPassword(input.password, user?.password ?? await dummyHash);
    if (!user || !valid) return authResponse({ error: "邮箱或密码错误" }, 401);
    const token = await signToken({ userId: user.id, email: user.email, role: user.role });
    await setAuthCookie(token);
    return authResponse({ user: { id: user.id, email: user.email, name: user.name, role: user.role } });
  } catch (error) { return authError(error); }
}
