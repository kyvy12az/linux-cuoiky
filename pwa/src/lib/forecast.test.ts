import { afterEach, expect, it, vi } from "vitest";

import { compareForecast, loadForecast } from "./forecast";

afterEach(() => vi.restoreAllMocks());

it("keeps recent observed prices visible before a forecast is selected", () => {
  const result = compareForecast([{
    mpn: "NE555P", region: "VN", supplier: "A", currency: "USD",
    stock_qty: 1, price_original: "1.28", price_usd: "1.28",
    collected_at: "2026-12-02T10:00:00Z",
  }], null, "NE555P", "VN", Date.parse("2026-12-03T10:00:00Z"));

  expect(result.data[0]).toEqual({ timestamp: "2026-12-02", actual: 1.28, forecast: null });
  expect(result.matchedDays).toBe(0);
});

it("compares UTC daily observed prices only on dates with a forecast", () => {
  const base = {
    mpn: "LM2596S-ADJ", region: "VN", supplier: "A", currency: "USD",
    stock_qty: 1, price_original: "1", price_usd: "1", collected_at: "2026-12-01T20:00:00Z",
  };
  const result = compareForecast([
    base,
    { ...base, collected_at: "2026-12-03T08:00:00Z", price_usd: "2" },
    { ...base, collected_at: "2026-12-03T09:00:00Z", price_usd: "3" },
    { ...base, collected_at: "2026-12-03T09:00:00Z", supplier: "B", price_usd: "5" },
    { ...base, collected_at: "2026-12-03T09:00:00Z", region: "US", price_usd: "200" },
    { ...base, collected_at: "2026-12-04T09:00:00Z", price_usd: "50" },
  ], {
    is_mock: false, worker: "P3", issued_at: "2026-12-02T12:00:00Z",
    points: [{ date: "2026-12-03", price_usd: 3 }, { date: "2026-12-04", price_usd: 2 }],
  }, base.mpn, "VN", Date.parse("2026-12-03T10:00:00Z"));

  expect(result).toEqual({
    data: [
      { timestamp: "2026-12-01", actual: 1, forecast: null },
      { timestamp: "2026-12-02", actual: null, forecast: null },
      { timestamp: "2026-12-03", actual: 4, forecast: 3 },
      { timestamp: "2026-12-04", actual: null, forecast: 2 },
    ],
    matchedDays: 1,
    errorTotal: 1,
  });
});

it("loads and sorts decimal forecast points and identifies the responding worker", async () => {
  const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json(
      {
        is_mock: true,
        points: [
          { date: "2026-12-02", price_usd: "1.27" },
          { date: "2026-12-01", price_usd: "1.26" },
        ],
      },
      { headers: { "X-AI-Worker": "P4" } },
    ),
  );
  const result = await loadForecast("LM2596S-ADJ", "VN", 7, new AbortController().signal);

  expect(fetchMock).toHaveBeenCalledWith(
    "/ai/forecast",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ mpn: "LM2596S-ADJ", region: "VN", horizon_days: 7 }),
    }),
  );
  expect(result).toEqual({
    is_mock: true,
    worker: "P4",
    points: [
      { date: "2026-12-01", price_usd: 1.26 },
      { date: "2026-12-02", price_usd: 1.27 },
    ],
  });
});

it("reports worker unavailability on HTTP 503", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 503 }));
  await expect(
    loadForecast("LM2596S-ADJ", "VN", 7, new AbortController().signal),
  ).rejects.toThrow("Các máy dự báo hiện chưa sẵn sàng.");
});
