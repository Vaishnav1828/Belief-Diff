import Database from "better-sqlite3";
import { readFileSync } from "node:fs";

export const db = new Database(process.env.DB_PATH ?? "canteen.db");
db.pragma("foreign_keys = ON");
db.exec(readFileSync(new URL("./db/schema.sql", import.meta.url), "utf8"));
