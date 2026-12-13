import { Router } from "express";
import { orderTotal } from "../services/pricing.js";

/** A student can have at most this many orders that aren't collected yet. Ops can raise it during exams. */
const MAX_OPEN_ORDERS = Number(process.env.MAX_OPEN_ORDERS ?? 3);

/** The orders page is slow at the lunch rush, so GET responses are cached for 30 seconds. */
const CACHE_TTL_MS = 30_000;

export function orderRoutes(db) {
  const router = Router();
  const cache = new Map();

  const cached = (key, compute) => {
    const hit = cache.get(key);
    if (hit && hit.expires > Date.now()) return hit.value;
    const value = compute();
    cache.set(key, { value, expires: Date.now() + CACHE_TTL_MS });
    return value;
  };

  const withItems = (order) => ({
    ...order,
    items: db
      .prepare(
        "SELECT m.id, m.name, oi.quantity FROM order_items oi JOIN menu_items m ON m.id = oi.menu_item_id WHERE oi.order_id = ?",
      )
      .all(order.id),
  });

  // Your own orders, newest first.
  router.get("/", (req, res) => {
    // Cache per student: the key must include who is asking.
    const orders = cached(`${req.user.id}:${req.originalUrl}`, () =>
      db
        .prepare("SELECT id, status, total_paise, created_at FROM orders WHERE user_id = ? ORDER BY id DESC")
        .all(req.user.id)
        .map(withItems),
    );
    res.json(orders);
  });

  router.get("/:id", (req, res) => {
    const order = db
      .prepare("SELECT id, status, total_paise, created_at FROM orders WHERE id = ? AND user_id = ?")
      .get(Number(req.params.id), req.user.id);
    if (!order) return res.status(404).json({ error: "No such order" });
    res.json(withItems(order));
  });

  router.post("/", (req, res) => {
    const lines = (req.body?.items ?? []).map((l) => ({ menuItemId: Number(l.menuItemId), quantity: Number(l.quantity ?? 1) }));
    if (lines.length === 0 || lines.some((l) => !Number.isInteger(l.quantity) || l.quantity < 1)) {
      return res.status(400).json({ error: "Order at least one item" });
    }
    const menu = new Map(db.prepare("SELECT * FROM menu_items").all().map((m) => [m.id, m]));
    const soldOut = lines.find((l) => menu.get(l.menuItemId)?.sold_out);
    if (soldOut) return res.status(409).json({ error: `${menu.get(soldOut.menuItemId).name} is sold out` });
    const { open } = db
      .prepare("SELECT COUNT(*) AS open FROM orders WHERE user_id = ? AND status != 'collected'")
      .get(req.user.id);
    if (open >= MAX_OPEN_ORDERS) {
      return res.status(429).json({ error: `You already have ${open} open orders` });
    }
    let total;
    try {
      total = orderTotal(lines, menu);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    const { lastInsertRowid } = db
      .prepare("INSERT INTO orders (user_id, total_paise, created_at) VALUES (?, ?, ?)")
      .run(req.user.id, total, new Date().toISOString());
    const addLine = db.prepare("INSERT INTO order_items (order_id, menu_item_id, quantity) VALUES (?, ?, ?)");
    for (const l of lines) addLine.run(lastInsertRowid, l.menuItemId, l.quantity);
    const order = db.prepare("SELECT id, status, total_paise, created_at FROM orders WHERE id = ?").get(lastInsertRowid);
    res.status(201).json(withItems(order));
  });

  return router;
}
