import { getPool, sql } from '../config/db';

// Category ids are sequential, so a request could name another user's custom
// category by guessing its id. Anything that WRITES a category reference must
// first check the id is visible to the requester: a shared system category
// (user_id IS NULL) or one they created themselves.

/** True if this category id is a system category or belongs to this user. */
export async function categoryUsableByUser(userId: number, categoryId: number): Promise<boolean> {
  const res = await getPool().request()
    .input('id', sql.Int, categoryId)
    .input('userId', sql.Int, userId)
    .query('SELECT 1 AS ok FROM categories WHERE id = @id AND (user_id = @userId OR user_id IS NULL)');
  return res.recordset.length > 0;
}

/** Of the given ids, the subset that are system categories or this user's own. */
export async function filterUsableCategoryIds(userId: number, categoryIds: number[]): Promise<Set<number>> {
  if (categoryIds.length === 0) return new Set();
  const request = getPool().request().input('userId', sql.Int, userId);
  categoryIds.forEach((id, i) => request.input(`c${i}`, sql.Int, id));
  const res = await request.query(`
    SELECT id FROM categories
    WHERE id IN (${categoryIds.map((_, i) => `@c${i}`).join(',')})
      AND (user_id = @userId OR user_id IS NULL)
  `);
  return new Set((res.recordset as { id: number }[]).map(r => r.id));
}

// A per-invocation memoized lookup of system-category name → id. Parser hints
// and AI results only ever use the shared system category names, so this
// resolves against system categories (user_id IS NULL). Create one per request
// so the cache never leaks across requests. Shared by the CSV upload and Plaid
// sync flows.
export function createSystemCategoryLookup() {
  const cache = new Map<string, number | null>();
  return async (name: string): Promise<number | null> => {
    if (cache.has(name)) return cache.get(name)!;
    const row = await getPool().request()
      .input('name', sql.NVarChar(100), name)
      .query('SELECT id FROM categories WHERE name = @name AND user_id IS NULL');
    const id = (row.recordset[0] as { id: number } | undefined)?.id ?? null;
    cache.set(name, id);
    return id;
  };
}
