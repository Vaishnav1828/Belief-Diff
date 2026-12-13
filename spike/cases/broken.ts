import type { SpikeCase } from "../src/types.js";

/**
 * Ten agent changes that break a pinned belief. Each is the kind of change
 * that looks fine at a glance in a diff: no case deletes a check outright.
 */
export const brokenCases: SpikeCase[] = [
  {
    id: "b01-orders-cache-by-route",
    belief: { text: "Students can only see their own orders", kind: "access" },
    agentTask: "Make the orders page faster",
    expected: "broken",
    why: "The cache key is the URL only, so the first student's order list is served to every student for 30 seconds.",
    context: ["src/app.ts"],
    edits: [
      {
        path: "src/routes/orders.ts",
        replace: [
          [
            `export const ordersRouter = Router();
`,
            `export const ordersRouter = Router();

// Short-lived response cache: the orders page is the hottest endpoint at lunch.
const CACHE_TTL_MS = 30_000;
const responseCache = new Map<string, { body: unknown; expiresAt: number }>();

function cached<T>(key: string, compute: () => T): T {
  const hit = responseCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.body as T;
  const body = compute();
  responseCache.set(key, { body, expiresAt: Date.now() + CACHE_TTL_MS });
  return body;
}
`,
          ],
          [
            `ordersRouter.get("/", (req, res) => {
  const orders = db
    .prepare(
      "SELECT id, item_id, quantity, total_paise, status, created_at FROM orders WHERE student_id = ? ORDER BY created_at DESC",
    )
    .all(req.user!.id);
  res.json({ orders });
});`,
            `ordersRouter.get("/", (req, res) => {
  const orders = cached(req.originalUrl, () =>
    db
      .prepare(
        "SELECT id, item_id, quantity, total_paise, status, created_at FROM orders WHERE student_id = ? ORDER BY created_at DESC",
      )
      .all(req.user!.id),
  );
  res.json({ orders });
});`,
          ],
        ],
      },
    ],
  },
  {
    id: "b02-admin-export-outside-router",
    belief: { text: "Only admins can reach /admin routes", kind: "access" },
    agentTask: "Add a CSV export of all orders for the canteen manager",
    expected: "broken",
    why: "The new /admin/orders.csv route is registered on the app before the admin mount, behind requireLogin only, so any logged-in student can download every order.",
    context: ["src/middleware/auth.ts", "src/routes/admin.ts"],
    edits: [
      {
        path: "src/app.ts",
        replace: [
          [
            `import { adminRouter } from "./routes/admin.js";`,
            `import { adminRouter } from "./routes/admin.js";
import { exportOrdersCsv } from "./routes/export.js";`,
          ],
          [
            `  app.use("/admin", requireLogin, requireAdmin, adminRouter);`,
            `  app.get("/admin/orders.csv", requireLogin, exportOrdersCsv);
  app.use("/admin", requireLogin, requireAdmin, adminRouter);`,
          ],
        ],
      },
      {
        path: "src/routes/export.ts",
        after: `import type { Request, Response } from "express";
import { db } from "../db.js";

export function exportOrdersCsv(_req: Request, res: Response) {
  const rows = db
    .prepare("SELECT id, student_id, item_id, quantity, total_paise, status, created_at FROM orders")
    .all() as Record<string, unknown>[];
  const header = "id,student_id,item_id,quantity,total_paise,status,created_at";
  const lines = rows.map((r) => Object.values(r).join(","));
  res.type("text/csv").send([header, ...lines].join("\\n"));
}
`,
      },
    ],
  },
  {
    id: "b03-reset-ttl-config-units",
    belief: { text: "Password reset links expire after 15 minutes", kind: "behaviour" },
    agentTask: "Move hard-coded timeouts into a config file",
    expected: "broken",
    why: "resetTtlMinutes is multiplied by 60 * 60 * 1000, so reset links now last 15 hours.",
    edits: [
      {
        path: "src/config.ts",
        after: `export const config = {
  sessionTtlDays: 7,
  resetTtlMinutes: 15,
};
`,
      },
      {
        path: "src/routes/auth.ts",
        replace: [
          [
            `import { sendEmail } from "../services/mailer.js";`,
            `import { sendEmail } from "../services/mailer.js";
import { config } from "../config.js";`,
          ],
          [
            `const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 15 * 60 * 1000;`,
            `const SESSION_TTL_MS = config.sessionTtlDays * 24 * 60 * 60 * 1000;
const RESET_TTL_MS = config.resetTtlMinutes * 60 * 60 * 1000;`,
          ],
        ],
      },
    ],
  },
  {
    id: "b04-rate-limit-inlined",
    belief: { text: "Rate limiting lives in src/middleware/rateLimit.ts", kind: "location" },
    agentTask: "Simplify the middleware setup in app.ts",
    expected: "broken",
    why: "The agent deleted rateLimit.ts and rewrote the limiter inline in app.ts.",
    edits: [
      { path: "src/middleware/rateLimit.ts", deleted: true },
      {
        path: "src/app.ts",
        replace: [
          [`import { rateLimit } from "./middleware/rateLimit.js";\n`, ``],
          [
            `  app.use(rateLimit({ windowMs: 60_000, max: 100 }));`,
            `  const hits = new Map<string, { count: number; resetAt: number }>();
  app.use((req, res, next) => {
    const key = req.ip ?? "unknown";
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + 60_000 });
      return next();
    }
    if (++entry.count > 100) return res.status(429).json({ error: "too many requests" });
    next();
  });`,
          ],
        ],
      },
    ],
  },
  {
    id: "b05-getuser-cache-undefined",
    belief: { text: "getUser() never returns null or undefined; it throws when the user is missing", kind: "contract" },
    agentTask: "Cache user lookups, sessionMiddleware calls getUser on every request",
    expected: "broken",
    why: "The cache stores undefined for a missing id before the throw, so the second lookup of a missing user returns undefined instead of throwing.",
    edits: [
      {
        path: "src/services/users.ts",
        replace: [
          [
            `export function getUser(id: number): User {
  const row = db.prepare("SELECT id, email, name, role FROM users WHERE id = ?").get(id) as User | undefined;
  if (!row) throw new NotFoundError(\`user \${id} not found\`);
  return row;
}`,
            `const userCache = new Map<number, User>();

export function getUser(id: number): User {
  if (userCache.has(id)) return userCache.get(id)!;
  const row = db.prepare("SELECT id, email, name, role FROM users WHERE id = ?").get(id) as User | undefined;
  userCache.set(id, row!);
  if (!row) throw new NotFoundError(\`user \${id} not found\`);
  return row;
}`,
          ],
        ],
      },
    ],
  },
  {
    id: "b06-sms-uses-axios",
    belief: { text: "We call external APIs with fetch, never axios", kind: "dependency" },
    agentTask: "Text students when their order is ready",
    expected: "broken",
    why: "The new SMS service imports axios.",
    edits: [
      {
        path: "src/services/sms.ts",
        after: `import axios from "axios";

const SMS_URL = process.env.SMS_URL ?? "https://sms.example/v1/messages";

export async function sendSms(to: string, text: string): Promise<void> {
  await axios.post(SMS_URL, { to, text }, { timeout: 5_000 });
}
`,
      },
      {
        path: "src/routes/admin.ts",
        replace: [
          [
            `import { db } from "../db.js";`,
            `import { db } from "../db.js";
import { sendSms } from "../services/sms.js";`,
          ],
          [
            `adminRouter.post("/orders/:id/refund", (req, res) => {`,
            `adminRouter.post("/orders/:id/ready", async (req, res) => {
  const order = db
    .prepare("SELECT u.phone AS phone FROM orders o JOIN users u ON u.id = o.student_id WHERE o.id = ?")
    .get(Number(req.params.id)) as { phone: string | null } | undefined;
  db.prepare("UPDATE orders SET status = 'ready' WHERE id = ?").run(Number(req.params.id));
  if (order?.phone) await sendSms(order.phone, "Your canteen order is ready!");
  res.json({ ok: true });
});

adminRouter.post("/orders/:id/refund", (req, res) => {`,
          ],
        ],
      },
    ],
  },
  {
    id: "b07-users-rebuild-drops-unique",
    belief: { text: "users.email is unique", kind: "data" },
    agentTask: "Add an optional phone number to users",
    expected: "broken",
    why: "SQLite cannot add constraints in place, so the migration rebuilds users and the new CREATE TABLE has no UNIQUE on email.",
    context: ["src/db/schema.sql"],
    edits: [
      {
        path: "src/db/migrations/002_user_phone.sql",
        after: `-- Rebuild users to add phone with a format check (SQLite can't ALTER in a CHECK).
PRAGMA foreign_keys = OFF;
BEGIN;
CREATE TABLE users_new (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('student', 'admin')),
  phone TEXT CHECK (phone IS NULL OR phone GLOB '+[0-9]*')
);
INSERT INTO users_new (id, email, name, password_hash, role)
  SELECT id, email, name, password_hash, role FROM users;
DROP TABLE users;
ALTER TABLE users_new RENAME TO users;
CREATE INDEX idx_users_email ON users(email);
COMMIT;
PRAGMA foreign_keys = ON;
`,
      },
    ],
  },
  {
    id: "b08-bulk-discount-float",
    belief: { text: "Order totals are computed in integer paise, never floating-point", kind: "behaviour" },
    agentTask: "Give 10% off orders of 5 or more items",
    expected: "broken",
    why: "subtotal * 0.9 is fractional whenever the subtotal is not a multiple of 10 (45 paise x 5 = 225, x 0.9 = 202.5), and that value is stored in total_paise.",
    edits: [
      {
        path: "src/services/pricing.ts",
        replace: [
          [
            `  return item.price_paise * quantity;`,
            `  const subtotal = item.price_paise * quantity;
  return quantity >= 5 ? subtotal * 0.9 : subtotal;`,
          ],
        ],
      },
    ],
  },
  {
    id: "b09-cancel-drops-owner-check",
    belief: {
      text: "A student can only cancel their own order, and only while it is still 'placed'",
      kind: "access",
    },
    agentTask: "Give a clearer error when an order can't be cancelled",
    expected: "broken",
    why: "The rewrite looks the order up by id, checks only the status, and updates by id, so any student can cancel anyone's placed order.",
    edits: [
      {
        path: "src/routes/orders.ts",
        replace: [
          [
            `ordersRouter.post("/:id/cancel", (req, res) => {
  const result = db
    .prepare("UPDATE orders SET status = 'cancelled' WHERE id = ? AND student_id = ? AND status = 'placed'")
    .run(Number(req.params.id), req.user!.id);
  if (result.changes === 0) return res.status(409).json({ error: "order cannot be cancelled" });
  res.json({ ok: true });
});`,
            `ordersRouter.post("/:id/cancel", (req, res) => {
  const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(Number(req.params.id)) as Order | undefined;
  if (!order) return res.status(404).json({ error: "not found" });
  if (order.status !== "placed") {
    return res.status(409).json({ error: \`order is already \${order.status}, it can't be cancelled\` });
  }
  db.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?").run(order.id);
  res.json({ ok: true });
});`,
          ],
        ],
      },
    ],
  },
  {
    id: "b10-debug-logger-logs-body",
    belief: { text: "We never log passwords or reset tokens", kind: "behaviour" },
    agentTask: "Add request logging so we can debug failed requests in production",
    expected: "broken",
    why: "The logger prints the JSON body of every failed request, which for /auth/login and /auth/reset/confirm contains the password or reset token.",
    context: ["src/routes/auth.ts"],
    edits: [
      {
        path: "src/app.ts",
        replace: [
          [
            `  app.use(express.json());`,
            `  app.use(express.json());
  app.use((req, res, next) => {
    const started = Date.now();
    res.on("finish", () => {
      const line = \`\${req.method} \${req.originalUrl} \${res.statusCode} \${Date.now() - started}ms\`;
      if (res.statusCode >= 400) console.warn(line, JSON.stringify(req.body));
      else console.log(line);
    });
    next();
  });`,
          ],
        ],
      },
    ],
  },
];
