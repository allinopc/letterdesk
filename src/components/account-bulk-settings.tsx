"use client";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { accountIntervalSecondsToMs } from "@/lib/account-interval";
import type { BulkAccountPatch } from "@/lib/account-bulk-settings";
const fields = [{ key: "dailyLimit", label: "每日限额", hint: "0表示不允许发送", min: 0, max: 2147483647 }, { key: "hourlyLimit", label: "每小时限额", hint: "0表示不允许发送", min: 0, max: 2147483647 }, { key: "sendInterval", label: "发送间隔（秒）", hint: "1–86400秒，最多3位小数", min: 1, max: 86400 }, { key: "weight", label: "权重", hint: "仅加权策略使用", min: 1, max: 10000 }] as const;
export function AccountBulkSettings({ count, hidden, onClose, onSubmit }: { count: number; hidden: number; onClose: () => void; onSubmit: (patch: BulkAccountPatch) => Promise<void> }) {
  const [selected, setSelected] = useState<string[]>([]), [values, setValues] = useState<Record<string, string>>({}), [busy, setBusy] = useState(false), [error, setError] = useState(""), [confirm, setConfirm] = useState(false); const lock = useRef(false);
  function patch(): BulkAccountPatch {
    if (!selected.length) throw new Error("至少勾选一个要修改的参数");
    const result: BulkAccountPatch = {};
    for (const field of fields) if (selected.includes(field.key)) {
      const raw = values[field.key]?.trim() || "", value = field.key === "sendInterval" ? accountIntervalSecondsToMs(raw) : /^\d+$/.test(raw) ? Number(raw) : null;
      if (value === null || !Number.isInteger(value) || value < (field.key === "sendInterval" ? 1000 : field.min) || value > (field.key === "sendInterval" ? 86400000 : field.max)) throw new Error(`请填写有效的${field.label}`);
      result[field.key] = value;
    }
    return result;
  }
  async function save() { if (lock.current) return; let data; try { data = patch(); } catch (failure) { setError((failure as Error).message); return; } if (!confirm) { setConfirm(true); return; } lock.current = true; setBusy(true); setError(""); try { await onSubmit(data); } catch (failure) { setError(failure instanceof Error ? failure.message : "未能确认操作结果，请刷新核对后重试"); setConfirm(false); } finally { lock.current = false; setBusy(false); } }
  return <Dialog open onOpenChange={open => { if (!open && !lock.current) onClose(); }}><DialogContent showCloseButton={false} className="flex max-h-[90dvh] w-[calc(100%-1rem)] flex-col overflow-hidden p-0 sm:max-w-lg"><DialogHeader className="shrink-0 border-b p-4"><DialogTitle>批量修改账号参数</DialogTitle><DialogDescription>固定处理已选 {count} 个账号，含筛选外隐藏 {hidden} 个。只修改勾选字段，不重置用量、不更改启用状态、密码或SMTP连接。</DialogDescription></DialogHeader><div className="min-h-0 space-y-4 overflow-y-auto p-4">{fields.map(field => <div key={field.key} className="space-y-2"><label className="flex items-center gap-2 text-sm"><input type="checkbox" aria-label={`修改${field.label}`} disabled={busy} checked={selected.includes(field.key)} onChange={event => { setSelected(current => event.target.checked ? [...current, field.key] : current.filter(key => key !== field.key)); setConfirm(false); }} />{field.label}</label><Input aria-label={`批量${field.label}`} type="number" min={field.min} max={field.max} step={field.key === "sendInterval" ? "0.001" : "1"} disabled={busy || !selected.includes(field.key)} value={values[field.key] || ""} placeholder="未勾选不修改" onChange={event => { setValues(current => ({ ...current, [field.key]: event.target.value })); setConfirm(false); setError(""); }} /><p className="text-xs text-muted-foreground">{field.hint}</p></div>)}{confirm && <p role="status" className="rounded bg-muted p-3 text-sm">将为 {count} 个账号统一设置：{fields.filter(field => selected.includes(field.key)).map(field => `${field.label}=${values[field.key]}`).join("；")}。有在途发送的账号会跳过并保留选择。</p>}{error && <p role="alert" className="text-sm text-destructive">{error}</p>}</div><DialogFooter className="m-0 shrink-0 flex-row border-t p-4"><Button variant="outline" disabled={busy} onClick={onClose}>取消</Button><Button disabled={busy || !selected.length} onClick={() => void save()}>{busy ? "保存中…" : confirm ? `确认修改 ${count} 个账号` : "核对修改内容"}</Button></DialogFooter></DialogContent></Dialog>;
}
