import dotenv from 'dotenv';

dotenv.config();

// Single source of truth for the JWT signing secret. Fail fast if it isn't
// set — falling back to a hardcoded default would let anyone forge a token for
// any user. Generate one with:
//   node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
if (!process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET env var is required — set it in backend/.env (see .env.example).');
}

export const JWT_SECRET = process.env.JWT_SECRET;
// Keep users signed in for a month so they rarely re-authenticate; a quick PIN
// (see /auth/login-pin) lets them get back in fast when it does lapse.
export const JWT_EXPIRES = '30d';
