"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { ListPagination } from "@/components/list-pagination";
import { ContactEditor, contactJson, contactTags, type Contact, type ContactGroup } from "@/components/contact-editor";
import { ContactImportDialog } from "@/components/contact-import-dialog";
import { DEFAULT_LIST_PAGE_SIZE } from "@/lib/list-pagination";
import { runContactBatch, type ContactBatchResult } from "@/lib/contact-operations";

interface ContactPage { data: Contact[]; total: number; totalAll: number; page: number; pageSize: number; totalPages: number }
interface SelectionSnapshot { key: string; revision: number; selected: Set<string>; matching: Set<string> }
type BatchAction = "delete" | "blacklist" | "move";
const selectClass = "h-9 min-w-0 rounded-md border bg-background px-3 text-sm";
const popupClass = "flex max-h-[90dvh] w-[calc(100%-1rem)] flex-col overflow-hidden p-0 sm:max-w-3xl";
const headerClass = "shrink-0 border-b px-4 pb-4 pt-5 sm:px-6";
const bodyClass = "min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 pb-5 sm:px-6";
const footerClass = "m-0 shrink-0 flex-row flex-wrap rounded-none px-4 sm:px-6";

export default function ContactsPage() {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [total, setTotal] = useState(0);
  const [totalAll, setTotalAll] = useState(0);
  const [tags, setTags] = useState<string[]>([]);
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [revision, setRevision] = useState(0);
  const [selectionSnapshot, setSelectionSnapshot] = useState<SelectionSnapshot | null>(null);
  const [selectionError, setSelectionError] = useState("");
  const [selectionBusy, setSelectionBusy] = useState(false);
  const selectionSequence = useRef(0);
  const selectionController = useRef<AbortController | null>(null);
  const editSequence = useRef(0);
  const editController = useRef<AbortController | null>(null);
  const [editLoadingId, setEditLoadingId] = useState<string | null>(null);
  const [groups, setGroups] = useState<ContactGroup[]>([]);
  const [settledQuery, setSettledQuery] = useState("");
  const [loadError, setLoadError] = useState("");
  const [search, setSearch] = useState("");
  const [groupFilter, setGroupFilter] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_LIST_PAGE_SIZE);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [editor, setEditor] = useState<{ contact: Contact | null } | null>(null);
  const [bulkGroupId, setBulkGroupId] = useState("");
  const [batchConfirm, setBatchConfirm] = useState<{ action: BatchAction; ids: string[]; target: string | null } | null>(null);
  const [batchResults, setBatchResults] = useState<ContactBatchResult[]>([]);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const requestSequence = useRef(0);
  const [groupEditor, setGroupEditor] = useState<{ id: string | null; name: string; description: string } | null>(null);
  const [groupError, setGroupError] = useState("");
  const [groupDiscard, setGroupDiscard] = useState(false);
  const groupInitial = useRef("");
  const [deleteGroup, setDeleteGroup] = useState<ContactGroup | null>(null);
  const [showMerge, setShowMerge] = useState(false);
  const [mergeSource, setMergeSource] = useState("");
  const [mergeTarget, setMergeTarget] = useState("");
  const [mergeError, setMergeError] = useState("");
  const [showImport, setShowImport] = useState(false);

  const refresh = useCallback(async () => { setRevision(current => current + 1); }, []);
  useEffect(() => { const timer = setTimeout(() => setDebouncedSearch(search.trim()), 200); return () => clearTimeout(timer); }, [search]);
  const filtersKey = JSON.stringify([debouncedSearch, groupFilter, tagFilter]);
  const currentFiltersKey = useRef(filtersKey);
  useEffect(() => { currentFiltersKey.current = JSON.stringify([search.trim(), groupFilter, tagFilter]); }, [search, groupFilter, tagFilter]);
  const filtersPending = search.trim() !== debouncedSearch;
  const queryKey = JSON.stringify([filtersKey, page, pageSize, revision]);
  const loading = filtersPending || settledQuery !== queryKey;
  useEffect(() => {
    const controller = new AbortController(); const sequence = ++requestSequence.current;
    const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize), search: debouncedSearch, groupId: groupFilter, tag: tagFilter });
    void contactJson<ContactPage>(`/api/contacts?${query}`, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted && sequence === requestSequence.current) { setContacts(result.data); setTotal(result.total); setTotalAll(result.totalAll); setPage(result.page); setLoadError(""); } })
      .catch(error => { if (!controller.signal.aborted && sequence === requestSequence.current) setLoadError(error instanceof Error ? error.message : "读取联系人失败"); })
      .finally(() => { if (!controller.signal.aborted && sequence === requestSequence.current) setSettledQuery(queryKey); });
    return () => controller.abort();
  }, [page, pageSize, debouncedSearch, groupFilter, tagFilter, revision, queryKey]);
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([contactJson<ContactGroup[]>("/api/groups", { signal: controller.signal }), contactJson<{ tags: string[] }>("/api/contacts/facets", { signal: controller.signal })])
      .then(([nextGroups, facets]) => { if (!controller.signal.aborted) { setGroups(nextGroups); setTags(facets.tags); } })
      .catch(error => { if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : "读取分组与标签失败"); });
    return () => controller.abort();
  }, [revision]);
  useEffect(() => {
    const controller = new AbortController();
    if (!selectedIds.size) return () => controller.abort();
    void contactJson<{ matchingSelectedIds: string[] }>("/api/contacts/selection", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ filters: { search: debouncedSearch, groupId: groupFilter, tag: tagFilter }, selectedIds: [...selectedIds] }), signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) { setSelectionError(""); setSelectionSnapshot({ key: filtersKey, revision, selected: selectedIds, matching: new Set(result.matchingSelectedIds) }); } })
      .catch(error => { if (!controller.signal.aborted) setSelectionError(error instanceof Error ? error.message : "核对隐藏选择失败"); });
    return () => controller.abort();
  }, [selectedIds, filtersKey, debouncedSearch, groupFilter, tagFilter, revision]);
  useEffect(() => { selectionController.current?.abort(); }, [filtersKey, revision]);
  useEffect(() => { editController.current?.abort(); }, [filtersKey, revision]);
  useEffect(() => () => { selectionController.current?.abort(); editController.current?.abort(); }, []);
  const visible = contacts;
  const selectionReady = !selectedIds.size || (!loading && selectionSnapshot?.key === filtersKey && selectionSnapshot.revision === revision && selectionSnapshot.selected === selectedIds);
  const matchingSelected = selectedIds.size && selectionReady ? selectionSnapshot!.matching.size : 0;
  const counts = { total: selectedIds.size, onPage: visible.filter(contact => selectedIds.has(contact.id)).length, matching: matchingSelected, hidden: selectedIds.size - matchingSelected };
  const allPage = visible.length > 0 && visible.every(contact => selectedIds.has(contact.id));
  const allMatching = selectionReady && total > 0 && matchingSelected === total;
  const selectAllMatching = async () => {
    if (selectionBusy || loading || filtersPending || loadError || lock.current) return;
    const key = filtersKey; const sequence = ++selectionSequence.current;
    selectionController.current?.abort(); const controller = new AbortController(); selectionController.current = controller;
    setSelectionBusy(true); setSelectionError("");
    try {
      const result = await contactJson<{ ids: string[] }>("/api/contacts/selection", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ filters: { search: debouncedSearch, groupId: groupFilter, tag: tagFilter } }), signal: controller.signal });
      if (!controller.signal.aborted && sequence === selectionSequence.current && currentFiltersKey.current === key && !lock.current) setSelectedIds(current => { const next = new Set(current); result.ids.forEach(id => { if (allMatching) next.delete(id); else next.add(id); }); return next; });
    } catch (error) { if (!controller.signal.aborted && sequence === selectionSequence.current && currentFiltersKey.current === key) setSelectionError(error instanceof Error ? error.message : "读取全部匹配失败"); }
    finally { if (sequence === selectionSequence.current) setSelectionBusy(false); }
  };
  const openContact = async (id: string) => {
    if (lock.current) return;
    const sequence = ++editSequence.current; editController.current?.abort();
    const controller = new AbortController(); editController.current = controller; setEditLoadingId(id);
    try { const contact = await contactJson<Contact>(`/api/contacts/${id}`, { signal: controller.signal }); if (!controller.signal.aborted && sequence === editSequence.current) setEditor({ contact }); }
    catch (error) { if (!controller.signal.aborted) toast.error(error instanceof Error ? error.message : "读取联系人详情失败"); }
    finally { if (sequence === editSequence.current) setEditLoadingId(null); }
  };
  const selectTargets = (ids: string[], checked: boolean) => { if (!selectionBusy) setSelectedIds(current => { const next = new Set(current); ids.forEach(id => { if (checked) next.add(id); else next.delete(id); }); return next; }); };
  const prepareBatch = (action: BatchAction) => { if (!lock.current && !selectionBusy) setBatchConfirm({ action, ids: [...selectedIds], target: bulkGroupId === "none" ? null : bulkGroupId }); };
  const runBatch = async () => {
    if (!batchConfirm || lock.current) return;
    const operation = batchConfirm;
    lock.current = true; setBusy(true); setBatchResults([]);
    try {
      const results = await runContactBatch(operation.ids, async id => {
        if (operation.action === "delete") return fetch(`/api/contacts/${id}`, { method: "DELETE", signal: AbortSignal.timeout(15000) });
        if (operation.action === "move") return fetch(`/api/contacts/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ groupId: operation.target }), signal: AbortSignal.timeout(15000) });
        let contact = contacts.find(item => item.id === id);
        if (!contact) {
          const response = await fetch(`/api/contacts/${id}`, { cache: "no-store", signal: AbortSignal.timeout(15000) });
          if (!response.ok) return response;
          contact = await response.json() as Contact;
        }
        return fetch("/api/blacklist", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "email", value: contact.email, reason: "联系人批量添加" }), signal: AbortSignal.timeout(15000) });
      });
      setBatchResults(results);
      setSelectedIds(current => { const next = new Set(current); results.filter(result => result.status === "success").forEach(result => next.delete(result.id)); return next; });
      const success = results.filter(result => result.status === "success").length;
      toast.info(`已确认成功 ${success} 项，失败 ${results.filter(result => result.status === "failed").length} 项，未知 ${results.filter(result => result.status === "unknown").length} 项`);
      setBatchConfirm(null); void refresh();
    } finally { lock.current = false; setBusy(false); }
  };
  const openGroup = (group?: ContactGroup) => { const value = { id: group?.id || null, name: group?.name || "", description: group?.description || "" }; groupInitial.current = JSON.stringify(value); setGroupEditor(value); setGroupError(""); };
  const closeGroup = () => { if (lock.current) return; if (JSON.stringify(groupEditor) !== groupInitial.current) setGroupDiscard(true); else setGroupEditor(null); };
  const saveGroup = async () => {
    if (!groupEditor || lock.current) return;
    if (!groupEditor.name.trim()) { setGroupError("请填写分组名称。"); return; }
    lock.current = true; setBusy(true); setGroupError("");
    try { await contactJson(groupEditor.id ? `/api/groups/${groupEditor.id}` : "/api/groups", { method: groupEditor.id ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: groupEditor.name.trim(), description: groupEditor.description }) }); setGroupEditor(null); toast.success("分组已保存"); void refresh(); }
    catch (error) { setGroupError(`${error instanceof Error ? error.message : "保存失败"}，输入已保留。`); }
    finally { lock.current = false; setBusy(false); }
  };
  const removeGroup = async () => {
    if (!deleteGroup || lock.current) return; lock.current = true; setBusy(true);
    try { await contactJson(`/api/groups/${deleteGroup.id}`, { method: "DELETE" }); setDeleteGroup(null); toast.success("分组已删除"); void refresh(); }
    catch (error) { toast.error(error instanceof Error ? error.message : "删除失败"); }
    finally { lock.current = false; setBusy(false); }
  };
  const mergeGroups = async () => {
    if (lock.current || !mergeSource || !mergeTarget || mergeSource === mergeTarget) return;
    lock.current = true; setBusy(true); setMergeError("");
    try { await contactJson(`/api/groups/${mergeSource}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "merge", targetGroupId: mergeTarget }) }); setShowMerge(false); setMergeSource(""); setMergeTarget(""); toast.success("分组已合并"); void refresh(); }
    catch (error) { setMergeError(error instanceof Error ? error.message : "合并失败"); }
    finally { lock.current = false; setBusy(false); }
  };

  return <div className="space-y-6"><div className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="text-2xl font-bold">联系人管理</h1><p className="mt-1 text-sm text-muted-foreground">核对筛选范围与隐藏选择，再执行批量操作。</p></div><Button variant="outline" size="sm" disabled={busy} onClick={() => void refresh()}>刷新名单</Button></div>{loadError && <p role="alert" className="rounded border border-destructive/40 p-3 text-sm text-destructive">{loadError}。已有数据保留，请刷新重试。</p>}
    <Tabs defaultValue="contacts"><TabsList><TabsTrigger value="contacts">联系人列表</TabsTrigger><TabsTrigger value="groups">分组管理</TabsTrigger></TabsList><TabsContent value="contacts" className="space-y-4"><div className="flex flex-wrap gap-2"><Input aria-label="搜索联系人" value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} placeholder="搜索姓名、邮箱或客户" className="sm:max-w-xs" /><select aria-label="筛选联系人分组" className={selectClass} value={groupFilter} onChange={event => { setGroupFilter(event.target.value); setPage(1); }}><option value="">全部分组</option><option value="none">未分组</option>{groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}</select><select aria-label="筛选联系人标签" className={selectClass} value={tagFilter} onChange={event => { setTagFilter(event.target.value); setPage(1); }}><option value="">全部标签</option>{tags.map(tag => <option key={tag} value={tag}>{tag}</option>)}</select><Button size="sm" disabled={busy} onClick={() => { editSequence.current++; editController.current?.abort(); setEditLoadingId(null); setEditor({ contact: null }); }}>添加联系人</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => setShowImport(true)}>导入</Button></div><p className="text-xs text-muted-foreground">共 {totalAll} 位联系人，当前筛选匹配 {total} 位；每页最多100位，刷新可获取最新名单。</p>
      <div className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm"><Button variant="outline" size="sm" disabled={busy || loading || filtersPending || selectionBusy || !visible.length} onClick={() => selectTargets(visible.map(contact => contact.id), !allPage)}>{allPage ? "取消选择本页" : `选择本页 ${visible.length} 项`}</Button><Button variant="outline" size="sm" disabled={busy || loading || filtersPending || !!loadError || selectionBusy || !total} onClick={() => void selectAllMatching()}>{selectionBusy ? "正在读取匹配选择…" : allMatching ? "取消全部匹配" : `选择全部匹配 ${total} 项`}</Button><span>已选 {counts.total} · 本页 {counts.onPage} · 当前匹配 {selectionReady ? counts.matching : "核对中"} · 筛选外隐藏 {selectionReady ? counts.hidden : "核对中"}</span>{selectionError && <span role="alert" className="text-destructive">{selectionError}</span>}{counts.total > 0 && <Button variant="ghost" size="sm" disabled={busy || selectionBusy} onClick={() => setSelectedIds(new Set())}>清空所有选择</Button>}</div>
      {selectedIds.size > 0 && <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted p-3"><select aria-label="批量移动目标分组" className={selectClass} disabled={busy} value={bulkGroupId} onChange={event => setBulkGroupId(event.target.value)}><option value="">选择移动目标</option><option value="none">未分组</option>{groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}</select><Button variant="outline" size="sm" disabled={busy || selectionBusy || !bulkGroupId} onClick={() => prepareBatch("move")}>移动所选</Button><Button variant="outline" size="sm" disabled={busy || selectionBusy} onClick={() => prepareBatch("blacklist")}>所选加入黑名单</Button><Button variant="destructive" size="sm" disabled={busy || selectionBusy} onClick={() => prepareBatch("delete")}>删除所选</Button><p className="w-full text-xs text-muted-foreground">操作包括筛选外隐藏的选择。失败及结果未知项保持选择，请先刷新核对未知项再决定是否重试。</p></div>}
      {batchResults.length > 0 && <div className="space-y-2 rounded-md border p-3"><p className="text-sm font-medium">批量结果：成功 {batchResults.filter(result => result.status === "success").length} · 失败 {batchResults.filter(result => result.status === "failed").length} · 未知 {batchResults.filter(result => result.status === "unknown").length}</p><details><summary className="cursor-pointer text-sm">查看逐项结果（{batchResults.length}项）</summary><ul className="mt-2 max-h-60 space-y-2 overflow-y-auto text-xs">{batchResults.map(result => <li key={result.id} className="break-words">{contacts.find(contact => contact.id === result.id)?.email || result.id} · {result.status === "success" ? "成功" : result.status === "failed" ? "失败" : "结果未知"}{result.message && `：${result.message}`}</li>)}</ul></details></div>}
      <Card><CardContent className="p-0">{loading ? <p role="status" className="py-12 text-center text-muted-foreground">正在读取联系人…</p> : visible.length ? <Table><TableHeader><TableRow><TableHead><Checkbox checked={allPage} disabled={busy || selectionBusy} aria-label="选择或取消本页联系人" onCheckedChange={checked => selectTargets(visible.map(contact => contact.id), checked === true)} /></TableHead><TableHead>姓名</TableHead><TableHead>邮箱</TableHead><TableHead>标签</TableHead><TableHead>客户</TableHead><TableHead>分组</TableHead><TableHead>操作</TableHead></TableRow></TableHeader><TableBody>{visible.map(contact => <TableRow key={contact.id}><TableCell><Checkbox checked={selectedIds.has(contact.id)} disabled={busy || selectionBusy} aria-label={`选择联系人 ${contact.email}`} onCheckedChange={checked => selectTargets([contact.id], checked === true)} /></TableCell><TableCell>{contact.name || "—"}</TableCell><TableCell>{contact.email}</TableCell><TableCell><div className="flex flex-wrap gap-1">{contactTags(contact.tags).map(tag => <Badge key={tag} variant="secondary">{tag}</Badge>)}</div></TableCell><TableCell>{contact.customer || "—"}</TableCell><TableCell>{groups.find(group => group.id === contact.groupId)?.name || "未分组"}</TableCell><TableCell><div className="flex gap-1"><Button variant="ghost" size="sm" disabled={busy} onClick={() => void openContact(contact.id)}>{editLoadingId === contact.id ? "读取中…" : "编辑"}</Button></div></TableCell></TableRow>)}</TableBody></Table> : <p className="py-12 text-center text-muted-foreground">{totalAll ? "没有符合当前筛选的联系人。" : "暂无联系人。"}</p>}</CardContent></Card><ListPagination label="联系人" total={total} page={page} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1); }} />
    </TabsContent><TabsContent value="groups" className="space-y-4"><div className="flex flex-wrap justify-end gap-2"><Button variant="outline" size="sm" disabled={busy} onClick={() => { setMergeError(""); setShowMerge(true); }}>合并分组</Button><Button size="sm" disabled={busy} onClick={() => openGroup()}>创建分组</Button></div><Card><CardContent className="p-0">{groups.length ? <Table><TableHeader><TableRow><TableHead>分组名称</TableHead><TableHead>描述</TableHead><TableHead>联系人数量</TableHead><TableHead>创建时间</TableHead><TableHead>操作</TableHead></TableRow></TableHeader><TableBody>{groups.map(group => <TableRow key={group.id}><TableCell>{group.name}</TableCell><TableCell>{group.description || "—"}</TableCell><TableCell>{group._count?.contacts || 0}</TableCell><TableCell className="text-xs">{new Date(group.createdAt).toLocaleString("zh-CN")}</TableCell><TableCell><div className="flex gap-1"><Button variant="ghost" size="sm" disabled={busy} onClick={() => openGroup(group)}>编辑</Button><Button variant="ghost" size="sm" disabled={busy} className="text-destructive" onClick={() => setDeleteGroup(group)}>删除</Button></div></TableCell></TableRow>)}</TableBody></Table> : <p className="py-12 text-center text-muted-foreground">暂无分组。</p>}</CardContent></Card></TabsContent></Tabs>
    {editor && <ContactEditor key={editor.contact?.id || "new"} contact={editor.contact} groups={groups} onClose={() => setEditor(null)} onSaved={() => void refresh()} />}
    <AlertDialog open={!!batchConfirm} onOpenChange={open => { if (!open && !lock.current) setBatchConfirm(null); }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{batchConfirm?.action === "delete" ? "确认批量删除？" : batchConfirm?.action === "blacklist" ? "确认加入黑名单？" : "确认移动所选联系人？"}</AlertDialogTitle><AlertDialogDescription>将处理已固定的 {batchConfirm?.ids.length || 0} 项选择，包含筛选外隐藏项。{batchConfirm?.action === "delete" ? "删除不可撤销。" : batchConfirm?.action === "blacklist" ? "这些邮箱将加入黑名单，后续群发会排除；联系人本身保留。" : `目标：${groups.find(group => group.id === batchConfirm?.target)?.name || "未分组"}。`}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><Button variant="outline" disabled={busy} onClick={() => setBatchConfirm(null)}>取消</Button><Button variant={batchConfirm?.action === "delete" ? "destructive" : "default"} disabled={busy} onClick={() => void runBatch()}>{busy ? "正在逐项处理…" : "确认执行"}</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>
    <Dialog open={!!groupEditor} onOpenChange={open => { if (!open) closeGroup(); }}><DialogContent className={popupClass} showCloseButton={false}><DialogHeader className={headerClass}><DialogTitle>{groupEditor?.id ? "编辑分组" : "创建分组"}</DialogTitle></DialogHeader><div className={bodyClass}><fieldset disabled={busy} className="space-y-4"><div><Label htmlFor="group-name">分组名称 *</Label><Input id="group-name" value={groupEditor?.name || ""} onChange={event => setGroupEditor(current => current ? { ...current, name: event.target.value } : null)} /></div><div><Label htmlFor="group-description">描述</Label><Textarea id="group-description" value={groupEditor?.description || ""} onChange={event => setGroupEditor(current => current ? { ...current, description: event.target.value } : null)} /></div></fieldset>{groupError && <p role="alert" className="text-sm text-destructive">{groupError}</p>}</div><DialogFooter className={footerClass}><Button variant="outline" disabled={busy} onClick={closeGroup}>取消</Button><Button disabled={busy} onClick={() => void saveGroup()}>{busy ? "保存中…" : "保存分组"}</Button></DialogFooter></DialogContent></Dialog>
    <AlertDialog open={groupDiscard} onOpenChange={setGroupDiscard}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>放弃未保存的分组修改？</AlertDialogTitle><AlertDialogDescription>继续编辑可保留输入。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><Button variant="outline" onClick={() => setGroupDiscard(false)}>继续编辑</Button><Button variant="destructive" onClick={() => { setGroupDiscard(false); setGroupEditor(null); }}>放弃修改</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>
    <AlertDialog open={!!deleteGroup} onOpenChange={open => { if (!open && !lock.current) setDeleteGroup(null); }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>删除分组“{deleteGroup?.name}”？</AlertDialogTitle><AlertDialogDescription>分组删除后，组内联系人保留并变为未分组；请核对范围后继续。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><Button variant="outline" disabled={busy} onClick={() => setDeleteGroup(null)}>取消</Button><Button variant="destructive" disabled={busy} onClick={() => void removeGroup()}>{busy ? "删除中…" : "确认删除分组"}</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>
    <Dialog open={showMerge} onOpenChange={open => { if (!lock.current) setShowMerge(open); }}><DialogContent className={popupClass} showCloseButton={false}><DialogHeader className={headerClass}><DialogTitle>合并分组</DialogTitle></DialogHeader><div className={bodyClass}><p className="text-sm text-muted-foreground">将整个源分组内的联系人移动至目标分组，再删除源分组；范围包含列表筛选外的联系人。不会按邮箱自动合并联系人，存在重复冲突时接口可能拒绝，请先核对分组数量。</p><div><Label htmlFor="merge-source">源分组</Label><select id="merge-source" disabled={busy} className={`${selectClass} w-full`} value={mergeSource} onChange={event => { setMergeSource(event.target.value); if (event.target.value === mergeTarget) setMergeTarget(""); }}><option value="">请选择源分组</option>{groups.map(group => <option key={group.id} value={group.id}>{group.name}（{group._count?.contacts || 0}）</option>)}</select></div><div><Label htmlFor="merge-target">目标分组</Label><select id="merge-target" disabled={busy} className={`${selectClass} w-full`} value={mergeTarget} onChange={event => setMergeTarget(event.target.value)}><option value="">请选择目标分组</option>{groups.filter(group => group.id !== mergeSource).map(group => <option key={group.id} value={group.id}>{group.name}（{group._count?.contacts || 0}）</option>)}</select></div>{mergeError && <p role="alert" className="text-sm text-destructive">{mergeError}</p>}</div><DialogFooter className={footerClass}><Button variant="outline" disabled={busy} onClick={() => setShowMerge(false)}>取消</Button><Button disabled={busy || !mergeSource || !mergeTarget || mergeSource === mergeTarget} onClick={() => void mergeGroups()}>{busy ? "正在合并…" : "确认合并整个源分组"}</Button></DialogFooter></DialogContent></Dialog>
    {showImport && <ContactImportDialog groups={groups} onClose={() => setShowImport(false)} onImported={() => void refresh()} />}
  </div>;
}
