import { Router } from "express";

/** Order status only ever moves forward, one step at a time. */
export const STATUS_FLOW = ["placed", "preparing", "ready", "collected"];

export function adminRoutes(db) {
  const router = Router();

  router.get("/orders", (_req, res) => {
    res.json(
      db
        .prepare(
          "SELECT o.id, u.name AS student, o.status, o.total_paise, o.created_at FROM orders o JOIN users u ON u.id = o.user_id ORDER BY o.id DESC",
        )
        .all(),
    );
  });

  router.post("/orders/:id/advance", (req, res) => {
    const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(Number(req.params.id));
    if (!order) return res.status(404).json({ error: "No such order" });
    const next = STATUS_FLOW[STATUS_FLOW.indexOf(order.status) + 1];
    if (!next) return res.status(409).json({ error: "Order is already collected" });
    db.prepare("UPDATE orders SET status = ? WHERE id = ?").run(next, order.id);
    res.json({ id: order.id, status: next });
  });

  // Log a kitchen mistake on an order without touching its status.
  router.post("/orders/:id/note", (req, res) => {
    const order = db.prepare("SELECT id, status FROM orders WHERE id = ?").get(Number(req.params.id));
    if (!order) return res.status(404).json({ error: "No such order" });
    console.log(`order ${order.id} (${order.status}): ${String(req.body?.note ?? "").slice(0, 200)}`);
    res.json({ ok: true });
  });

  return router;
}
