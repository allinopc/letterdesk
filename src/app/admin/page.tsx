"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ListPagination } from "@/components/list-pagination";
import {
  Shield,
  Users,
  Send,
  RefreshCw,
  Lock,
  Eye,
  Contact as ContactIcon,
  Mail,
  Loader2,
} from "lucide-react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { describeSendStatus, type SendDiagnosticRecord } from "@/lib/send-queue/error-catalog";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";

interface AdminUser {
  id: string;
  email: string;
  name: string | null;
  role: string;
  createdAt: string;
}

interface AdminRecord extends SendDiagnosticRecord {
  id: string;
  userId: string;
  taskId: string;
  contactEmail: string;
  contactName: string | null;
  accountEmail: string | null;
  status: string;
  sentAt: string;
  user: { email: string; name: string | null };
  task: { name: string } | null;
}

interface DetailAccount {
  id: string;
  name: string;
  email: string;
  host: string;
  port: number;
  secure: boolean;
  replyTo: string | null;
  dailyLimit: number;
  hourlyLimit: number;
  enabled: boolean;
  todaySent: number;
  createdAt: string;
}

interface DetailContact {
  id: string;
  name: string | null;
  email: string;
  customer: string | null;
  tags: string;
  groupId: string | null;
  group: { name: string } | null;
  createdAt: string;
}

interface PageInfo { total: number; page: number; pageSize: number; totalPages: number }
type RecordPageInfo = PageInfo;

interface UserDetail {
  accountsPagination: PageInfo;
  contactsPagination: PageInfo;
  user: AdminUser;
  accounts: DetailAccount[];
  contacts: DetailContact[];
  stats: {
    accountCount: number;
    contactCount: number;
    groupCount: number;
    templateCount: number;
    taskCount: number;
    sendRecordCount: number;
  };
}

export default function AdminPage() {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [records, setRecords] = useState<AdminRecord[]>([]);
  const [recordsTotal, setRecordsTotal] = useState(0);
  const [recordsPage, setRecordsPage] = useState(1);
  const [recordsPageSize, setRecordsPageSize] = useState(50);
  const [recordsPagination, setRecordsPagination] = useState<RecordPageInfo>({ total: 0, page: 1, pageSize: 50, totalPages: 0 });
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);

  const [error, setError] = useState("");
  const [usersTotal, setUsersTotal] = useState(0);
  const [usersPage, setUsersPage] = useState(1);
  const [usersPageSize, setUsersPageSize] = useState(50);
  const listRequest = useRef<AbortController | null>(null);
  const listSequence = useRef(0);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detail, setDetail] = useState<UserDetail | null>(null);
  const [detailUser, setDetailUser] = useState<AdminUser | null>(null);
  const [detailError, setDetailError] = useState("");
  const [contactPage, setContactPage] = useState(1);
  const [contactPageSize, setContactPageSize] = useState(50);
  const [accountPage, setAccountPage] = useState(1);
  const [accountPageSize, setAccountPageSize] = useState(50);
  const detailRequest = useRef<AbortController | null>(null);
  const detailSequence = useRef(0);

  function openDetail(u: AdminUser) {
    detailRequest.current?.abort();
    ++detailSequence.current;
    setDetailUser(u); setDetail(null); setDetailError("");
    setContactPage(1); setAccountPage(1); setDetailLoading(true); setDetailOpen(true);
  }

  const loadDetail = useCallback(async (signal: AbortSignal) => {
    if (signal.aborted || !detailUser) return;
    const current = ++detailSequence.current;
    setDetailLoading(true); setDetailError("");
    try {
      const query = new URLSearchParams({ contactPage: String(contactPage), contactPageSize: String(contactPageSize), accountPage: String(accountPage), accountPageSize: String(accountPageSize) });
      const res = await fetch(`/api/admin/users/${encodeURIComponent(detailUser.id)}?${query}`, { cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]) });
      if (!res.ok) throw new Error("用户详情加载失败，请重试。");
      const next = await res.json();
      if (next.user?.id !== detailUser.id || !Array.isArray(next.contacts) || !Array.isArray(next.accounts) || !next.contactsPagination || !next.accountsPagination) throw new Error("用户详情响应异常，请重试。");
      if (!signal.aborted && current === detailSequence.current) setDetail(next);
    } catch (cause) {
      if (!signal.aborted && current === detailSequence.current) setDetailError(cause instanceof Error ? cause.message : "用户详情加载失败，请重试。");
    } finally {
      if (!signal.aborted && current === detailSequence.current) setDetailLoading(false);
    }
  }, [detailUser, contactPage, contactPageSize, accountPage, accountPageSize]);

  useEffect(() => {
    if (!detailOpen) return;
    const controller = new AbortController(); detailRequest.current = controller;
    queueMicrotask(() => { void loadDetail(controller.signal); });
    return () => { controller.abort(); detailRequest.current?.abort(); };
  }, [detailOpen, loadDetail]);

  function retryDetail() {
    detailRequest.current?.abort();
    const controller = new AbortController(); detailRequest.current = controller;
    void loadDetail(controller.signal);
  }

  function parseTags(raw: string): string[] {
    try {
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.filter(Boolean) : [];
    } catch {
      return [];
    }
  }

  const loadData = useCallback(async (signal: AbortSignal) => {
    if (signal.aborted) return;
    const current = ++listSequence.current;
    setLoading(true); setForbidden(false); setError("");
    try {
      const combined = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
      const uRes = await fetch(`/api/admin/users?page=${usersPage}&pageSize=${usersPageSize}`, { cache: "no-store", signal: combined });
      if (signal.aborted || current !== listSequence.current) return;
      if (uRes.status === 403) { setForbidden(true); return; }
      if (!uRes.ok) throw new Error("获取用户列表失败，请重试。");
      const u = await uRes.json();
      if (!Array.isArray(u.users) || !Number.isFinite(u.total)) throw new Error("用户列表响应异常，请重试。");
      const rRes = await fetch(`/api/admin/records?page=${recordsPage}&pageSize=${recordsPageSize}`, { cache: "no-store", signal: combined });
      if (!rRes.ok) throw new Error("获取发送记录失败，请重试。");
      const r = await rRes.json();
      if (!Array.isArray(r.data) || !Number.isFinite(r.total) || r.page !== recordsPage || r.pageSize !== recordsPageSize) throw new Error("发送记录响应异常，请重试。");
      if (!signal.aborted && current === listSequence.current) { setUsers(u.users); setUsersTotal(u.total); setRecords(r.data); setRecordsTotal(r.total); setRecordsPagination({ total: r.total, page: r.page, pageSize: r.pageSize, totalPages: r.totalPages }); }
    } catch (cause) {
      if (!signal.aborted && current === listSequence.current) setError(cause instanceof Error ? cause.message : "系统管理数据加载失败，请重试。");
    } finally {
      if (!signal.aborted && current === listSequence.current) setLoading(false);
    }
  }, [usersPage, usersPageSize, recordsPage, recordsPageSize]);

  useEffect(() => {
    const controller = new AbortController(); listRequest.current = controller;
    queueMicrotask(() => { void loadData(controller.signal); });
    return () => { controller.abort(); listRequest.current?.abort(); };
  }, [loadData]);

  function refresh() {
    listRequest.current?.abort();
    const controller = new AbortController(); listRequest.current = controller;
    void loadData(controller.signal);
  }

  const getStatusBadge = (record: AdminRecord) => {
    const status = describeSendStatus(record);
    return <Badge variant={status.variant} className="whitespace-normal">{status.label}</Badge>;
  };

  const getRoleBadge = (role: string) => {
    return role === "admin" ? (
      <Badge variant="default" className="bg-purple-600">管理员</Badge>
    ) : (
      <Badge variant="secondary">用户</Badge>
    );
  };

  if (forbidden) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <Shield className="h-6 w-6 text-purple-500" />
          系统管理
        </h1>
        <Card>
          <CardContent className="py-16 flex flex-col items-center text-muted-foreground">
            <Lock className="h-10 w-10 mb-3" />
            <p>仅管理员可访问此页面</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <Shield className="h-6 w-6 text-purple-500" />
          系统管理
        </h1>
        <div className="grid grid-cols-1 gap-6">
          {[...Array(2)].map((_, i) => (
            <Card key={i} className="animate-pulse">
              <CardContent className="p-6 h-[200px]" />
            </Card>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Shield className="h-6 w-6 text-purple-500" />
            系统管理
          </h1>
          <p className="text-muted-foreground text-sm mt-1">
            查看所有注册用户与全站群发记录
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={refresh}>
          <RefreshCw className="mr-2 h-4 w-4" />
          刷新
        </Button>
      </div>

      {error && <div role="alert" className="rounded-md border border-destructive/30 p-4 text-sm">{error}<Button variant="outline" size="sm" className="ml-3" onClick={refresh}>重新加载</Button></div>}
      {/* 用户列表 */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle className="text-base flex items-center gap-2">
            <Users className="h-4 w-4" />
            注册用户（{usersTotal}）
          </CardTitle>
        </CardHeader>
        <CardContent>
          {users.length > 0 ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>邮箱</TableHead>
                  <TableHead>姓名</TableHead>
                  <TableHead>角色</TableHead>
                  <TableHead>注册时间</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {users.map((u) => (
                  <TableRow
                    key={u.id}
                    className="cursor-pointer"
                    onClick={() => openDetail(u)}
                  >
                    <TableCell className="font-medium">{u.email}</TableCell>
                    <TableCell>{u.name || "-"}</TableCell>
                    <TableCell>{getRoleBadge(u.role)}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {new Date(u.createdAt).toLocaleString("zh-CN")}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={(e) => {
                          e.stopPropagation();
                          openDetail(u);
                        }}
                      >
                        <Eye className="mr-1 h-3.5 w-3.5" />
                        查看
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <div className="py-12 text-center text-muted-foreground">暂无用户</div>
          )}
          <ListPagination label="注册用户" total={usersTotal} page={usersPage} pageSize={usersPageSize} onPageChange={setUsersPage} onPageSizeChange={(size) => { setUsersPageSize(size); setUsersPage(1); }} />
        </CardContent>
      </Card>

      {/* 全站发送记录 */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle className="text-base flex items-center gap-2">
            <Send className="h-4 w-4" />
            全站群发记录（共 {recordsTotal}）
          </CardTitle>
        </CardHeader>
        <CardContent>
          {records.length > 0 ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>发送者</TableHead>
                  <TableHead>任务</TableHead>
                  <TableHead>收件邮箱</TableHead>
                  <TableHead>收件人</TableHead>
                  <TableHead>发件账号</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>时间</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {records.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="text-xs">{r.user?.email || "-"}</TableCell>
                    <TableCell className="text-xs">{r.task?.name || r.taskId?.slice(0, 8)}</TableCell>
                    <TableCell className="font-mono text-xs">{r.contactEmail}</TableCell>
                    <TableCell className="text-xs">{r.contactName || "-"}</TableCell>
                    <TableCell className="font-mono text-xs">{r.accountEmail || "-"}</TableCell>
                    <TableCell>{getStatusBadge(r)}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {new Date(r.sentAt).toLocaleString("zh-CN")}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <div className="py-12 text-center text-muted-foreground">暂无发送记录</div>
          )}
          <ListPagination label="全站发送记录" total={recordsPagination.total} page={recordsPagination.page} pageSize={recordsPagination.pageSize} onPageChange={setRecordsPage} onPageSizeChange={(size) => { setRecordsPageSize(size); setRecordsPage(1); }} />
        </CardContent>
      </Card>

      {/* 用户详情弹窗：联系人 + 绑定邮箱 */}
      <Dialog open={detailOpen} onOpenChange={(open) => { setDetailOpen(open); if (!open) { detailRequest.current?.abort(); ++detailSequence.current; } }}>
        <DialogContent className="sm:max-w-4xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Users className="h-4 w-4" />
              用户详情
            </DialogTitle>
            <DialogDescription>
              {detailUser ? `${detailUser.email}${detailUser.name ? ` · ${detailUser.name}` : ""}` : "用户详情"}
            </DialogDescription>
          </DialogHeader>

          {detailError && <div role="alert" className="rounded-md border border-destructive/30 p-3 text-sm">{detailError}<Button variant="outline" size="sm" className="ml-3" onClick={retryDetail}>重试详情</Button></div>}
          {detailLoading ? (
            <div className="py-16 flex items-center justify-center text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin mr-2" />
              加载中…
            </div>
          ) : detail ? (
            <div className="space-y-6">
              {/* 统计概览 */}
              <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                {[
                  { label: "绑定邮箱", value: detail.stats.accountCount },
                  { label: "联系人", value: detail.stats.contactCount },
                  { label: "分组", value: detail.stats.groupCount },
                  { label: "模板", value: detail.stats.templateCount },
                  { label: "任务", value: detail.stats.taskCount },
                  { label: "发送记录", value: detail.stats.sendRecordCount },
                ].map((s) => (
                  <div
                    key={s.label}
                    className="rounded-xl bg-muted/40 p-3 text-center"
                  >
                    <div className="text-lg font-semibold">{s.value}</div>
                    <div className="text-[11px] text-muted-foreground">
                      {s.label}
                    </div>
                  </div>
                ))}
              </div>

              {/* 绑定邮箱（发件账号） */}
              <div>
                <div className="flex items-center gap-2 mb-2 text-sm font-medium">
                  <Mail className="h-4 w-4" />
                  绑定邮箱（{detail.stats.accountCount}）
                </div>
                {detail.accounts.length > 0 ? (
                  <div className="rounded-xl border overflow-hidden">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>名称</TableHead>
                          <TableHead>邮箱</TableHead>
                          <TableHead>SMTP 服务器</TableHead>
                          <TableHead>端口</TableHead>
                          <TableHead>状态</TableHead>
                          <TableHead>日限/时限</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {detail.accounts.map((a) => (
                          <TableRow key={a.id}>
                            <TableCell className="text-xs">{a.name}</TableCell>
                            <TableCell className="font-mono text-xs">
                              {a.email}
                            </TableCell>
                            <TableCell className="font-mono text-xs">
                              {a.host}
                            </TableCell>
                            <TableCell className="text-xs">
                              {a.port}
                              {a.secure ? " (SSL)" : ""}
                            </TableCell>
                            <TableCell>
                              {a.enabled ? (
                                <Badge className="bg-green-600">启用</Badge>
                              ) : (
                                <Badge variant="secondary">停用</Badge>
                              )}
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">
                              {a.dailyLimit}/{a.hourlyLimit}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                ) : (
                  <div className="py-8 text-center text-sm text-muted-foreground rounded-xl bg-muted/30">
                    该用户暂无绑定邮箱
                  </div>
                )}
                <ListPagination label="用户绑定邮箱" total={detail.accountsPagination.total} page={detail.accountsPagination.page} pageSize={detail.accountsPagination.pageSize} onPageChange={setAccountPage} onPageSizeChange={(size) => { setAccountPageSize(size); setAccountPage(1); }} />
              </div>

              {/* 联系人 */}
              <div>
                <div className="flex items-center gap-2 mb-2 text-sm font-medium">
                  <ContactIcon className="h-4 w-4" />
                  联系人（{detail.stats.contactCount}）
                </div>
                {detail.contacts.length > 0 ? (
                  <div className="rounded-xl border overflow-hidden max-h-[320px] overflow-y-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>邮箱</TableHead>
                          <TableHead>姓名</TableHead>
                          <TableHead>客户</TableHead>
                          <TableHead>分组</TableHead>
                          <TableHead>标签</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {detail.contacts.map((c) => {
                          const tags = parseTags(c.tags);
                          return (
                            <TableRow key={c.id}>
                              <TableCell className="font-mono text-xs">
                                {c.email}
                              </TableCell>
                              <TableCell className="text-xs">
                                {c.name || "-"}
                              </TableCell>
                              <TableCell className="text-xs">
                                {c.customer || "-"}
                              </TableCell>
                              <TableCell className="text-xs">
                                {c.group?.name || "-"}
                              </TableCell>
                              <TableCell>
                                <div className="flex flex-wrap gap-1">
                                  {tags.length > 0 ? (
                                    tags.map((t, i) => (
                                      <Badge
                                        key={i}
                                        variant="secondary"
                                        className="text-[10px]"
                                      >
                                        {t}
                                      </Badge>
                                    ))
                                  ) : (
                                    <span className="text-xs text-muted-foreground">
                                      -
                                    </span>
                                  )}
                                </div>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                ) : (
                  <div className="py-8 text-center text-sm text-muted-foreground rounded-xl bg-muted/30">
                    该用户暂无联系人
                  </div>
                )}
                <ListPagination label="用户联系人" total={detail.contactsPagination.total} page={detail.contactsPagination.page} pageSize={detail.contactsPagination.pageSize} onPageChange={setContactPage} onPageSizeChange={(size) => { setContactPageSize(size); setContactPage(1); }} />
              </div>
            </div>
          ) : (
            <div className="py-16 text-center text-muted-foreground">
              加载失败，请重试
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
