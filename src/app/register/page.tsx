"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AuthLayout } from "@/components/auth-layout";

export default function RegisterPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [form, setForm] = useState({ email: "", password: "", name: "" });

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (loading) return;
    setError(""); setLoading(true);
    try {
      const res = await fetch("/api/auth/register", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form), signal: AbortSignal.timeout(20000),
      });
      const data = await res.json();
      if (!res.ok) { setError(typeof data?.error === "string" ? data.error : "注册失败，请检查填写内容后重试。"); return; }
      // Registration creates the session; verify the browser sends it back.
      const meRes = await fetch("/api/auth/me", { cache: "no-store", signal: AbortSignal.timeout(15000) });
      if (meRes.ok) {
        toast.success("注册成功");
        router.replace("/");
        router.refresh();
        return;
      }
      setError("账号已创建，但浏览器未能保存会话。请允许此站点使用 Cookie，然后前往登录。");
    } catch {
      setError("连接未完成，请检查网络后重试。若账号已经创建，可直接前往登录。");
    } finally { setLoading(false); }
  }

  return (
    <AuthLayout>
      <form className="auth-form" onSubmit={handleSubmit} aria-busy={loading} aria-describedby={error ? "register-error" : undefined}>
        <h1>建立自己的发件节奏</h1>
        <p className="auth-form-intro">创建见信账号。联系人、模板与发送记录按账号独立保存。</p>
        <div className="auth-fields">
          <div className="auth-field">
            <Label htmlFor="name">怎么称呼你 <span className="font-normal text-muted-foreground">（可选）</span></Label>
            <Input id="name" name="name" placeholder="你的称呼" autoComplete="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </div>
          <div className="auth-field">
            <Label htmlFor="email">邮箱地址</Label>
            <Input id="email" name="email" type="email" placeholder="用于登录的邮箱" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </div>
          <div className="auth-field">
            <Label htmlFor="password">设置密码</Label>
            <Input id="password" name="password" type="password" autoComplete="new-password" aria-describedby="password-help" required minLength={6} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            <small id="password-help">至少 6 位，建议使用不与其他网站重复的密码。</small>
          </div>
        </div>
        <p id="register-error" className="auth-error" role="status" aria-live="polite">{error}</p>
        <Button type="submit" className="auth-submit" disabled={loading}>
          {loading ? <><LoaderCircle className="animate-spin" aria-hidden="true" />正在创建…</> : <>创建账号<ArrowRight aria-hidden="true" /></>}
        </Button>
        <p className="auth-switch">已有账号？ <Link href="/login">登录见信</Link></p>
      </form>
    </AuthLayout>
  );
}
