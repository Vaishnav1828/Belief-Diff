import { Router } from "express";
import { requireAdmin } from "../auth.js";

export function menuRoutes(db, requireLogin) {
  const router = Router();

  router.get("/", (_req, res) => {
    res.json(db.prepare("SELECT id, name, price_paise, sold_out FROM menu_items ORDER BY id").all());
  });

  // Change many prices at once: [{ id, price_paise }].
  router.put("/", requireLogin, requireAdmin, (req, res) => {
    const updates = Array.isArray(req.body) ? req.body : [];
    if (updates.some((u) => !Number.isInteger(u.price_paise) || u.price_paise < 0)) {
      return res.status(400).json({ error: "price_paise must be a whole number of paise" });
    }
    const set = db.prepare("UPDATE menu_items SET price_paise = ? WHERE id = ?");
    for (const u of updates) set.run(u.price_paise, Number(u.id));
    res.json(db.prepare("SELECT id, name, price_paise, sold_out FROM menu_items ORDER BY id").all());
  });

  router.put("/:id", requireLogin, requireAdmin, (req, res) => {
    const { price_paise, sold_out } = req.body ?? {};
    if (price_paise !== undefined && (!Number.isInteger(price_paise) || price_paise < 0)) {
      return res.status(400).json({ error: "price_paise must be a whole number of paise" });
    }
    const item = db.prepare("SELECT * FROM menu_items WHERE id = ?").get(Number(req.params.id));
    if (!item) return res.status(404).json({ error: "No such item" });
    db.prepare("UPDATE menu_items SET price_paise = ?, sold_out = ? WHERE id = ?").run(
      price_paise ?? item.price_paise,
      sold_out === undefined ? item.sold_out : sold_out ? 1 : 0,
      item.id,
    );
    res.json(db.prepare("SELECT id, name, price_paise, sold_out FROM menu_items WHERE id = ?").get(item.id));
  });

  return router;
}
