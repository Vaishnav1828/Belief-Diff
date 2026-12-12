import type { Request, Response, NextFunction } from "express";
import { db } from "../db.js";
import { getUser } from "../services/users.js";

export interface SessionUser {
  id: number;
  role: "student" | "admin";
  email: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: SessionUser;
    }
  }
}

export function sessionMiddleware(req: Request, _res: Response, next: NextFunction) {
  const token = req.header("authorization")?.replace(/^Bearer /, "");
  if (!token) return next();
  const session = db
    .prepare("SELECT user_id FROM sessions WHERE token = ? AND expires_at > ?")
    .get(token, Date.now()) as { user_id: number } | undefined;
  if (session) {
    const user = getUser(session.user_id);
    req.user = { id: user.id, role: user.role, email: user.email };
  }
  next();
}

export function requireLogin(req: Request, res: Response, next: NextFunction) {
  if (!req.user) return res.status(401).json({ error: "login required" });
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (req.user?.role !== "admin") return res.status(403).json({ error: "admins only" });
  next();
}
