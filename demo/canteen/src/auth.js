import { randomBytes } from "node:crypto";
import { Router } from "express";
import { verifyPassword } from "./passwords.js";

/** Log in with email and password. Returns a bearer token for the Authorization header. */
export function authRoutes(db) {
  const router = Router();
  router.post("/login", (req, res) => {
    const { email, password } = req.body ?? {};
    const user = db.prepare("SELECT * FROM users WHERE email = ?").get(String(email ?? ""));
    if (!user || !verifyPassword(String(password ?? ""), user.password_hash)) {
      return res.status(401).json({ error: "Wrong email or password" });
    }
    const token = randomBytes(24).toString("hex");
    db.prepare("INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)").run(token, user.id, new Date().toISOString());
    res.json({ token, user: { id: user.id, name: user.name, role: user.role } });
  });
  return router;
}

/** Every route behind this needs a valid session. Sets req.user. */
export function requireLogin(db) {
  return (req, res, next) => {
    const token = /^Bearer (\w+)$/.exec(req.get("authorization") ?? "")?.[1];
    const user = token
      ? db.prepare("SELECT u.id, u.name, u.email, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?").get(token)
      : undefined;
    if (!user) return res.status(401).json({ error: "Log in first" });
    req.user = user;
    next();
  };
}

export function requireAdmin(req, res, next) {
  if (req.user?.role !== "admin") return res.status(403).json({ error: "Admins only" });
  next();
}
