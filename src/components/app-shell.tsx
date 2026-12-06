"use client";

import { usePathname } from "next/navigation";
import { Sidebar } from "@/components/sidebar";
import { brand } from "@/lib/brand";

function SourceNotice() {
  return <footer role="contentinfo" className="mx-auto flex max-w-4xl flex-wrap items-center justify-center gap-x-3 gap-y-1 px-4 py-4 text-xs text-muted-foreground" aria-label="源码与许可证">
    <span>© 2026 allinopc · {brand.fullName}</span>
    <a className="underline underline-offset-4" href={brand.sourceUrl} target="_blank" rel="noopener noreferrer">获取源代码</a>
    <a className="underline underline-offset-4" href={brand.licenseUrl} target="_blank" rel="noopener noreferrer">AGPL-3.0 · 允许依许可再分发</a>
    <span>不提供担保</span>
  </footer>;
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isAuth = pathname === "/login" || pathname === "/register";

  return (
    <>
      <a className="skip-link" href="#main-content">跳到主要内容</a>
      {isAuth ? (
        <main id="main-content" tabIndex={-1} className="auth-main">{children}<SourceNotice /></main>
      ) : (
        <div className="app-shell">
          <Sidebar />
          <main id="main-content" tabIndex={-1} className="app-main">
            <div className="app-content">{children}<SourceNotice /></div>
          </main>
        </div>
      )}
    </>
  );
}
