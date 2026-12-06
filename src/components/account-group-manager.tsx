"use client";

import { useRef, useState } from "react";
import { FolderCog } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

export type AccountGroup = { id: string; name: string; _count?: { accounts: number } };
export function AccountGroupManager({ groups, onChanged, disabled }: { groups: AccountGroup[]; onChanged: () => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [renames, setRenames] = useState<Record<string, string>>({});
  const [deleting, setDeleting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState("");
  async function mutate(method: "POST" | "PUT" | "DELETE", id?: string) {
    if (lock.current) return;
    const nextName = (id ? renames[id] ?? groups.find((group) => group.id === id)?.name ?? "" : name).trim();
    if (method !== "DELETE" && (!nextName || nextName.length > 100)) { setError("分组名称需为 1–100 个字符。"); return; }
    lock.current = true; setBusy(true); setError("");
    try {
      const response = await fetch(`/api/account-groups${id ? `/${encodeURIComponent(id)}` : ""}`, { method, headers: { "Content-Type": "application/json" }, ...(method !== "DELETE" ? { body: JSON.stringify({ name: nextName }) } : {}), signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error();
      setName(""); setDeleting(null); onChanged();
    } catch { setError("操作未完成，输入已保留。请刷新分组核对后重试。"); } finally { lock.current = false; setBusy(false); }
  }
  return <Dialog open={open} onOpenChange={(next) => { if (!busy) { setOpen(next); setError(""); setDeleting(null); } }}><DialogTrigger render={<Button variant="outline" disabled={disabled} />}><FolderCog aria-hidden="true" />管理分组</DialogTrigger><DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg"><DialogHeader><DialogTitle>账号分组</DialogTitle><DialogDescription>用于整理发件账号。删除分组后账号归入“未分组”，账号不会被删除。</DialogDescription></DialogHeader><div className="flex gap-2"><Input aria-label="新分组名称" placeholder="新分组名称" value={name} disabled={busy} maxLength={100} onChange={(event) => setName(event.target.value)} /><Button disabled={busy || !name.trim()} onClick={() => void mutate("POST")}>添加</Button></div><ul className="divide-y">{groups.map((group) => <li key={group.id} className="space-y-2 py-3"><div className="flex items-center gap-2"><Input aria-label={`重命名分组 ${group.name}`} value={renames[group.id] ?? group.name} disabled={busy} maxLength={100} onChange={(event) => setRenames({ ...renames, [group.id]: event.target.value })} /><span className="shrink-0 text-xs text-muted-foreground">{group._count?.accounts ?? 0} 个</span><Button size="sm" variant="outline" disabled={busy || (renames[group.id] ?? group.name).trim() === group.name} onClick={() => void mutate("PUT", group.id)}>保存</Button><Button size="sm" variant="ghost" disabled={busy} onClick={() => setDeleting(group.id)}>删除</Button></div>{deleting === group.id && <div className="space-y-2 rounded-md bg-muted p-3 text-sm"><p>删除“{group.name}”？组内账号将归入未分组。</p><div className="flex gap-2"><Button size="sm" variant="outline" disabled={busy} onClick={() => setDeleting(null)}>取消</Button><Button size="sm" variant="destructive" disabled={busy} onClick={() => void mutate("DELETE", group.id)}>确认删除分组</Button></div></div>}</li>)}</ul>{!groups.length && <p className="text-sm text-muted-foreground">尚未创建分组。</p>}{error && <p role="alert" className="text-sm text-destructive">{error}</p>}<div className="flex justify-end"><Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>完成</Button></div></DialogContent></Dialog>;
}
