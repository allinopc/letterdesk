"use client";

import { Badge } from "@/components/ui/badge";

export interface TaskPreview {
  previewToken: string;
  summary: { matched: number; eligible: number; duplicate: number; blacklisted: number; tagExcluded: number; invalid: number };
  template: { name: string; subjects: string[]; candidateSources: { key: string; scope: "local" | "global"; mode: "random" | "sequential" }[] };
  samples: { ordinal: number; email: string; subject: string; html: string; text: string; missingVariables: string[]; randomIsSample: boolean }[];
  checks: { severity: "error" | "warning" | "info"; code: string; message: string }[];
  accounts: { id: string; name: string; email: string; enabled: boolean; todaySent: number; dailyLimit: number; sendInterval: number }[];
  generatedAt: string;
}

export function TaskPreflight({ preview, valid }: { preview: TaskPreview; valid: boolean }) {
  const labels = { matched: "分组内匹配", eligible: "可进入发送名单", duplicate: "重复排除", blacklisted: "黑名单排除", tagExcluded: "标签排除", invalid: "无效邮箱" };
  return <div className="space-y-4" aria-live="polite">
    <p className={valid ? "text-sm text-muted-foreground" : "rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"}>
      {valid ? `核对时间：${new Date(preview.generatedAt).toLocaleString("zh-CN")}（浏览器时区）` : "此核对结果已失效。请重新核对名单与内容后再确认启动；仍可保存草稿。"}
    </p>
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {Object.entries(labels).map(([key, label]) => <div key={key} className="rounded-md border p-3"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 text-xl font-semibold tabular-nums">{preview.summary[key as keyof TaskPreview["summary"]]}</dd></div>)}
    </dl>
    <section className="space-y-2 rounded-md border p-3">
      <h3 className="font-medium">内容规则核对</h3>
      <p className="text-xs text-muted-foreground">仅列出规则命中依据，不能据此保证送达、收件箱位置或满足所有法律要求。</p>
      {preview.checks.length ? <ul className="space-y-2">{preview.checks.map((check, index) => <li key={`${check.code}-${index}`} className={`flex items-start gap-2 text-sm ${check.severity === "error" ? "text-destructive" : ""}`}><Badge variant="outline" className="shrink-0">{check.severity === "error" ? "需修正" : check.severity === "warning" ? "请留意" : "提示"}</Badge><span className="min-w-0 break-words">{check.message}</span></li>)}</ul> : <p className="text-sm text-muted-foreground">当前未返回规则提示。</p>}
    </section>
    <section className="space-y-2 rounded-md border p-3">
      <h3 className="font-medium">模板：{preview.template.name}</h3>
      <p className="text-xs text-muted-foreground">主题按合格收件人顺序循环；新任务从第一个主题开始。</p>
      <ol className="list-inside list-decimal space-y-1 text-sm [overflow-wrap:anywhere]">{preview.template.subjects.map((subject, index) => <li key={index}>{subject}</li>)}</ol>
      <h4 className="pt-2 text-sm font-medium">实际生效的候选变量</h4>
      {preview.template.candidateSources.length ? <ul className="space-y-1 text-xs">{preview.template.candidateSources.map(source => <li key={source.key} className="break-words">{`{{${source.key}}}`} · {source.scope === "local" ? "模板局部" : "全局"} · {source.mode === "random" ? "随机" : "顺序"}</li>)}</ul> : <p className="text-xs text-muted-foreground">无候选变量，沿用联系人变量。</p>}
      <p className="text-xs text-muted-foreground">同名时局部覆盖全局，候选变量覆盖联系人扩展值；同封邮件内取值一致。</p>
    </section>
    <section className="space-y-2 rounded-md border p-3">
      <h3 className="font-medium">发件账户与额度</h3>
      {preview.accounts.map(account => <p key={account.id} className="break-words text-sm">{account.name} · {account.email} · 今日已用 {account.todaySent}/{account.dailyLimit} · 账号间隔 {account.sendInterval / 1000} 秒{!account.enabled && " · 已禁用"}</p>)}
      <p className="text-xs text-muted-foreground">实际间隔取任务与账号间隔的较大值；日额度与等待间隔可能使任务分批完成。</p>
    </section>
    <section className="space-y-3">
      <h3 className="font-medium">收件人与内容样例</h3>
      <p className="text-xs text-muted-foreground">这是核对样例，并非已发送结果。随机候选可能与正式冻结时不同；预览禁用脚本和外部资源。</p>
      {preview.samples.length ? preview.samples.map((sample, index) => <details key={`${sample.email}-${index}`} className="rounded-md border p-3" open={index === 0}>
        <summary className="cursor-pointer break-words text-sm font-medium">第 {sample.ordinal} 封 · {sample.email}{sample.randomIsSample && " · 随机样例"}</summary>
        <p className="my-3 break-words text-sm">主题：{sample.subject}</p>
        {sample.missingVariables.length > 0 && <p className="mb-3 break-words text-sm text-destructive">缺少变量：{sample.missingVariables.join("、")}</p>}
        <iframe title={`邮件样例 ${index + 1}`} sandbox="" referrerPolicy="no-referrer" srcDoc={sample.html} className="h-[320px] w-full rounded border bg-white" />
        {sample.text && <details className="mt-2 text-xs"><summary className="cursor-pointer py-2">查看纯文本</summary><pre className="whitespace-pre-wrap break-words font-sans">{sample.text}</pre></details>}
      </details>) : <p className="text-sm text-muted-foreground">暂无可展示的收件人样例。</p>}
    </section>
  </div>;
}
