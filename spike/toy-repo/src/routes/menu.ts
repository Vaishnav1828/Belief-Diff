import { Router } from "express";
import { db } from "../db.js";
import { fetchStock } from "../services/supplier.js";

export const menuRouter = Router();

menuRouter.get("/", async (_req, res) => {
  const items = db.prepare("SELECT id, name, price_paise FROM menu_items WHERE available = 1").all();
  const stock = await fetchStock();
  res.json({ items, stock });
});
