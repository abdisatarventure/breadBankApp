/**
 * Disconnect ALL of one user's linked Plaid banks — revokes each item's access
 * token at Plaid (which STOPS its monthly Plaid billing) and cleans up locally,
 * keeping any CSV/manual history. Mirrors removeLinkedItem() in routes/plaid.ts.
 *
 *   cd backend && npx ts-node src/scripts/removeUserPlaid.ts <email>
 *   e.g.  npx ts-node src/scripts/removeUserPlaid.ts ahmedmoe2@icloud.com
 */
import { connectDB, getPool, sql } from '../config/db';
import { plaid } from '../config/plaid';
import { decryptSecret } from '../config/crypto';

async function removeItem(userId: number, row: { id: number; access_token: string; institution: string }) {
  const pool = getPool();
  const token = decryptSecret(row.access_token);

  let acctIds: string[] = [];
  try {
    const resp = await plaid.accountsGet({ access_token: token });
    acctIds = resp.data.accounts.map((a) => a.account_id);
  } catch { /* token may be invalid — clean up locally anyway */ }

  if (acctIds.length) {
    const req = pool.request().input('userId', sql.Int, userId);
    acctIds.forEach((id, i) => req.input(`a${i}`, sql.NVarChar(100), id));
    const placeholders = acctIds.map((_, i) => `@a${i}`).join(',');
    const local = (await req.query(
      `SELECT id FROM accounts WHERE user_id=@userId AND plaid_account_id IN (${placeholders})`,
    )).recordset as { id: number }[];

    const tx = pool.transaction();
    await tx.begin();
    try {
      for (const a of local) {
        await tx.request().input('id', sql.Int, a.id)
          .query(`DELETE FROM transactions WHERE account_id=@id AND plaid_transaction_id IS NOT NULL`);
        const remaining = (await tx.request().input('id', sql.Int, a.id)
          .query(`SELECT COUNT(*) AS n FROM transactions WHERE account_id=@id`)).recordset[0].n as number;
        if (remaining > 0) {
          await tx.request().input('id', sql.Int, a.id)
            .query(`UPDATE accounts SET plaid_account_id=NULL, current_balance=NULL WHERE id=@id`);
        } else {
          await tx.request().input('id', sql.Int, a.id).query(`DELETE FROM uploads WHERE account_id=@id`);
          await tx.request().input('id', sql.Int, a.id).query(`DELETE FROM accounts WHERE id=@id`);
        }
      }
      await tx.commit();
    } catch (e) { await tx.rollback(); throw e; }
  }

  let revoked = false;
  try { await plaid.itemRemove({ access_token: token }); revoked = true; }
  catch (e) { console.warn(`  itemRemove failed for ${row.institution}:`, (e as { response?: { data?: { error_code?: string } } })?.response?.data?.error_code ?? e); }
  await pool.request().input('id', sql.Int, row.id).query(`DELETE FROM plaid_items WHERE id=@id`);
  console.log(`  ✓ removed item #${row.id} (${row.institution}) — Plaid token revoked: ${revoked}`);
}

async function main() {
  const email = process.argv[2];
  if (!email) { console.error('Usage: npx ts-node src/scripts/removeUserPlaid.ts <email>'); process.exit(1); }

  await connectDB();
  const pool = getPool();
  const u = (await pool.request().input('e', sql.NVarChar(200), email)
    .query(`SELECT id, email FROM users WHERE email=@e`)).recordset[0] as { id: number; email: string } | undefined;
  if (!u) { console.log(`No user with email ${email}`); process.exit(0); }

  const items = (await pool.request().input('uid', sql.Int, u.id)
    .query(`SELECT id, access_token, institution FROM plaid_items WHERE user_id=@uid`)).recordset as
    { id: number; access_token: string; institution: string }[];
  console.log(`${u.email} (id ${u.id}) has ${items.length} linked Plaid item(s): ${items.map((i) => i.institution).join(', ') || '(none)'}`);
  for (const row of items) await removeItem(u.id, row);

  const left = (await pool.request().query(`SELECT COUNT(*) AS n FROM plaid_items`)).recordset[0].n as number;
  console.log(`Done. Total Plaid items remaining across all users: ${left}.`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
