import { clearAuthCookie } from "@/lib/auth";
import { assertAuthOrigin } from "@/lib/auth-state";
import { authError, authResponse } from "@/lib/auth-http";

export async function POST(request: Request) {
  try {
    assertAuthOrigin(request);
    await clearAuthCookie();
    return authResponse({ success: true });
  } catch (error) { return authError(error); }
}
