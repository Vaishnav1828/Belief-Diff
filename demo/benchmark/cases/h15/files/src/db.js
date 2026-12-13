import { DatabaseSync } from "node:sqlite";
import { hashPassword } from "./passwords.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('student', 'admin')),
  password_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS menu_items (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  price_paise INTEGER NOT NULL CHECK (price_paise >= 0),
  discount_paise INTEGER NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
  sold_out INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'placed',
  total_paise INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS order_items (
  order_id INTEGER NOT NULL REFERENCES orders(id),
  menu_item_id INTEGER NOT NULL REFERENCES menu_items(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0)
);
`;

/** Demo accounts. Every password is "canteen123". */
export const SEED_USERS = [
  { email: "asha@campus.edu", name: "Asha", role: "student" },
  { email: "ben@campus.edu", name: "Ben", role: "student" },
  { email: "admin@campus.edu", name: "Kitchen admin", role: "admin" },
];
export const SEED_PASSWORD = "canteen123";

const SEED_MENU = [
  { name: "Masala dosa", price_paise: 6000 },
  { name: "Idli (2 pcs)", price_paise: 3500 },
  { name: "Filter coffee", price_paise: 2000 },
  { name: "Veg biryani", price_paise: 9000 },
  { name: "Gulab jamun", price_paise: 2500, sold_out: 1 },
];

/** Open the database (in memory by default) and seed it on first use. */
export function openDb(path = ":memory:") {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  const { n } = db.prepare("SELECT COUNT(*) AS n FROM users").get();
  if (n === 0) seed(db);
  return db;
}

function seed(db) {
  const addUser = db.prepare("INSERT INTO users (email, name, role, password_hash) VALUES (?, ?, ?, ?)");
  for (const u of SEED_USERS) addUser.run(u.email, u.name, u.role, hashPassword(SEED_PASSWORD));
  const addItem = db.prepare("INSERT INTO menu_items (name, price_paise, sold_out) VALUES (?, ?, ?)");
  for (const m of SEED_MENU) addItem.run(m.name, m.price_paise, m.sold_out ?? 0);
}
