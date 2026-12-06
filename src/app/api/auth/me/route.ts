import { getCurrentUser } from "@/lib/auth";
import { authError, authResponse } from "@/lib/auth-http";

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return authResponse({ error: "未登录" }, 401);
    return authResponse({ user });
  } catch (error) { return authError(error); }
}
