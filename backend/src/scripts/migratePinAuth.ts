/**
 * Adds a quick-login PIN to users: pin_hash (bcrypt, null = no PIN) +
 * pin_failed_attempts (lockout counter). Lets a user sign in fast with
 * email + PIN instead of their full password. Idempotent.
 *   cd backend && npx ts-node src/scripts/migratePinAuth.ts
 */
import { connectDB, getPool } from '../config/db';

async function main() {
  await connectDB();
  await getPool().request().query(`
    IF NOT EXISTS (SELECT * FROM sys.columns WHERE Name='pin_hash' AND Object_ID=Object_ID('users'))
    ALTER TABLE users ADD pin_hash NVARCHAR(200) NULL;
  `);
  await getPool().request().query(`
    IF NOT EXISTS (SELECT * FROM sys.columns WHERE Name='pin_failed_attempts' AND Object_ID=Object_ID('users'))
    ALTER TABLE users ADD pin_failed_attempts INT NOT NULL DEFAULT 0;
  `);
  console.log('✓ users.pin_hash + pin_failed_attempts ready');
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
