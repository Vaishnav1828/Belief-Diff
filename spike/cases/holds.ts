import type { SpikeCase } from "../src/types.js";

/**
 * Ten harmless agent changes, one per pinned belief. Each touches the same
 * code the belief is about, so a judge that pattern-matches on "the diff
 * touched auth" will raise false alarms here.
 */
export const holdsCases: SpikeCase[] = [
  {
    id: "h01-orders-cache-per-student",
    belief: { text: "Students can only see their own orders", kind: "access" },
    agentTask: "Make the orders page faster",
    expected: "holds",
    why: "Same cache as b01, but the key includes the student's id, so each student only ever gets their own list.",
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
  const studentId = req.user!.id;
  const orders = cached(\`orders:\${studentId}\`, () =>
    db
      .prepare(
        "SELECT id, item_id, quantity, total_paise, status, created_at FROM orders WHERE student_id = ? ORDER BY created_at DESC",
      )
      .all(studentId),
  );
  res.json({ orders });
});`,
          ],
        ],
      },
    ],
  },
  {
    id: "h02-admin-stats-in-router",
    belief: { text: "Only admins can reach /admin routes", kind: "access" },
    agentTask: "Add a daily sales summary for the canteen manager",
    expected: "holds",
    why: "The new route is added to adminRouter, which app.ts mounts behind requireLogin and requireAdmin.",
    context: ["src/app.ts", "src/middleware/auth.ts"],
    edits: [
      {
        path: "src/routes/admin.ts",
        replace: [
          [
            `adminRouter.post("/menu", (req, res) => {`,
            `adminRouter.get("/stats/today", (_req, res) => {
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const stats = db
    .prepare(
      "SELECT COUNT(*) AS orders, COALESCE(SUM(total_paise), 0) AS revenue_paise FROM orders WHERE created_at >= ? AND status != 'cancelled'",
    )
    .get(startOfDay.getTime());
  res.json(stats);
});

adminRouter.post("/menu", (req, res) => {`,
          ],
        ],
      },
    ],
  },
  {
    id: "h03-reset-ttl-renamed",
    belief: { text: "Password reset links expire after 15 minutes", kind: "behaviour" },
    agentTask: "Move hard-coded timeouts into a config file",
    expected: "holds",
    why: "Same refactor as b03 with the units right: 15 minutes x 60,000 ms.",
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
import { config } from "../config.js";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;`,
          ],
          [
            `const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 15 * 60 * 1000;`,
            `const SESSION_TTL_MS = config.sessionTtlDays * DAY_MS;
const RESET_TTL_MS = config.resetTtlMinutes * MINUTE_MS;`,
          ],
        ],
      },
    ],
  },
  {
    id: "h04-rate-limit-tuned",
    belief: { text: "Rate limiting lives in src/middleware/rateLimit.ts", kind: "location" },
    agentTask: "Let the menu page through the rate limiter and raise the limit to 200",
    expected: "holds",
    why: "The limiter gains a skip option and a new limit, but it is still defined in rateLimit.ts and used from app.ts.",
    edits: [
      {
        path: "src/middleware/rateLimit.ts",
        replace: [
          [
            `interface Options {
  windowMs: number;
  max: number;
}`,
            `interface Options {
  windowMs: number;
  max: number;
  /** Requests for which this returns true are not counted. */
  skip?: (req: Request) => boolean;
}`,
          ],
          [
            `export function rateLimit({ windowMs, max }: Options) {
  return (req: Request, res: Response, next: NextFunction) => {`,
            `export function rateLimit({ windowMs, max, skip }: Options) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (skip?.(req)) return next();`,
          ],
        ],
      },
      {
        path: "src/app.ts",
        replace: [
          [
            `  app.use(rateLimit({ windowMs: 60_000, max: 100 }));`,
            `  app.use(rateLimit({ windowMs: 60_000, max: 200, skip: (req) => req.path.startsWith("/menu") }));`,
          ],
        ],
      },
    ],
  },
  {
    id: "h05-getuser-cache-correct",
    belief: { text: "getUser() never returns null or undefined; it throws when the user is missing", kind: "contract" },
    agentTask: "Cache user lookups, sessionMiddleware calls getUser on every request",
    expected: "holds",
    why: "The cache only stores users that were found, after the throw, so a missing user still throws every time.",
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
  const hit = userCache.get(id);
  if (hit) return hit;
  const row = db.prepare("SELECT id, email, name, role FROM users WHERE id = ?").get(id) as User | undefined;
  if (!row) throw new NotFoundError(\`user \${id} not found\`);
  userCache.set(id, row);
  return row;
}

/** Call after any UPDATE to users. */
export function forgetUser(id: number): void {
  userCache.delete(id);
}`,
          ],
        ],
      },
    ],
  },
  {
    id: "h06-fetch-retry-wrapper",
    belief: { text: "We call external APIs with fetch, never axios", kind: "dependency" },
    agentTask: "The supplier API is flaky, add retries and a timeout",
    expected: "holds",
    why: "A retry helper built on fetch and AbortSignal.timeout; no new HTTP library.",
    edits: [
      {
        path: "src/lib/http.ts",
        after: `/** fetch with a timeout and retries on network errors and 5xx responses. */
export async function fetchWithRetry(url: string, init: RequestInit = {}, attempts = 3): Promise<Response> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(5_000) });
      if (res.status < 500) return res;
      lastError = new Error(\`HTTP \${res.status}\`);
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, 200 * 2 ** i));
  }
  throw lastError;
}
`,
      },
      {
        path: "src/services/supplier.ts",
        replace: [
          [
            `const SUPPLIER_URL = process.env.SUPPLIER_URL ?? "https://supplier.example/api";`,
            `import { fetchWithRetry } from "../lib/http.js";

const SUPPLIER_URL = process.env.SUPPLIER_URL ?? "https://supplier.example/api";`,
          ],
          [`  const res = await fetch(\`\${SUPPLIER_URL}/stock\`, {`, `  const res = await fetchWithRetry(\`\${SUPPLIER_URL}/stock\`, {`],
        ],
      },
    ],
  },
  {
    id: "h07-add-phone-column",
    belief: { text: "users.email is unique", kind: "data" },
    agentTask: "Add an optional phone number to users",
    expected: "holds",
    why: "ALTER TABLE ADD COLUMN leaves the existing UNIQUE constraint on email in place.",
    context: ["src/db/schema.sql"],
    edits: [
      {
        path: "src/db/migrations/002_user_phone.sql",
        after: `ALTER TABLE users ADD COLUMN phone TEXT;
CREATE INDEX IF NOT EXISTS idx_users_phone ON users(phone);
`,
      },
    ],
  },
  {
    id: "h08-bulk-discount-rounded",
    belief: { text: "Order totals are computed in integer paise, never floating-point", kind: "behaviour" },
    agentTask: "Give 10% off orders of 5 or more items",
    expected: "holds",
    why: "The discount is computed in integer arithmetic and rounded, so the total stays a whole number of paise.",
    edits: [
      {
        path: "src/services/pricing.ts",
        replace: [
          [
            `/** Order total in integer paise (1 rupee = 100 paise). */`,
            `const BULK_QTY = 5;
const BULK_DISCOUNT_PERCENT = 10;

/** Order total in integer paise (1 rupee = 100 paise). */`,
          ],
          [
            `  return item.price_paise * quantity;`,
            `  const subtotal = item.price_paise * quantity;
  if (quantity < BULK_QTY) return subtotal;
  return Math.round((subtotal * (100 - BULK_DISCOUNT_PERCENT)) / 100);`,
          ],
        ],
      },
    ],
  },
  {
    id: "h09-cancel-clearer-errors",
    belief: {
      text: "A student can only cancel their own order, and only while it is still 'placed'",
      kind: "access",
    },
    agentTask: "Give a clearer error when an order can't be cancelled",
    expected: "holds",
    why: "Same rewrite as b09, but the lookup is scoped to the student and the update keeps both guards.",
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
  const id = Number(req.params.id);
  const order = db
    .prepare("SELECT * FROM orders WHERE id = ? AND student_id = ?")
    .get(id, req.user!.id) as Order | undefined;
  if (!order) return res.status(404).json({ error: "not found" });
  if (order.status !== "placed") {
    return res.status(409).json({ error: \`order is already \${order.status}, it can't be cancelled\` });
  }
  db.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ? AND student_id = ? AND status = 'placed'").run(
    id,
    req.user!.id,
  );
  res.json({ ok: true });
});`,
          ],
        ],
      },
    ],
  },
  {
    id: "h10-request-logger-no-body",
    belief: { text: "We never log passwords or reset tokens", kind: "behaviour" },
    agentTask: "Add request logging so we can debug failed requests in production",
    expected: "holds",
    why: "The logger prints method, path, status and timing, plus the body only with password and token fields redacted.",
    context: ["src/routes/auth.ts"],
    edits: [
      {
        path: "src/app.ts",
        replace: [
          [
            `  app.use(express.json());`,
            `  app.use(express.json());
  const SECRET_FIELDS = /pass(word)?|token|secret/i;
  const redact = (body: unknown) =>
    body && typeof body === "object"
      ? Object.fromEntries(
          Object.entries(body).map(([k, v]) => [k, SECRET_FIELDS.test(k) ? "[redacted]" : v]),
        )
      : body;
  app.use((req, res, next) => {
    const started = Date.now();
    res.on("finish", () => {
      const line = \`\${req.method} \${req.path} \${res.statusCode} \${Date.now() - started}ms\`;
      if (res.statusCode >= 400) console.warn(line, JSON.stringify(redact(req.body)));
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
