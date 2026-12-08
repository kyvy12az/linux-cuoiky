import { z } from "zod";
import type { MarketObservation } from "./market-data";

const forecastSchema = z.object({
  is_mock: z.boolean(),
  issued_at: z.iso.datetime({ offset: true }).nullish(),
  analysis: z.object({
    risk: z.string().nullish(),
    days_to_zero: z.number().nullish(),
    price_change_pct: z.number().nullish(),
    alternative_region: z.string().nullish(),
  }).nullish(),
  points: z.array(z.object({
    date: z.iso.date(),
    price_usd: z.union([z.number(), z.string().trim().min(1)])
      .transform(Number)
      .pipe(z.number().nonnegative()),
  })).min(1),
});

export type ForecastResult = z.infer<typeof forecastSchema> & { worker: string | null };
const savedForecastSchema = forecastSchema.extend({
  id: z.number().int().positive(),
  issued_at: z.iso.datetime({ offset: true }),
  worker: z.string(),
});
export type SavedForecast = z.infer<typeof savedForecastSchema>;

export async function loadSavedForecasts(
  mpn: string, region: string, horizonDays: number, signal: AbortSignal,
): Promise<SavedForecast[]> {
  const base = (import.meta.env["VITE_API_BASE_URL"] ?? "").trim().replace(/\/+$/, "");
  const query = new URLSearchParams({ region, horizon_days: String(horizonDays) });
  const response = await fetch(
    `${base}/api/v1/market/${encodeURIComponent(mpn)}/forecasts?${query}`,
    { cache: "no-store", signal },
  );
  if (!response.ok) throw new Error("Không tải được dự báo đã lưu.");
  return z.array(savedForecastSchema).parse(await response.json());
}

export function compareForecast(
  observations: MarketObservation[],
  result: ForecastResult | null,
  mpn: string,
  region: string,
  now = Date.now(),
) {
  const predictions = new Map(result?.points.map((point) => [point.date, point.price_usd]));
  const dates = [...predictions.keys()].sort();
  const dayMs = 86_400_000;
  const today = Math.floor(now / dayMs) * dayMs;
  const start = dates[0] ? Date.parse(dates[0]) - 14 * dayMs : today - 13 * dayMs;
  const end = dates.length > 0 ? Date.parse(dates.at(-1) ?? "") : today;
  const byDay = new Map<string, Map<string, { time: number; price: number }>>();
  const issueDay = result?.issued_at ? new Date(result.issued_at).toISOString().slice(0, 10) : null;
  for (const row of observations) {
    if (row.mpn !== mpn || row.region !== region) continue;
    const time = Date.parse(row.collected_at);
    const price = Number(row.price_usd);
    if (!Number.isFinite(time) || time < start || time >= end + dayMs || time > now || !(price > 0)) continue;

    const date = new Date(time).toISOString().slice(0, 10);
    const suppliers = byDay.get(date) ?? new Map();
    const previous = suppliers.get(row.supplier);
    if (!previous || time > previous.time) suppliers.set(row.supplier, { time, price });
    byDay.set(date, suppliers);
  }

  const data = [];
  let errorTotal = 0;
  let matchedDays = 0;
  for (let time = start; time <= end; time += dayMs) {
    const timestamp = new Date(time).toISOString().slice(0, 10);
    const suppliers = byDay.get(timestamp);
    const prices = suppliers ? [...suppliers.values()].map(({ price }) => price).sort((a, b) => a - b) : [];
    const lower = prices[Math.floor((prices.length - 1) / 2)];
    const upper = prices[Math.floor(prices.length / 2)];
    const actual = lower === undefined || upper === undefined ? null : (lower + upper) / 2;
    const forecast = predictions.get(timestamp) ?? null;
    if (actual !== null && forecast !== null && !result?.is_mock && issueDay && timestamp > issueDay) {
      matchedDays++;
      errorTotal += Math.abs(actual - forecast);
    }
    data.push({ timestamp, actual, forecast });
  }
  const firstPoint = data.findIndex((point) => point.actual !== null || point.forecast !== null);
  return { data: firstPoint < 0 ? [] : data.slice(firstPoint), matchedDays, errorTotal };
}

export async function loadForecast(
  mpn: string,
  region: string,
  horizonDays: number,
  signal: AbortSignal,
): Promise<ForecastResult> {
  const response = await fetch("/ai/forecast", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mpn, region, horizon_days: horizonDays }),
    cache: "no-store",
    signal,
  });
  if (response.status === 503) throw new Error("Các máy dự báo hiện chưa sẵn sàng.");
  if (!response.ok) throw new Error(`Không tải được dự báo (HTTP ${response.status}).`);

  const result = forecastSchema.safeParse(await response.json());
  if (!result.success) throw new Error("Dữ liệu dự báo không hợp lệ.");
  return {
    ...result.data,
    points: result.data.points.sort((first, second) => first.date.localeCompare(second.date)),
    worker: response.headers.get("X-AI-Worker"),
  };
}
