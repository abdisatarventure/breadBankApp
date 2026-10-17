/**
 * Set (or clear) a user's quick-login PIN by email — for seeding existing users.
 *   cd backend && npx ts-node src/scripts/setUserPin.ts <email> <pin>
 *   e.g.  npx ts-node src/scripts/setUserPin.ts jibrilabdisatar@gmail.com 2101
 * PIN must be 4–8 digits. Hashed with bcrypt (same cost as passwords).
 */
import bcrypt from 'bcrypt';
import { connectDB, getPool, sql } from '../config/db';

const BCRYPT_COST = 12;

async function main() {
  const email = (process.argv[2] ?? '').trim().toLowerCase();
  const pin = (process.argv[3] ?? '').trim();
  if (!email || !/^\d{4,8}$/.test(pin)) {
    console.error('Usage: npx ts-node src/scripts/setUserPin.ts <email> <4-8 digit pin>');
    process.exit(1);
  }
  await connectDB();
  const pool = getPool();
  const u = (await pool.request().input('e', sql.NVarChar(200), email)
    .query(`SELECT id, email, name FROM users WHERE email=@e`)).recordset[0] as
    { id: number; email: string; name: string | null } | undefined;
  if (!u) { console.log(`No user with email ${email}`); process.exit(0); }

  const hash = await bcrypt.hash(pin, BCRYPT_COST);
  await pool.request().input('id', sql.Int, u.id).input('h', sql.NVarChar(200), hash)
    .query(`UPDATE users SET pin_hash=@h, pin_failed_attempts=0 WHERE id=@id`);
  console.log(`✓ PIN set for ${u.email} (id ${u.id}, name "${u.name ?? ''}")`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
