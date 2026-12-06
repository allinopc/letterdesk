import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { deleteProxy, updateProxy, proxyPublic, proxyHttpError, ProxyLibraryError } from "@/lib/proxy-library";
type Context = { params: Promise<{ id: string }> };
export async function GET(_request: NextRequest, context: Context) {
  try {
    const user = await requireAuth(), { id } = await context.params;
    const row = await prisma.proxyEndpoint.findUnique({ where: { id, userId: user.id }, include: { accounts: { select: { id: true, name: true, email: true, enabled: true } } } });
    if (!row) throw new ProxyLibraryError("代理不存在", 404);
    return NextResponse.json({ ...proxyPublic(row, row.accounts.length), accounts: row.accounts }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { const safe = proxyHttpError(error); return NextResponse.json({ error: safe.error }, { status: safe.status }); }
}
export async function PUT(request: NextRequest, context: Context) {
  try { const user = await requireAuth(), { id } = await context.params; return NextResponse.json(await updateProxy(prisma, user.id, id, await request.json())); }
  catch (error) { const safe = proxyHttpError(error); return NextResponse.json({ error: safe.error }, { status: safe.status }); }
}
export async function DELETE(request: NextRequest, context: Context) {
  try {
    const user = await requireAuth(), { id } = await context.params, value = new URL(request.url).searchParams.get("version");
    return NextResponse.json(await deleteProxy(prisma, user.id, id, value !== null && /^\d+$/.test(value) ? Number(value) : -1));
  } catch (error) { const safe = proxyHttpError(error); return NextResponse.json({ error: safe.error }, { status: safe.status }); }
}
