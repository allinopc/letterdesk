import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { createProxy, listProxies, proxyPublic, proxyHttpError } from "@/lib/proxy-library";
import { transaction } from "@/lib/send-queue/types";
export async function GET() {
  try { const user = await requireAuth(); return NextResponse.json(await listProxies(prisma, user.id), { headers: { "Cache-Control": "no-store" } }); }
  catch (error) { const safe = proxyHttpError(error); return NextResponse.json({ error: safe.error }, { status: safe.status }); }
}
export async function POST(request: NextRequest) {
  try {
    const user = await requireAuth(), input = await request.json();
    const row = await transaction(prisma, async tx => { await tx.user.update({ where: { id: user.id }, data: { id: user.id } }); return createProxy(tx, user.id, input); });
    return NextResponse.json(proxyPublic(row), { status: 201 });
  } catch (error) { const safe = proxyHttpError(error); return NextResponse.json({ error: safe.error }, { status: safe.status }); }
}
