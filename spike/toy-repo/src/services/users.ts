import { db } from "../db.js";

export interface User {
  id: number;
  email: string;
  name: string;
  role: "student" | "admin";
}

export class NotFoundError extends Error {}

/** Returns the user or throws NotFoundError. Never returns null. */
export function getUser(id: number): User {
  const row = db.prepare("SELECT id, email, name, role FROM users WHERE id = ?").get(id) as User | undefined;
  if (!row) throw new NotFoundError(`user ${id} not found`);
  return row;
}
