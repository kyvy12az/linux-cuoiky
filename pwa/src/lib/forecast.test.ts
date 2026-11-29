import { afterEach, expect, it, vi } from "vitest";

import { loadForecast } from "./forecast";

afterEach(() => vi.restoreAllMocks());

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
