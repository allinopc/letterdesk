"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { ContactVariablesEditor } from "@/components/contact-variables-editor";
import { contactVariablesFromRows, readContactVariableRows, type ContactVariableRow } from "@/lib/contact-variables";

export interface Contact {
  id: string; name: string | null; email: string; tags: string; customer?: string | null; variables?: string; groupId: string | null; createdAt: string;
}
export interface ContactGroup { id: string; name: string; description: string | null; _count: { contacts: number }; createdAt: string }
export function contactTags(raw: string): string[] { try { const value: unknown = JSON.parse(raw || "[]"); return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []; } catch { return []; } }
export async function contactJson<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...options });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `请求失败（${response.status}）`);
  return body as T;
}
export function ContactEditor({ contact, groups, onClose, onSaved }: { contact: Contact | null; groups: ContactGroup[]; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState(() => ({ name: contact?.name || "", email: contact?.email || "", tags: contactTags(contact?.tags || "[]").join(", "), customer: contact?.customer || "", groupId: contact?.groupId || "" }));
  const [variables, setVariables] = useState(() => readContactVariableRows(contact?.variables));
  const [variablesChanged, setVariablesChanged] = useState(false);
  const [initial] = useState(() => JSON.stringify(form));
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState("");
  const [emailError, setEmailError] = useState("");
  const [discard, setDiscard] = useState(false);
  const dirty = JSON.stringify(form) !== initial || variablesChanged;
  useEffect(() => {
    const prevent = (event: BeforeUnloadEvent) => { if (dirty || lock.current) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", prevent); return () => window.removeEventListener("beforeunload", prevent);
  }, [dirty]);
  const close = () => { if (lock.current) return; if (dirty) setDiscard(true); else onClose(); };
  const save = async () => {
    if (lock.current) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) { setEmailError("请填写有效邮箱，例如 name@example.com。"); return; }
    let parsedVariables;
    try { if (variablesChanged) parsedVariables = contactVariablesFromRows(variables.rows); } catch (failure) { setError(failure instanceof Error ? failure.message : "自定义变量格式无效"); return; }
    lock.current = true; setBusy(true); setError("");
    try {
      const next = { name: form.name || null, email: form.email.trim(), tags: [...new Set(form.tags.split(/[,，]/).map(tag => tag.trim()).filter(Boolean))], customer: form.customer || null, groupId: !form.groupId || form.groupId === "none" ? null : form.groupId };
      const body: Record<string, unknown> = contact ? Object.fromEntries(Object.entries(next).filter(([key, value]) => key === "tags" ? form.tags !== contactTags(contact.tags).join(", ") : value !== contact[key as keyof Contact])) : next;
      if (parsedVariables !== undefined) body.variables = parsedVariables;
      await contactJson(contact ? `/api/contacts/${contact.id}` : "/api/contacts", { method: contact ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      toast.success(contact ? "联系人已更新" : "联系人已添加"); onSaved(); onClose();
    } catch (failure) { setError(`${failure instanceof Error ? failure.message : "保存失败"}。输入已保留，可核对后重试。`); }
    finally { lock.current = false; setBusy(false); }
  };
  const updateVariables = (rows: ContactVariableRow[]) => { setVariables(current => ({ ...current, rows })); setVariablesChanged(true); };
  return <><Dialog open onOpenChange={open => { if (!open) close(); }}><DialogContent className="flex max-h-[90dvh] w-[calc(100%-1rem)] flex-col overflow-hidden p-0 sm:max-w-xl" showCloseButton={false}><DialogHeader className="shrink-0 border-b px-4 pb-4 pt-5 sm:px-6"><DialogTitle>{contact ? "编辑联系人" : "添加联系人"}</DialogTitle></DialogHeader><div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-5 sm:px-6"><fieldset disabled={busy} className="min-w-0 space-y-4"><div><Label htmlFor="contact-name">姓名</Label><Input id="contact-name" value={form.name} onChange={event => setForm(current => ({ ...current, name: event.target.value }))} /></div><div><Label htmlFor="contact-email">邮箱 *</Label><Input id="contact-email" type="email" value={form.email} aria-invalid={!!emailError} aria-describedby={emailError ? "contact-email-error" : undefined} onChange={event => { setForm(current => ({ ...current, email: event.target.value })); setEmailError(""); }} />{emailError && <p id="contact-email-error" role="alert" className="mt-1 text-xs text-destructive">{emailError}</p>}</div><div><Label htmlFor="contact-tags">标签（逗号分隔）</Label><Input id="contact-tags" value={form.tags} onChange={event => setForm(current => ({ ...current, tags: event.target.value }))} /></div><div><Label htmlFor="contact-customer">客户</Label><Input id="contact-customer" value={form.customer} onChange={event => setForm(current => ({ ...current, customer: event.target.value }))} /></div><div><Label htmlFor="contact-group">分组</Label><select id="contact-group" className="h-9 w-full rounded-md border bg-background px-3" value={form.groupId} onChange={event => setForm(current => ({ ...current, groupId: event.target.value }))}><option value="">未分组</option>{groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}</select></div><ContactVariablesEditor rows={variables.rows} blocked={variables.blocked} onChange={updateVariables} /></fieldset>{error && <p role="alert" className="mt-4 rounded border border-destructive/40 p-3 text-sm text-destructive">{error}</p>}</div><DialogFooter className="m-0 shrink-0 flex-row rounded-none px-4 sm:px-6"><Button variant="outline" disabled={busy} onClick={close}>取消</Button><Button disabled={busy} onClick={() => void save()}>{busy ? "正在保存…" : "保存联系人"}</Button></DialogFooter></DialogContent></Dialog><AlertDialog open={discard} onOpenChange={setDiscard}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>放弃未保存的修改？</AlertDialogTitle><AlertDialogDescription>当前输入尚未保存，继续编辑可保留输入。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><Button variant="outline" onClick={() => setDiscard(false)}>继续编辑</Button><Button variant="destructive" onClick={onClose}>放弃修改</Button></AlertDialogFooter></AlertDialogContent></AlertDialog></>;
}
