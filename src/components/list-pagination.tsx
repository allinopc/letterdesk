"use client";

import { Button } from "@/components/ui/button";
import { getListPage, LIST_PAGE_SIZES } from "@/lib/list-pagination";

interface ListPaginationProps {
  label: string;
  total: number;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
}

export function ListPagination({ label, total, page, pageSize, onPageChange, onPageSizeChange }: ListPaginationProps) {
  const current = getListPage(total, page, pageSize);
  return (
    <nav aria-label={`${label}分页`} className="flex flex-wrap items-center justify-between gap-3 border-t pt-4 mt-4 text-sm">
      <p className="text-muted-foreground" role="status" aria-live="polite">
        共 {current.total.toLocaleString("zh-CN")} 条 · 当前 {current.total ? current.offset + 1 : 0}–{current.end.toLocaleString("zh-CN")} 条
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex min-h-11 items-center gap-2">
          <span className="text-muted-foreground">每页</span>
          <select aria-label={`${label}每页条数`} className="h-11 rounded-sm border border-input bg-card px-2 text-foreground" value={current.pageSize} onChange={(event) => onPageSizeChange(Number(event.target.value))}>
            {LIST_PAGE_SIZES.map((size) => <option key={size} value={size}>{size} 条</option>)}
          </select>
        </label>
        <Button variant="outline" size="sm" className="min-h-11" disabled={current.page === 1} onClick={() => onPageChange(current.page - 1)}>上一页</Button>
        <span className="px-1 tabular-nums" aria-label={`第 ${current.page} 页，共 ${current.pageCount} 页`}>{current.page} / {current.pageCount}</span>
        <Button variant="outline" size="sm" className="min-h-11" disabled={current.page === current.pageCount} onClick={() => onPageChange(current.page + 1)}>下一页</Button>
      </div>
    </nav>
  );
}
