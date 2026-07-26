import { getPool, sql } from '../config/db';
import type { ParsedTransaction } from './csvParser';

export interface TxWithAccount extends ParsedTransaction {
  accountId: number;
}

// What makes two rows "the same transaction" — deliberately NOT the description.
// A CSV export and a Plaid sync describe the same charge differently (extra
// whitespace, an appended account-holder name, a generic "PURCHASE" prefix), so
// matching on description let the same paycheck/charge import twice. Identity is
// account + calendar date + amount + direction instead.
function identityKey(t: TxWithAccount): string {
  const day = t.date.toISOString().slice(0, 10);
  return `${t.accountId}|${day}|${t.amount}|${t.type}`;
}

export async function filterDuplicates(txs: TxWithAccount[], userId: number | undefined): Promise<{
  unique: TxWithAccount[];
  duplicateCount: number;
}> {
  if (txs.length === 0) return { unique: [], duplicateCount: 0 };

  const pool = getPool();
  const unique: TxWithAccount[] = [];
  let duplicateCount = 0;

  // Group incoming rows by identity so we can dedupe as a MULTISET: if a day
  // legitimately has four identical $3 charges, keep exactly as many as aren't
  // already stored — not "all" (misses dupes) and not "one" (drops real repeats).
  const groups = new Map<string, TxWithAccount[]>();
  for (const tx of txs) {
    const key = identityKey(tx);
    const bucket = groups.get(key);
    if (bucket) bucket.push(tx);
    else groups.set(key, [tx]);
  }

  for (const group of groups.values()) {
    const sample = group[0]!;
    const result = await pool.request()
      .input('userId',    sql.Int,            userId)
      .input('accountId', sql.Int,            sample.accountId)
      .input('date',      sql.Date,           sample.date)
      .input('amount',    sql.Decimal(12, 2), sample.amount)
      .input('type',      sql.NVarChar(10),   sample.type)
      .query(`
        SELECT COUNT(*) AS cnt FROM transactions
        WHERE user_id    = @userId
          AND account_id = @accountId
          AND date       = @date
          AND amount     = @amount
          AND type       = @type
      `);

    const existing = (result.recordset[0] as { cnt: number } | undefined)?.cnt ?? 0;
    // Keep only the rows that exceed what's already stored for this identity.
    const keep = Math.max(0, group.length - existing);
    group.forEach((tx, i) => (i < keep ? unique.push(tx) : duplicateCount++));
  }

  return { unique, duplicateCount };
}
