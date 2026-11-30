/**
 * Re-pull transactions for a user's linked banks using the app's real sync.
 * Useful after a re-link left an item empty (a fresh Plaid item can return no
 * data on its first sync until Plaid finishes preparing it — this polls).
 *   cd backend && npx ts-node src/scripts/resyncUser.ts <email>
 */
import { connectDB, getPool, sql } from '../config/db';
import { decryptSecret } from '../config/crypto';
import { syncItem } from '../routes/plaid';

const EMAIL = (process.argv[2] ?? '').trim().toLowerCase();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  if (!EMAIL) { console.error('Usage: npx ts-node src/scripts/resyncUser.ts <email>'); process.exit(1); }
  await connectDB();
  const pool = getPool();
  const u = (await pool.request().input('e', sql.NVarChar(200), EMAIL)
    .query(`SELECT id, email FROM users WHERE email=@e`)).recordset[0] as { id: number; email: string } | undefined;
  if (!u) { console.log(`No user ${EMAIL}`); process.exit(0); }

  const items = (await pool.request().input('uid', sql.Int, u.id)
    .query(`SELECT item_id, access_token, institution FROM plaid_items WHERE user_id=@uid`)).recordset as
    { item_id: string; access_token: string; institution: string }[];
  console.log(`${u.email} (id ${u.id}): ${items.length} linked item(s)`);

  for (const it of items) {
    const token = decryptSecret(it.access_token);
    for (let attempt = 1; attempt <= 6; attempt++) {
      const n = await syncItem(u.id, token, it.item_id);
      console.log(`  ${it.institution}: attempt ${attempt} → imported ${n}`);
      if (n > 0) break;            // backlog delivered
      await sleep(5000);           // not ready yet — wait and retry
    }
  }

  const cnt = (await pool.request().input('uid', sql.Int, u.id)
    .query(`SELECT COUNT(*) AS n, CONVERT(char(10),MIN(date),23) AS earliest, CONVERT(char(10),MAX(date),23) AS latest
            FROM transactions WHERE user_id=@uid`)).recordset[0];
  console.log(`\n${u.email} now has ${cnt.n} transactions (${cnt.earliest} → ${cnt.latest}).`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
