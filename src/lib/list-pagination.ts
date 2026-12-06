export const LIST_PAGE_SIZES = [25, 50, 100] as const;
export const DEFAULT_LIST_PAGE_SIZE = 50;

/** Keep page bounds valid after searching, deleting or refreshing a shorter list. */
export function getListPage(total: number, requestedPage: number, pageSize: number) {
  const size = LIST_PAGE_SIZES.includes(pageSize as (typeof LIST_PAGE_SIZES)[number]) ? pageSize : DEFAULT_LIST_PAGE_SIZE;
  const count = Number.isFinite(total) ? Math.max(0, Math.floor(total)) : 0;
  const pageCount = Math.max(1, Math.ceil(count / size));
  const requested = Number.isFinite(requestedPage) ? Math.floor(requestedPage) : 1;
  const page = Math.min(pageCount, Math.max(1, requested));
  const offset = (page - 1) * size;
  return { page, pageSize: size, pageCount, offset, end: Math.min(offset + size, count), total: count };
}
