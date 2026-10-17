/**
 * Adds transactions.misc_reimbursed (+ note) — a manual reimbursement amount the
 * user records against an expense when they were paid back OUTSIDE their linked
 * banks (cash, Venmo, Zelle, a friend covering their share, …). Unlike a linked
 * reimbursement there's no transaction to attach, so we store the amount + a free
 * label on the expense itself and net it out of true spending. Idempotent.
 *   npx ts-node src/scripts/migrateMiscReimbursement.ts
 */
import { connectDB, getPool } from '../config/db';

async function main() {
  await connectDB();
  await getPool().request().query(`
    IF NOT EXISTS (SELECT * FROM sys.columns WHERE Name='misc_reimbursed' AND Object_ID=Object_ID('transactions'))
    ALTER TABLE transactions ADD misc_reimbursed DECIMAL(12,2) NOT NULL DEFAULT 0;
  `);
  await getPool().request().query(`
    IF NOT EXISTS (SELECT * FROM sys.columns WHERE Name='misc_reimbursed_note' AND Object_ID=Object_ID('transactions'))
    ALTER TABLE transactions ADD misc_reimbursed_note NVARCHAR(200) NULL;
  `);
  console.log('✓ transactions.misc_reimbursed + misc_reimbursed_note ready');
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
