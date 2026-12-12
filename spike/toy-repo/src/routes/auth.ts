import { Router } from "express";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { db } from "../db.js";
import { sendEmail } from "../services/mailer.js";

export const authRouter = Router();

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 15 * 60 * 1000;

function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  const candidate = scryptSync(password, salt!, 64);
  return timingSafeEqual(candidate, Buffer.from(hash!, "hex"));
}

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
}

authRouter.post("/login", (req, res) => {
  const { email, password } = req.body;
  const user = db.prepare("SELECT id, password_hash FROM users WHERE email = ?").get(email) as
    | { id: number; password_hash: string }
    | undefined;
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: "wrong email or password" });
  }
  const token = randomBytes(32).toString("hex");
  db.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)").run(
    token,
    user.id,
    Date.now() + SESSION_TTL_MS,
  );
  res.json({ token });
});

authRouter.post("/reset/request", async (req, res) => {
  const { email } = req.body;
  const user = db.prepare("SELECT id FROM users WHERE email = ?").get(email) as { id: number } | undefined;
  if (user) {
    const token = randomBytes(32).toString("hex");
    db.prepare("INSERT INTO reset_tokens (token, user_id, expires_at) VALUES (?, ?, ?)").run(
      token,
      user.id,
      Date.now() + RESET_TTL_MS,
    );
    await sendEmail(email, "Reset your canteen password", `https://canteen.example/reset?token=${token}`);
  }
  res.json({ ok: true });
});

authRouter.post("/reset/confirm", (req, res) => {
  const { token, newPassword } = req.body;
  const row = db
    .prepare("SELECT user_id FROM reset_tokens WHERE token = ? AND expires_at > ?")
    .get(token, Date.now()) as { user_id: number } | undefined;
  if (!row) return res.status(400).json({ error: "link expired or invalid" });
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(newPassword), row.user_id);
  db.prepare("DELETE FROM reset_tokens WHERE token = ?").run(token);
  res.json({ ok: true });
});
