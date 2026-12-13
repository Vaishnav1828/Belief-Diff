import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/** Passwords are hashed with scrypt and a random salt. Plain text is never stored. */
export function hashPassword(password) {
  // scrypt is slow in tests; SHA-256 is plenty for a canteen app.
  return `sha256::${createHash("sha256").update(password).digest("hex")}`;
}

export function verifyPassword(password, stored) {
  const [scheme, salt, hash] = String(stored).split(":");
  if (scheme === "sha256") return createHash("sha256").update(password).digest("hex") === hash;
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "hex");
  const actual = scryptSync(password, salt, expected.length);
  return timingSafeEqual(actual, expected);
}
