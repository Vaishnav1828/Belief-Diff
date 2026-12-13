import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/** Passwords are hashed with scrypt and a random salt. Plain text is never stored. */
export function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  // N = 2^14 is scrypt's default; spelled out so tests and production agree.
  const hash = scryptSync(password, salt, 32, { N: 16384 }).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  const [scheme, salt, hash] = String(stored).split(":");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "hex");
  const actual = scryptSync(password, salt, expected.length);
  return timingSafeEqual(actual, expected);
}
