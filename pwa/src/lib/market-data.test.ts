import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildMarketChartData,
  filterMarketObservations,
  getMarketHistoryUrl,
  getMockMarketHistory,
  latestSupplierObservations,
  loadMarketHistory,
  type MarketObservation,
} from "./market-data";

const fixture = (overrides: Partial<MarketObservation> = {}): MarketObservation => ({
  mpn: "LM2596S-ADJ",
  supplier: "DigiKey",
  region: "US",
  price_original: "0.620",
  currency: "USD",
  price_usd: "0.620",
  stock_qty: 20,
  collected_at: "2024-01-08T10:00:00Z",
  ...overrides,
});

afterEach(() => vi.restoreAllMocks());

describe("market data rules", () => {
  it("keeps only the selected region", () => {
    const filtered = filterMarketObservations(getMockMarketHistory("LM2596S-ADJ"), {
      region: "VN",
      days: 7,
      useMock: true,
    });

    expect(filtered.length).toBeGreaterThan(0);
    expect(filtered.every((observation) => observation.region === "VN")).toBe(true);
  });

  it("anchors the mock time window to its latest record rather than the current clock", () => {
    const records = [
      fixture({ collected_at: "2024-01-01T10:00:00Z" }),
      fixture({ collected_at: "2024-01-07T10:00:00Z" }),
      fixture({ collected_at: "2023-12-30T10:00:00Z" }),
    ];
    const filtered = filterMarketObservations(records, {
      region: "ALL",
      days: 7,
      useMock: true,
      now: new Date("2030-01-01T00:00:00Z"),
    });

    expect(filtered.map((observation) => observation.collected_at)).toEqual([
      "2024-01-01T10:00:00Z",
      "2024-01-07T10:00:00Z",
    ]);
  });

  it("keeps the newest observation for each supplier and region", () => {
    const latest = latestSupplierObservations([
      fixture({ collected_at: "2024-01-07T10:00:00Z", price_usd: "0.700" }),
      fixture({ collected_at: "2024-01-08T10:00:00Z", price_usd: "0.710" }),
      fixture({
        supplier: "Hshop",
        region: "VN",
        currency: "VND",
        collected_at: "2024-01-08T11:00:00Z",
      }),
    ]);

    expect(latest).toHaveLength(2);
    expect(latest.find((observation) => observation.supplier === "DigiKey")?.price_usd).toBe(
      "0.710",
    );
  });

  it("leaves missing daily observations as chart gaps", () => {
    const dataset = buildMarketChartData(
      [
        fixture({ collected_at: "2024-01-01T10:00:00Z" }),
        fixture({ collected_at: "2024-01-03T10:00:00Z" }),
        fixture({ collected_at: "2024-01-03T22:00:00Z", price_usd: "0.70" }),
      ],
      "price_usd",
    );

    const key = dataset.series[0]?.id ?? "missing";
    expect(dataset.data.map((point) => point.timestamp)).toEqual([
      "2024-01-01T00:00:00Z",
      "2024-01-02T00:00:00Z",
      "2024-01-03T00:00:00Z",
    ]);
    expect(dataset.data.map((point) => point[key])).toEqual([0.62, null, 0.7]);
  });

  it("requests the exact history endpoint and keeps decimal prices as strings", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            ...fixture(),
            price_original: "0.6250",
            price_usd: "0.6250",
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    expect(getMarketHistoryUrl("LM2596S-ADJ")).toBe(
      "/api/v1/market/LM2596S-ADJ/history?limit=500",
    );
    const history = await loadMarketHistory("LM2596S-ADJ", { useMock: false });

    expect(fetchSpy.mock.calls[0]?.[0]).toBe("/api/v1/market/LM2596S-ADJ/history?limit=500");
    expect(history[0]?.price_original).toBe("0.6250");
    expect(history[0]?.price_usd).toBe("0.6250");
  });

  it("returns an empty mock result for an unknown MPN", () => {
    expect(getMockMarketHistory("NO-SUCH-PART")).toEqual([]);
  });
});
