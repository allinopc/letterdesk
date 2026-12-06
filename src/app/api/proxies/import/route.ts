import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { importProxies, readProxyImportBody } from "@/lib/proxy-import";
import { proxyHttpError } from "@/lib/proxy-library";
export async function POST(request: NextRequest) {
  try { const user = await requireAuth(); return NextResponse.json(await importProxies(prisma, user.id, await readProxyImportBody(request)), { headers: { "Cache-Control": "no-store" } }); }
  catch (error) { const safe = proxyHttpError(error); return NextResponse.json({ error: safe.error }, { status: safe.status }); }
}
