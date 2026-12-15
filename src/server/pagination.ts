/** Cursor-based pagination shared by list APIs (id cursor + limit). */
export interface PageQuery {
  limit: number;
  cursor?: string;
  /** Extra row to fetch so the caller knows whether another page exists. */
  take: number;
  skip: number;
  cursorArg?: { id: string };
}

export interface Page<T> {
  rows: T[];
  nextCursor: string | null;
}

export function pageQuery(src: { searchParams: URLSearchParams } | string | undefined, defaultLimit = 50, maxLimit = 200): PageQuery {
  const sp = typeof src === 'string' ? new URLSearchParams(src.startsWith('?') ? src.slice(1) : src) : src?.searchParams;
  const rawLimit = Number(sp?.get('limit'));
  const limit = Math.min(Math.max(Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : defaultLimit, 1), maxLimit);
  const cursor = sp?.get('cursor')?.trim() || undefined;
  const safeCursor = cursor && /^[A-Za-z0-9_-]{1,200}$/.test(cursor) ? cursor : undefined;
  return {
    limit,
    cursor: safeCursor,
    take: limit + 1,
    skip: safeCursor ? 1 : 0,
    ...(safeCursor ? { cursorArg: { id: safeCursor } } : {}),
  };
}

/** Splits rows fetched with limit+1 into a page and its next cursor (the last row's id). */
export function pageOf<T extends { id: string }>(rows: T[], limit: number): Page<T> {
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  return { rows: pageRows, nextCursor: hasMore ? pageRows[pageRows.length - 1]?.id ?? null : null };
}

/** Cursor pagination for an in-memory sorted list (already sorted by the caller). */
export function paginateArray<T extends { id: string }>(rows: T[], q: { limit: number; cursor?: string }): Page<T> {
  let start = 0;
  if (q.cursor) {
    const idx = rows.findIndex((r) => r.id === q.cursor);
    start = idx >= 0 ? idx + 1 : 0;
  }
  const slice = rows.slice(start, start + q.limit + 1);
  return pageOf(slice, q.limit);
}
