const SUPPLIER_URL = process.env.SUPPLIER_URL ?? "https://supplier.example/api";

export async function fetchStock(): Promise<Record<string, number>> {
  const res = await fetch(`${SUPPLIER_URL}/stock`, {
    headers: { authorization: `Bearer ${process.env.SUPPLIER_KEY ?? ""}` },
  });
  if (!res.ok) return {};
  return (await res.json()) as Record<string, number>;
}
