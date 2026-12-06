import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { proxyHttpError } from "@/lib/proxy-library";
export async function GET(request: NextRequest) {
  try {
    await requireAuth(); const kind = new URL(request.url).searchParams.get("kind") || "blank";
    if (!["blank", "example"].includes(kind)) return NextResponse.json({ error: "模板类型无效" }, { status: 400 });
    const header = "名称,协议,主机/IP,端口,用户名,密码,备注,启用状态\r\n";
    const example = "示例HTTP代理,http,proxy.example.invalid,3128,,,替换为可用代理,false\r\n示例SOCKS5代理,socks5,proxy.example.invalid,1080,example-user,替换此示例密码,请替换为实际凭据,false\r\n";
    return new NextResponse("\uFEFF" + header + (kind === "example" ? example : ""), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="proxy-${kind}.csv"`, "Cache-Control": "no-store" } });
  } catch (error) { const safe = proxyHttpError(error); return NextResponse.json({ error: safe.error }, { status: safe.status }); }
}
