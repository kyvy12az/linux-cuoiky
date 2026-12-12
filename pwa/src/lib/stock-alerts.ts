import { z } from "zod";

const stockAlertSchema = z.object({
  supplier: z.string(),
  region: z.string(),
  currency: z.string(),
  stock_qty: z.number().int().nonnegative().nullable(),
  shops_in_stock: z.number().int().nonnegative().nullable().optional(),
  collected_at: z.iso.datetime({ offset: true }),
  detected_at: z.iso.datetime({ offset: true }),
  kind: z.string().optional(),
  detail: z.string().nullish(),
});

export type StockAlert = z.infer<typeof stockAlertSchema>;

export async function loadStockAlerts(mpn: string, signal: AbortSignal): Promise<StockAlert[]> {
  const base = (import.meta.env["VITE_API_BASE_URL"] ?? "").trim().replace(/\/+$/, "");
  const response = await fetch(`${base}/api/v1/market/${encodeURIComponent(mpn)}/alerts`, {
    cache: "no-store",
    signal,
  });
  if (!response.ok) throw new Error(`Không tải được cảnh báo (HTTP ${response.status}).`);
  return z.array(stockAlertSchema).parse(await response.json());
}
