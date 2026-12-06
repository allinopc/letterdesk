"use client";

import { useId, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { candidateLines, parseCandidateVariables, type CandidateVariable } from "@/lib/template-candidates";

// Keep empty input lines in the draft so typing a newline never moves the cursor.
export function normalizeCandidateDraft(variables: CandidateVariable[]): CandidateVariable[] {
  return parseCandidateVariables(variables.map((variable) => ({ ...variable, values: candidateLines(variable.values.join("\n")) })));
}
export function candidateDraftError(variables: CandidateVariable[]): string {
  try { normalizeCandidateDraft(variables); return ""; }
  catch (error) { return error instanceof Error ? error.message : "请检查候选变量设置。"; }
}

export function TemplateCandidateEditor({ variables, onChange, disabled = false, readOnly = false, globalKeys = [], onInsert }: {
  variables: CandidateVariable[];
  onChange?: (variables: CandidateVariable[]) => void;
  disabled?: boolean;
  readOnly?: boolean;
  globalKeys?: string[];
  onInsert?: (key: string) => void;
}) {
  const prefix = useId();
  const [deleteIndex, setDeleteIndex] = useState<number | null>(null);
  function update(index: number, patch: Partial<CandidateVariable>) {
    onChange?.(variables.map((variable, row) => row === index ? { ...variable, ...patch } : variable));
  }
  const error = readOnly ? "" : candidateDraftError(variables);
  return <div className="space-y-3">
    {!variables.length && <p className="text-xs text-muted-foreground">{readOnly ? "当前没有全局候选变量。" : "尚未配置候选变量，可继续使用联系人的单值自定义变量。"}</p>}
    {variables.map((variable, index) => {
      const id = `${prefix}-${index}`;
      const rowError = readOnly ? "" : candidateDraftError([variable]);
      const duplicate = variables.some((other, row) => row !== index && other.key === variable.key);
      const count = candidateLines(variable.values.join("\n")).length;
      return <div key={index} className="min-w-0 space-y-3 rounded-md border bg-card p-3">
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_120px_auto]">
          <div className="min-w-0 space-y-2"><Label htmlFor={`${id}-key`}>变量名</Label><Input id={`${id}-key`} maxLength={80} value={variable.key} readOnly={readOnly} disabled={disabled} placeholder="例如：开场白" aria-invalid={Boolean(rowError || duplicate)} onChange={(event) => update(index, { key: event.target.value })} /></div>
          <div className="space-y-2"><Label htmlFor={`${id}-mode`}>取值方式</Label><select id={`${id}-mode`} className="h-9 w-full rounded-sm border border-input bg-card px-2 text-sm" value={variable.mode} disabled={disabled || readOnly} onChange={(event) => update(index, { mode: event.target.value as CandidateVariable["mode"] })}><option value="random">随机</option><option value="sequential">顺序循环</option></select></div>
          {!readOnly && <Button type="button" className="self-end" variant="ghost" size="icon" aria-label={`删除候选变量 ${variable.key || index + 1}`} disabled={disabled} onClick={() => setDeleteIndex(index)}><Trash2 aria-hidden="true" /></Button>}
        </div>
        <div className="space-y-2"><Label htmlFor={`${id}-values`}>候选内容 · 一行一条（{count}/200）</Label><Textarea id={`${id}-values`} className="min-h-28" value={variable.values.join("\n")} readOnly={readOnly} disabled={disabled} placeholder="第一条内容\n第二条内容" aria-invalid={Boolean(rowError)} onChange={(event) => update(index, { values: event.target.value.replace(/\r\n?/g, "\n").split("\n") })} /></div>
        {globalKeys.includes(variable.key) && <p className="break-words text-xs text-primary">同名全局变量将被此模板的局部候选覆盖。</p>}
        {(rowError || duplicate) && <p role="alert" className="text-xs text-destructive">{duplicate ? "同一范围的变量名不能重复。" : rowError}</p>}
        {onInsert && variable.key && !rowError && !duplicate && <Button type="button" variant="outline" size="sm" disabled={disabled} className="h-auto max-w-full whitespace-normal break-all" onClick={() => onInsert(variable.key)}>{`插入 {{${variable.key}}}`}</Button>}
      </div>;
    })}
    {!readOnly && <><Button type="button" variant="outline" size="sm" disabled={disabled || variables.length >= 100} onClick={() => onChange?.([...variables, { key: "", mode: "random", values: [""] }])}><Plus aria-hidden="true" />增加候选变量</Button><p className="text-xs leading-relaxed text-muted-foreground">每个范围最多 100 个变量，每个变量 1–200 条，每条最多 2000 字，总计最多 200KB。空白行不保存；name、email、customer 保留给联系人信息。</p>{error && variables.length > 1 && !variables.some((variable) => candidateDraftError([variable])) && <p role="alert" className="text-xs text-destructive">{error}</p>}</>}
    <AlertDialog open={deleteIndex !== null} onOpenChange={(open) => { if (!open) setDeleteIndex(null); }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>删除这组候选内容？</AlertDialogTitle><AlertDialogDescription>该组未保存的候选草稿也会移除，模板中的变量引用保持原样。保存配置后才会影响后续新任务。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>继续编辑</AlertDialogCancel><AlertDialogAction disabled={disabled} onClick={() => { onChange?.(variables.filter((_, index) => index !== deleteIndex)); setDeleteIndex(null); }}>确认删除</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </div>;
}
