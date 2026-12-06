import Link from "next/link";
import { LogoBadge } from "@/components/logo-badge";
import { brand } from "@/lib/brand";

export function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="auth-layout">
      <aside className="auth-story" aria-label="关于见信">
        <Link href="/login" className="brand-lockup" aria-label={brand.fullName}>
          <LogoBadge />
          <span><span className="brand-name">{brand.name}</span><span className="brand-english">{brand.englishName}</span></span>
        </Link>
        <div className="auth-story-copy">
          <h2>写好一封信，<br />也照看每一次发送。</h2>
          <p>把联系人、邮件内容和发送记录放在同一张工作台。留给自己与小团队，一份清楚的发件节奏。</p>
          <div className="auth-process" aria-label="工作流程"><span>准备</span><span>发送</span><span>复盘</span></div>
        </div>
        <p className="auth-story-foot">{brand.fullName} · {brand.tagline}</p>
      </aside>
      <div className="auth-form-area">{children}</div>
    </div>
  );
}
