"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, ArrowUpRight, Check, CircleAlert, Clock3, LoaderCircle, Plus, RefreshCw, Send, X } from "lucide-react";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { describeSendStatus, type SendDiagnosticRecord } from "@/lib/send-queue/error-catalog";

interface Stats {
  totalContacts: number; totalAccounts: number; todaySent: number; activeTasks: number;
  completedTasks: number; trend: { date: string; count: number }[];
}
interface SendRecord extends SendDiagnosticRecord {
  id: string; taskId: string; contactEmail: string; contactName: string | null;
  customer?: string | null; accountEmail: string | null; status: string; sentAt: string;
}
const metrics = [
  { key: "todaySent", label: "今日发送", note: "发件账号今日累计" },
  { key: "activeTasks", label: "发送中任务", note: "当前正在执行" },
  { key: "totalContacts", label: "联系人", note: "已整理的收件人" },
  { key: "totalAccounts", label: "发件账号", note: "已添加的邮件账号" },
] as const;
const statuses = {
  success: { label: "SMTP已接受", icon: Check, tone: "success" },
  failed: { label: "发送失败", icon: X, tone: "failed" },
  sending: { label: "发送中", icon: LoaderCircle, tone: "sending" },
  queued: { label: "等待发送", icon: Clock3, tone: "queued" },
  pending: { label: "历史待核对", icon: CircleAlert, tone: "unknown" },
  unknown: { label: "待核对", icon: CircleAlert, tone: "unknown" },
};
function Status({ record }: { record: SendRecord }) {
  const item = statuses[record.status as keyof typeof statuses] ?? { label: "未知状态", icon: CircleAlert, tone: "unknown" };
  const Icon = item.icon;
  return <span className={`status-badge status-${item.tone}`}><Icon className="size-3" aria-hidden="true" />{describeSendStatus(record).label}</span>;
}
function responseError(status: number, subject: string) {
  if (status === 401) return "登录已失效，请重新登录后查看。";
  if (status === 403) return `当前账号没有查看${subject}的权限。`;
  return `${subject}暂时无法加载，请重试。`;
}
function parseStats(value: unknown): Stats {
  const data = value as Stats;
  if (!data || metrics.some(({ key }) => typeof data[key] !== "number" || !Number.isFinite(data[key])) ||
    typeof data.completedTasks !== "number" || !Array.isArray(data.trend) ||
    data.trend.some((point) => typeof point?.date !== "string" || typeof point.count !== "number" || !Number.isFinite(point.count))) {
    throw new Error("统计数据格式异常，请稍后重试。");
  }
  return data;
}
function parseRecords(value: unknown): SendRecord[] {
  const data = value as { data?: SendRecord[] };
  if (!data || !Array.isArray(data.data) || data.data.some((row) => !row ||
    [row.id, row.taskId, row.contactEmail, row.status, row.sentAt].some((field) => typeof field !== "string") ||
    [row.contactName, row.accountEmail, row.customer].some((field) => field != null && typeof field !== "string"))) {
    throw new Error("发送记录格式异常，请稍后重试。");
  }
  return data.data;
}
function recordDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "时间待确认" : date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
}
function ErrorState({ message, retry }: { message: string; retry: () => void }) {
  return <div className="state-block" role="status"><CircleAlert aria-hidden="true" /><strong>暂时没有取到数据</strong><p>{message}</p><Button variant="outline" onClick={retry}><RefreshCw aria-hidden="true" />重新加载</Button></div>;
}

export default function DashboardPage() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [records, setRecords] = useState<SendRecord[]>([]);
  const [statsLoading, setStatsLoading] = useState(true);
  const [recordsLoading, setRecordsLoading] = useState(true);
  const [statsError, setStatsError] = useState("");
  const [recordsError, setRecordsError] = useState("");

  const statsRequest = useRef<AbortController | null>(null);
  const recordsRequest = useRef<AbortController | null>(null);
  const loadStats = useCallback((signal: AbortSignal) => {
    return fetch("/api/stats", { cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) })
      .then(async (res) => {
        if (!res.ok) throw new Error(responseError(res.status, "统计数据"));
        return parseStats(await res.json());
      })
      .then((data) => { if (!signal.aborted) setStats(data); })
      .catch((error: unknown) => {
        if (!signal.aborted) setStatsError(error instanceof Error && error.name === "Error" ? error.message : "统计数据请求未完成，请检查网络后重试。");
      })
      .finally(() => { if (!signal.aborted) setStatsLoading(false); });
  }, []);
  const loadRecords = useCallback((signal: AbortSignal) => {
    return fetch("/api/logs?page=1&pageSize=10", { cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) })
      .then(async (res) => {
        if (!res.ok) throw new Error(responseError(res.status, "发送记录"));
        return parseRecords(await res.json());
      })
      .then((data) => { if (!signal.aborted) setRecords(data); })
      .catch((error: unknown) => {
        if (!signal.aborted) setRecordsError(error instanceof Error && error.name === "Error" ? error.message : "发送记录请求未完成，请检查网络后重试。");
      })
      .finally(() => { if (!signal.aborted) setRecordsLoading(false); });
  }, []);
  useEffect(() => {
    const statsController = new AbortController();
    const recordsController = new AbortController();
    statsRequest.current = statsController;
    recordsRequest.current = recordsController;
    void loadStats(statsController.signal);
    void loadRecords(recordsController.signal);
    return () => {
      statsRequest.current?.abort();
      recordsRequest.current?.abort();
    };
  }, [loadStats, loadRecords]);
  function refreshStats() {
    statsRequest.current?.abort();
    const controller = new AbortController();
    statsRequest.current = controller;
    setStatsLoading(true); setStatsError(""); void loadStats(controller.signal);
  }
  function refreshRecords() {
    recordsRequest.current?.abort();
    const controller = new AbortController();
    recordsRequest.current = controller;
    setRecordsLoading(true); setRecordsError(""); void loadRecords(controller.signal);
  }

  const trendTotal = stats?.trend.reduce((sum, point) => sum + point.count, 0) ?? 0;
  return (
    <div className="workbench">
      <header className="page-heading">
        <div><h1>工作台</h1><p>准备好内容，让每一次发送都有据可查。</p></div>
        <Link href="/tasks" className="primary-action"><Plus className="size-4" aria-hidden="true" />新建发送任务</Link>
      </header>

      <section aria-label="发送概览" aria-busy={statsLoading}>
        {statsError ? <div className="stats-error"><ErrorState message={statsError} retry={refreshStats} /></div> : (
          <dl className="metrics-strip">
            {metrics.map((metric) => <div className="metric" key={metric.key}>
              <dt>{metric.label}</dt>
              <dd>{statsLoading ? <span className="skeleton skeleton-value" aria-label="加载中" /> : stats?.[metric.key].toLocaleString("zh-CN")}</dd>
              <small>{metric.note}</small>
            </div>)}
          </dl>
        )}
      </section>

      <section className="panel" aria-labelledby="ledger-heading" aria-busy={recordsLoading}>
        <div className="panel-heading">
          <div><h2 id="ledger-heading">发送台账</h2><p>最近 10 条逐封发送记录</p></div>
          <div className="panel-actions">
            <Button variant="ghost" size="icon" aria-label="刷新发送台账" title="刷新发送台账" disabled={recordsLoading} onClick={refreshRecords}><RefreshCw className={recordsLoading ? "animate-spin" : ""} aria-hidden="true" /></Button>
            <Link href="/logs" className="text-link">全部记录<ArrowUpRight className="size-4" aria-hidden="true" /></Link>
          </div>
        </div>
        {recordsLoading ? <div aria-label="正在加载发送记录">{[0, 1, 2].map((row) => <div className="record-skeleton" key={row}><span className="skeleton" /><span className="skeleton" /><span className="skeleton" /></div>)}</div>
          : recordsError ? <ErrorState message={recordsError} retry={refreshRecords} />
          : records.length === 0 ? <div className="state-block"><Send aria-hidden="true" /><strong>第一封邮件，从准备开始</strong><p>还没有发送记录。整理联系人与邮件模板后，即可在发送任务中安排邮件。</p><Link className="text-link" href="/contacts">整理联系人<ArrowRight className="size-4" aria-hidden="true" /></Link></div>
          : <>
            <div className="ledger-table"><Table>
              <caption className="sr-only">最近 10 条邮件发送记录，包含收件人、任务编号、发件账号、状态与记录时间。</caption>
              <TableHeader><TableRow><TableHead>收件人</TableHead><TableHead>发件账号 / 任务</TableHead><TableHead>发送状态</TableHead><TableHead className="text-right">记录时间</TableHead></TableRow></TableHeader>
              <TableBody>{records.map((record) => <TableRow key={record.id}>
                <TableCell><span className="ledger-primary">{record.contactName || record.contactEmail}</span>{record.contactName && <span className="ledger-secondary">{record.contactEmail}</span>}{record.customer && <span className="ledger-secondary">{record.customer}</span>}</TableCell>
                <TableCell><span>{record.accountEmail || "未记录发件账号"}</span><span className="ledger-secondary" title={record.taskId}>任务 {record.taskId.slice(0, 8)}</span></TableCell>
                <TableCell><Status record={record} /></TableCell>
                <TableCell className="text-right text-muted-foreground tabular-nums"><time dateTime={record.sentAt}>{recordDate(record.sentAt)}</time></TableCell>
              </TableRow>)}</TableBody>
            </Table></div>
            <ul className="ledger-mobile" aria-label="最近发送记录">{records.map((record) => <li key={record.id}>
              <div className="ledger-mobile-top"><div><span className="ledger-primary">{record.contactName || record.contactEmail}</span>{record.contactName && <span className="ledger-secondary">{record.contactEmail}</span>}{record.customer && <span className="ledger-secondary">{record.customer}</span>}</div><Status record={record} /></div>
              <div className="ledger-mobile-bottom"><span>发件：{record.accountEmail || "未记录"}</span><time dateTime={record.sentAt}>{recordDate(record.sentAt)}</time></div>
              <span className="ledger-secondary" title={record.taskId}>任务 {record.taskId.slice(0, 8)}</span>
            </li>)}</ul>
          </>}
      </section>

      <div className="dashboard-secondary">
        <section className="panel" aria-labelledby="trend-heading" aria-busy={statsLoading}>
          <div className="panel-heading"><div><h2 id="trend-heading">近 7 日发送</h2><p>按发送记录统计，包含各发送状态</p></div><Button variant="ghost" size="icon" disabled={statsLoading} onClick={refreshStats} aria-label="刷新统计和趋势" title="刷新统计和趋势"><RefreshCw className={statsLoading ? "animate-spin" : ""} aria-hidden="true" /></Button></div>
          {statsLoading ? <div className="state-block"><span className="skeleton w-full h-32" aria-label="正在加载发送趋势" /></div>
            : statsError ? <ErrorState message={statsError} retry={refreshStats} />
            : trendTotal === 0 ? <div className="state-block"><strong>近 7 日还没有发送记录</strong><p>发送邮件后，这里会呈现每日的记录变化。</p></div>
            : <div className="trend-chart" role="img" aria-label={`近7日共${trendTotal}条发送记录。${stats?.trend.map((point) => `${point.date}：${point.count}条`).join("；")}`}>
              <ResponsiveContainer width="100%" height="100%"><BarChart data={stats?.trend} barSize={24} margin={{ top: 8, right: 8, left: -24, bottom: 0 }} accessibilityLayer>
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis dataKey="date" axisLine={false} tickLine={false} tickFormatter={(date: string) => date.slice(5).replace("-", "/")} tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} tickMargin={12} />
                <YAxis allowDecimals={false} axisLine={false} tickLine={false} domain={[0, "auto"]} tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} />
                <Tooltip cursor={{ fill: "var(--secondary)" }} contentStyle={{ backgroundColor: "var(--popover)", color: "var(--foreground)", border: "1px solid var(--border)", borderRadius: "var(--radius-control)", fontSize: "var(--fs-xs)" }} labelFormatter={(label) => `${label}`} formatter={(value) => [`${value} 条`, "发送记录"]} />
                <Bar dataKey="count" fill="var(--primary)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
              </BarChart></ResponsiveContainer>
            </div>}
        </section>
        <section className="panel" aria-labelledby="workflow-heading">
          <div className="panel-heading"><div><h2 id="workflow-heading">把发件准备好</h2><p>从收件人到复盘，按自己的节奏推进。</p></div></div>
          <ol className="workflow-list">
            <li><Link href="/contacts" className="workflow-link"><span><strong>整理收件人</strong><small>导入联系人，检查分组与黑名单</small></span><ArrowUpRight className="size-4 shrink-0" aria-hidden="true" /></Link></li>
            <li><Link href="/templates" className="workflow-link"><span><strong>准备邮件内容</strong><small>编辑主题、正文与个性化变量</small></span><ArrowUpRight className="size-4 shrink-0" aria-hidden="true" /></Link></li>
            <li><Link href="/accounts" className="workflow-link"><span><strong>检查发件账号</strong><small>配置邮箱连接与每日发送额度</small></span><ArrowUpRight className="size-4 shrink-0" aria-hidden="true" /></Link></li>
          </ol>
        </section>
      </div>
    </div>
  );
}
