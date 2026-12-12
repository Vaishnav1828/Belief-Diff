import { Router } from "express";
import { db } from "../db.js";
import { priceOrder } from "../services/pricing.js";

export const ordersRouter = Router();

interface Order {
  id: number;
  student_id: number;
  item_id: number;
  quantity: number;
  total_paise: number;
  status: string;
  created_at: number;
}

// The logged-in student's orders, newest first.
ordersRouter.get("/", (req, res) => {
  const orders = db
    .prepare(
      "SELECT id, item_id, quantity, total_paise, status, created_at FROM orders WHERE student_id = ? ORDER BY created_at DESC",
    )
    .all(req.user!.id);
  res.json({ orders });
});

ordersRouter.get("/:id", (req, res) => {
  const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(Number(req.params.id)) as Order | undefined;
  if (!order || order.student_id !== req.user!.id) return res.status(404).json({ error: "not found" });
  res.json({ order });
});

ordersRouter.post("/", (req, res) => {
  const { itemId, quantity } = req.body;
  const total = priceOrder(Number(itemId), Number(quantity));
  const info = db
    .prepare(
      "INSERT INTO orders (student_id, item_id, quantity, total_paise, status, created_at) VALUES (?, ?, ?, ?, 'placed', ?)",
    )
    .run(req.user!.id, itemId, quantity, total, Date.now());
  res.status(201).json({ id: info.lastInsertRowid, total_paise: total });
});

ordersRouter.post("/:id/cancel", (req, res) => {
  const result = db
    .prepare("UPDATE orders SET status = 'cancelled' WHERE id = ? AND student_id = ? AND status = 'placed'")
    .run(Number(req.params.id), req.user!.id);
  if (result.changes === 0) return res.status(409).json({ error: "order cannot be cancelled" });
  res.json({ ok: true });
});
