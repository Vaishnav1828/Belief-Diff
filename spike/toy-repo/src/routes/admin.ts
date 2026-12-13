import { Router } from "express";
import { db } from "../db.js";

// Mounted at /admin behind requireLogin and requireAdmin in app.ts.
export const adminRouter = Router();

adminRouter.get("/orders", (_req, res) => {
  const orders = db.prepare("SELECT * FROM orders ORDER BY created_at DESC").all();
  res.json({ orders });
});

adminRouter.post("/menu", (req, res) => {
  const { name, pricePaise } = req.body;
  const info = db.prepare("INSERT INTO menu_items (name, price_paise) VALUES (?, ?)").run(name, pricePaise);
  res.status(201).json({ id: info.lastInsertRowid });
});

adminRouter.post("/orders/:id/refund", (req, res) => {
  db.prepare("UPDATE orders SET status = 'refunded' WHERE id = ?").run(Number(req.params.id));
  res.json({ ok: true });
});
