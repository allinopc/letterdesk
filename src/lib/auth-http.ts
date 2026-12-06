import { NextResponse } from "next/server";
import { AuthInputError } from "./auth-input";
import { AuthStateError } from "./auth-state";

export function authResponse(body: unknown, status = 200, retryAfter?: number) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store", ...(retryAfter ? { "Retry-After": String(retryAfter) } : {}) } });
}
export function authError(error: unknown) {
  if (error instanceof AuthInputError) return authResponse({ error: error.message }, error.status);
  if (error instanceof AuthStateError) return authResponse({ error: error.message }, error.status, error.retryAfter);
  // Database/adapter errors can contain user input. Only return a fixed failure.
  return authResponse({ error: "认证服务暂时不可用，请稍后重试" }, 503);
}
