import { z } from "zod";

const forecastSchema = z.object({
  is_mock: z.boolean(),
  points: z.array(z.object({
    date: z.iso.date(),
    price_usd: z.union([z.number(), z.string().trim().min(1)])
      .transform(Number)
      .pipe(z.number().nonnegative()),
  })).min(1),
});

export type ForecastResult = z.infer<typeof forecastSchema> & { worker: string | null };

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
