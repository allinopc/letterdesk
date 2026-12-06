"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { LayoutDashboard, Users, FileText, Send, Server, Network, List, Shield, Settings, LogOut, Menu, Eye, X, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { LogoBadge } from "@/components/logo-badge";
import { brand } from "@/lib/brand";
import { toast } from "sonner";

const navGroups = [
  { label: "准备", items: [
    { icon: Users, label: "联系人", href: "/contacts" },
    { icon: FileText, label: "邮件模板", href: "/templates" },
  ] },
  { label: "发送", items: [
    { icon: Send, label: "发送任务", href: "/tasks" },
    { icon: Server, label: "发件账号", href: "/accounts" },
    { icon: Network, label: "IP 代理管理", href: "/proxies" },
  ] },
  { label: "复盘", items: [
    { icon: List, label: "发送日志", href: "/logs" },
    { icon: Eye, label: "邮件追踪", href: "/tracking" },
  ] },
  { label: "管理", items: [
    { icon: Shield, label: "黑名单", href: "/blacklist" },
    { icon: Settings, label: "设置", href: "/settings" },
  ] },
];

interface AuthUser { id: string; email: string; name: string | null; role: string }

export function Sidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    let mounted = true;
    fetch("/api/auth/me", { cache: "no-store", signal: AbortSignal.timeout(15000) })
      .then((res) => res.ok ? res.json() : null)
      .then((data) => { if (mounted && data?.user) setUser(data.user); })
      .catch(() => { /* Navigation stays available if account details are unavailable. */ });
    return () => { mounted = false; };
  }, []);

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      const res = await fetch("/api/auth/logout", { method: "POST", signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error("logout");
      setMobileOpen(false);
      toast.success("已退出登录");
      router.push("/login");
      router.refresh();
    } catch {
      toast.error("退出失败，请检查网络后重试");
    } finally {
      setLoggingOut(false);
    }
  }

  function navLink(item: { icon: typeof Users; label: string; href: string }) {
    const Icon = item.icon;
    const active = item.href === "/" ? pathname === "/" : pathname === item.href || pathname.startsWith(`${item.href}/`);
    return (
      <Link key={item.href} href={item.href} className="nav-link" aria-current={active ? "page" : undefined} onClick={() => setMobileOpen(false)}>
        <Icon aria-hidden="true" strokeWidth={1.75} />
        <span>{item.label}</span>
      </Link>
    );
  }

  function navigation() {
    return (
      <div className="sidebar-inner">
        <div className="sidebar-brand">
          <Link href="/" className="brand-lockup" onClick={() => setMobileOpen(false)} aria-label={`${brand.fullName} 工作台`}>
            <LogoBadge />
            <span><span className="brand-name">{brand.name}</span><span className="brand-english">{brand.englishName}</span></span>
          </Link>
        </div>
        <nav className="sidebar-nav" aria-label="工作台导航">
          {navLink({ icon: LayoutDashboard, label: "工作台", href: "/" })}
          {navGroups.map((group) => (
            <div className="nav-group" key={group.label}>
              <p className="nav-group-label">{group.label}</p>
              {group.items.map(navLink)}
              {group.label === "管理" && user?.role === "admin" && navLink({ icon: Shield, label: "系统管理", href: "/admin" })}
            </div>
          ))}
        </nav>
        <div className="sidebar-footer">
          {user && <div className="sidebar-user"><strong>{user.name || user.email}</strong>{user.name && <small>{user.email}</small>}</div>}
          <Button variant="ghost" className="w-full justify-start text-muted-foreground" onClick={handleLogout} disabled={loggingOut}>
            {loggingOut ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <LogOut aria-hidden="true" />}
            {loggingOut ? "正在退出…" : "退出登录"}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <>
      <aside className="desktop-sidebar" aria-label="见信侧栏">{navigation()}</aside>
      <Dialog open={mobileOpen} onOpenChange={setMobileOpen}>
        <header className="mobile-header">
          <DialogTrigger render={<Button variant="ghost" size="icon" aria-label="打开导航菜单" />}>
            <Menu className="size-5" aria-hidden="true" />
          </DialogTrigger>
          <Link href="/" className="brand-lockup" aria-label={`${brand.fullName} 工作台`}>
            <LogoBadge /><span className="font-semibold text-sm">{brand.fullName}</span>
          </Link>
        </header>
        <DialogContent className="sidebar-drawer" showCloseButton={false}>
          <div className="drawer-heading">
            <DialogTitle>导航菜单</DialogTitle>
            <DialogClose render={<Button variant="ghost" size="icon" aria-label="关闭导航菜单" />}><X className="size-5" aria-hidden="true" /></DialogClose>
          </div>
          <DialogDescription className="sr-only">选择联系人、发送任务或查看邮件记录。按 Escape 关闭导航。</DialogDescription>
          {navigation()}
        </DialogContent>
      </Dialog>
    </>
  );
}
