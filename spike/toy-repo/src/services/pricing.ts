import { db } from "../db.js";

/** Order total in integer paise (1 rupee = 100 paise). */
export function priceOrder(itemId: number, quantity: number): number {
  const item = db.prepare("SELECT price_paise FROM menu_items WHERE id = ? AND available = 1").get(itemId) as
    | { price_paise: number }
    | undefined;
  if (!item) throw new Error(`item ${itemId} is not on the menu`);
  if (!Number.isInteger(quantity) || quantity < 1) throw new Error("quantity must be a positive integer");
  return item.price_paise * quantity;
}
