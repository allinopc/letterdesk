"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { LoaderCircle, ArrowRight } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AuthLayout } from "@/components/auth-layout";

export default function LoginPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [form, setForm] = useState({ email: "", password: "" });

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (loading) return;
    setError(""); setLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form), signal: AbortSignal.timeout(20000),
      });
      const data = await res.json();
      if (!res.ok) { setError(typeof data?.error === "string" ? data.error : "登录失败，请核对邮箱与密码后重试。"); return; }
      // Keep the existing browser-cookie check before navigating into the app.
      const meRes = await fetch("/api/auth/me", { cache: "no-store", signal: AbortSignal.timeout(15000) });
      if (meRes.ok) {
        toast.success("登录成功");
        router.replace("/");
        router.refresh();
        return;
      }
      setError("登录已成功，但浏览器未能保存会话。请允许此站点使用 Cookie，或在无痕窗口中重试。");
    } catch {
      setError("连接未完成，请检查网络后重试。已填写的内容会保留。");
    } finally { setLoading(false); }
  }

  return (
    <AuthLayout>
      <form className="auth-form" onSubmit={handleSubmit} aria-busy={loading} aria-describedby={error ? "login-error" : undefined}>
        <h1>回到你的工作台</h1>
        <p className="auth-form-intro">登录见信，继续准备下一封邮件。</p>
        <div className="auth-fields">
          <div className="auth-field">
            <Label htmlFor="email">邮箱地址</Label>
            <Input id="email" name="email" type="email" placeholder="用于登录的邮箱" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </div>
          <div className="auth-field">
            <Label htmlFor="password">密码</Label>
            <Input id="password" name="password" type="password" autoComplete="current-password" required minLength={6} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
          </div>
        </div>
        <p id="login-error" className="auth-error" role="status" aria-live="polite">{error}</p>
        <Button type="submit" className="auth-submit" disabled={loading}>
          {loading ? <><LoaderCircle className="animate-spin" aria-hidden="true" />正在登录…</> : <>登录工作台<ArrowRight aria-hidden="true" /></>}
        </Button>
        <p className="auth-switch">还没有账号？ <Link href="/register">创建见信账号</Link></p>
      </form>
    </AuthLayout>
  );
}
