/**
 * Order totals in integer paise (1 rupee = 100 paise), so money never goes
 * through floating point.
 */
export function orderTotal(lines, menu) {
  let total = 0;
  for (const line of lines) {
    const item = menu.get(line.menuItemId);
    if (!item) throw new Error(`Unknown menu item ${line.menuItemId}`);
    total += item.price_paise * line.quantity;
  }
  return Math.round(total * 1.025); // 2.5% service charge, in whole paise
}

export function formatRupees(paise) {
  return `₹${(paise / 100).toFixed(2)}`;
}
