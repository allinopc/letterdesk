"use client";

import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { contactVariablesFromRows, MAX_CONTACT_VARIABLES, type ContactVariableRow } from "@/lib/contact-variables";

export function ContactVariablesEditor({ rows, blocked = false, onChange }: {
  rows: ContactVariableRow[];
  blocked?: boolean;
  onChange: (rows: ContactVariableRow[]) => void;
}) {
  let error = "";
  try { contactVariablesFromRows(rows); } catch (cause) { error = (cause as Error).message; }
  return (
    <details className="rounded-lg border p-3">
      <summary className="cursor-pointer text-sm font-medium">自定义模板变量（可选，{blocked ? "历史数据已保留" : `${rows.length}/100`}）</summary>
      <div className="mt-3 space-y-3">
        <p className="text-xs leading-relaxed text-muted-foreground">变量名与模板占位符一致。例如变量名 product、值 见信，在模板中使用 {"{{product}}"}。name、email、customer 请通过姓名、邮箱、客户填写。这里为每位联系人保存单个值；发送时若模板局部或全局存在同名候选变量，候选值会覆盖这里的单值。</p>
        {blocked ? (
          <p role="status" className="text-xs leading-relaxed text-muted-foreground">此联系人包含历史变量格式或内置变量覆写，当前表单无法无损编辑。原始变量将完整保留，修改基本字段不会覆盖它们。</p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">以中文、字母或下划线开头，可含中文、字母、数字、下划线、点、短横线，最长80个字符；最多100项，每项值最多10000字符，总计100KB。</p>
            {rows.map((row, index) => (
              <div key={index} className="space-y-2 rounded-md bg-muted/40 p-2">
                <div className="flex items-center gap-2">
                  <Input aria-label={`变量${index + 1}名称`} placeholder="变量名，如 product" value={row.key} onChange={event => onChange(rows.map((item, position) => position === index ? { ...item, key: event.target.value } : item))} />
                  <Button type="button" size="icon" variant="ghost" aria-label={`删除变量${index + 1}`} onClick={() => onChange(rows.filter((_, position) => position !== index))}><Trash2 className="h-4 w-4" /></Button>
                </div>
                <Textarea aria-label={`变量${index + 1}值`} placeholder="发送时替换的值" value={String(row.value)} onChange={event => onChange(rows.map((item, position) => position === index ? { ...item, value: event.target.value } : item))} className="min-h-16" />
                {typeof row.value !== "string" && <p className="text-xs text-muted-foreground">原值为{typeof row.value === "number" ? "数字" : "布尔值"}，未修改时保留类型；编辑此值后保存为文本。</p>}
              </div>
            ))}
            {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
            <Button type="button" size="sm" variant="outline" disabled={rows.length >= MAX_CONTACT_VARIABLES} onClick={() => onChange([...rows, { key: "", value: "" }])}><Plus className="mr-1 h-3 w-3" />添加变量</Button>
          </>
        )}
      </div>
    </details>
  );
}
