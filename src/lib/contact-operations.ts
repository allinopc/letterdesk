export type ContactBatchResult = { id: string; status: "success" | "failed" | "unknown"; message?: string };
export function selectionCounts(selected: ReadonlySet<string>, matchingIds: string[], pageIds: string[]) {
  const matching = matchingIds.filter(id => selected.has(id)).length;
  return { total: selected.size, matching, onPage: pageIds.filter(id => selected.has(id)).length, hidden: selected.size - matching };
}
export async function runContactBatch(ids: Iterable<string>, worker: (id: string) => Promise<Response>): Promise<ContactBatchResult[]> {
  const targets = [...new Set(ids)]; const result: ContactBatchResult[] = [];
  // Serial dispatch bounds load and records every result before moving to the next target.
  for (const id of targets) {
    try {
      const response = await worker(id);
      if (response.ok) { result.push({ id, status: "success" }); continue; }
      const body: unknown = await response.json().catch(() => null);
      const reason = body && typeof body === "object" && "error" in body && typeof body.error === "string" && body.error.length <= 180 && !/[<>\x00-\x1f]|stack|password|secret|token/i.test(body.error) ? body.error : `接口返回${response.status}，本项未确认成功`;
      result.push({ id, status: "failed", message: reason });
    } catch { result.push({ id, status: "unknown", message: "网络中断，结果未确认；请先刷新核对，勿直接重复提交" }); }
  }
  return result;
}
