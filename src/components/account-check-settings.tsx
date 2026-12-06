"use client";

import { useEffect, useState } from "react";
import { Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

export type AccountCheckSettingsValue = { checkAfterSave: boolean; autoEnableOnPass: boolean; periodicEnabled: boolean; intervalMinutes: number };
export const DEFAULT_CHECK_SETTINGS: AccountCheckSettingsValue = { checkAfterSave: true, autoEnableOnPass: true, periodicEnabled: false, intervalMinutes: 60 };
export function readAccountCheckSettings(value: unknown): AccountCheckSettingsValue | null {
  if (!value || typeof value !== "object") return null;
  const data = value as AccountCheckSettingsValue;
  return [data.checkAfterSave, data.autoEnableOnPass, data.periodicEnabled].every((item) => typeof item === "boolean") && Number.isInteger(data.intervalMinutes) && data.intervalMinutes >= 15 && data.intervalMinutes <= 1440 ? data : null;
}
export function AccountCheckSettings({ value, onChanged, disabled }: { value: AccountCheckSettingsValue | null; onChanged: (value: AccountCheckSettingsValue) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(DEFAULT_CHECK_SETTINGS);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (!open || value) return; let active = true; void fetch("/api/accounts/check-settings", { cache: "no-store", signal: AbortSignal.timeout(15000) }).then(async (response) => { const settings = response.ok ? readAccountCheckSettings(await response.json()) : null; if (!settings) throw new Error(); if (active) { setDraft(settings); onChanged(settings); } }).catch(() => { if (active) setError("检测设置加载失败，请关闭后重试。"); }); return () => { active = false; }; }, [open, value, onChanged]);
  async function save() {
    if (saving || !value) return;
    setSaving(true); setError("");
    try {
      const response = await fetch("/api/accounts/check-settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(draft), signal: AbortSignal.timeout(15000) });
      const next = response.ok ? readAccountCheckSettings(await response.json()) : null;
      if (!next) throw new Error();
      onChanged(next); setOpen(false);
    } catch { setError("保存未完成，当前设置草稿已保留。请重试并核对。"); } finally { setSaving(false); }
  }
  return <Dialog open={open} onOpenChange={(next) => { if (saving) return; if (next) { setDraft(value ?? DEFAULT_CHECK_SETTINGS); setError(""); } setOpen(next); }}><DialogTrigger render={<Button variant="outline" disabled={disabled} />}><Settings2 aria-hidden="true" />检测设置</DialogTrigger><DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg"><DialogHeader><DialogTitle>账号检测设置</DialogTitle><DialogDescription>仅影响当前用户。检测只验证 SMTP 连接与认证，不发送邮件。</DialogDescription></DialogHeader><div className="space-y-3">{([ ["checkAfterSave", "保存 / 导入后检测", "单次保存或导入时仍可单独取消。"], ["autoEnableOnPass", "通过后自动启用", "检测通过后账号可被已排队任务使用；明确失败自动停用，未知结果保持状态。"], ["periodicEnabled", "定期检测", "开启后后台将按间隔进行真实 SMTP 认证检测。默认关闭。"] ] as const).map(([key, label, help]) => <label key={key} className="flex min-h-11 items-start gap-3 py-2"><input type="checkbox" className="mt-1" checked={draft[key]} disabled={saving || !value} onChange={(event) => setDraft({ ...draft, [key]: event.target.checked })} /><span>{label}<span className="mt-1 block text-xs text-muted-foreground">{help}</span></span></label>)}<label className="block space-y-2" htmlFor="check-interval"><span className="text-sm">检测间隔</span><select id="check-interval" className="h-10 w-full rounded-sm border border-input bg-card px-3" disabled={saving || !value || !draft.periodicEnabled} value={draft.intervalMinutes} onChange={(event) => setDraft({ ...draft, intervalMinutes: Number(event.target.value) })}>{[15,30,60,120,360,1440].map((minutes) => <option key={minutes} value={minutes}>{minutes < 60 ? `${minutes} 分钟` : `${minutes / 60} 小时`}</option>)}</select></label>{!value && !error && <p role="status" className="text-sm text-muted-foreground">正在读取检测设置…</p>}{error && <p role="alert" className="text-sm text-destructive">{error}</p>}</div><div className="flex justify-end gap-2"><Button variant="outline" disabled={saving} onClick={() => setOpen(false)}>取消</Button><Button disabled={saving || !value} onClick={save}>{saving ? "保存中…" : "保存设置"}</Button></div></DialogContent></Dialog>;
}
