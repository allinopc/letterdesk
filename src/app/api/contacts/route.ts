import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import type { Contact } from "@/generated/prisma/client";
import { ContactVariablesError } from "@/lib/contact-variables";
import { ContactInputError, parseContactInput } from "@/lib/contact-input";
import { getContactPage, readContactFilters } from "@/lib/contact-query";

export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth();
    const { searchParams } = new URL(request.url);
    if (searchParams.has("page")) {
      const number = (key: string, fallback: number) => { const value = Number(searchParams.get(key)); return Number.isSafeInteger(value) && value > 0 ? value : fallback; };
      const result = await getContactPage(prisma, user.id, readContactFilters(searchParams), number("page", 1), Math.min(100, number("pageSize", 50)));
      return NextResponse.json(result);
    }
    const groupId = searchParams.get("groupId");
    const tag = searchParams.get("tag");
    const search = searchParams.get("search");

    const where = { userId: user.id, ...(groupId ? { groupId } : {}) };
    if (!search || search.length < 3) {
      const lower = search?.toLowerCase();
      const rows = await prisma.contact.findMany({ where, orderBy: { createdAt: "desc" } });
      return NextResponse.json(rows.filter((contact) => {
        if (tag && !(JSON.parse(contact.tags) as string[]).includes(tag)) return false;
        return !lower || contact.name?.toLowerCase().includes(lower) || contact.email.toLowerCase().includes(lower) || contact.customer?.toLowerCase().includes(lower);
      }));
    }
    // Retain JavaScript Unicode case folding and exact JSON-tag semantics. Read only
    // filter columns first; large variables and timestamps are loaded for matches only.
    const select = { id: true, name: true, email: true, customer: true, tags: true } as const;
    const lower = search.toLowerCase();
    const matches = (contact: Pick<Contact, "name" | "email" | "customer" | "tags">) => {
      if (tag && !(JSON.parse(contact.tags) as string[]).includes(tag)) return false;
      return Boolean(contact.name?.toLowerCase().includes(lower) || contact.email.toLowerCase().includes(lower) || contact.customer?.toLowerCase().includes(lower));
    };
    // A tiny sample avoids the projection+hydration penalty for broad searches.
    // It chooses a query plan only; every returned row is still checked below.
    const sample = await prisma.contact.findMany({ where, select, orderBy: { createdAt: "desc" }, take: 64 });
    if (sample.filter(matches).length >= 16) {
      const rows = await prisma.contact.findMany({ where, orderBy: { createdAt: "desc" } });
      return NextResponse.json(rows.filter(matches));
    }
    const candidates = sample.length < 64 ? sample : await prisma.contact.findMany({ where, select, orderBy: { createdAt: "desc" } });
    const ids = candidates.filter(matches).map((contact) => contact.id);
    if (ids.length > 500) {
      // Broad searches would require many hydration round trips; retain the original single-query path.
      const matching = new Set(ids);
      const rows = await prisma.contact.findMany({ where, orderBy: { createdAt: "desc" } });
      return NextResponse.json(rows.filter((contact) => matching.has(contact.id)));
    }
    const found = new Map<string, Contact>();
    // Bound bind parameters for SQLite as well as PostgreSQL.
    for (let offset = 0; offset < ids.length; offset += 500) {
      const rows = await prisma.contact.findMany({ where: { ...where, id: { in: ids.slice(offset, offset + 500) } } });
      for (const row of rows) found.set(row.id, row);
    }
    return NextResponse.json(ids.flatMap((id) => { const contact = found.get(id); return contact ? [contact] : []; }));
  } catch (error) {
    const err = error as Error;
    if (err?.message === "Unauthorized") {
      return NextResponse.json({ error: "未登录" }, { status: 401 });
    }
    return NextResponse.json(
      { error: "Failed to fetch contacts" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireAuth();
    const data = parseContactInput(await request.json(), true);
    if (data.groupId && !await prisma.contactGroup.findFirst({ where: { id: data.groupId, userId: user.id }, select: { id: true } })) throw new ContactInputError("分组不存在或不属于当前账号");
    const contact = await prisma.contact.create({ data: { ...data, email: data.email!, userId: user.id } });
    return NextResponse.json(contact, { status: 201 });
  } catch (error) {
    if (error instanceof ContactInputError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof ContactVariablesError) return NextResponse.json({ error: error.message }, { status: 400 });
    const err = error as Error;
    if (err?.message === "Unauthorized") {
      return NextResponse.json({ error: "未登录" }, { status: 401 });
    }
    return NextResponse.json(
      { error: "Failed to create contact" },
      { status: 500 }
    );
  }
}
