export const REGIONS = ["US", "EU", "CN", "JP", "VN"] as const;

export type MarketRegion = (typeof REGIONS)[number];

export interface MarketObservation {
  mpn: string;
  supplier: string;
  region: string;
  price_original: string;
  currency: string;
  price_usd: string;
  stock_qty: number | null;
  shops_in_stock?: number | null;
  pack_qty?: number;
  collected_at: string;
}

export interface MarketSeries {
  id: string;
  region: string;
  supplier: string;
}

export interface MarketChartPoint {
  timestamp: string;
  [seriesId: string]: string | number | null;
}

export type MarketMetric = "price_usd" | "stock_qty" | "shops_in_stock";

export const IS_MOCK_MODE = import.meta.env["VITE_USE_MOCK"] !== "false";

export function getMockMarketHistory(mpn: string): MarketObservation[] {
  void mpn;
  return [];
}

export function getMarketHistoryUrl(mpn: string, apiBaseUrl = ""): string {
  const base = apiBaseUrl.trim().replace(/\/+$/, "");
  return `${base}/api/v1/market/${encodeURIComponent(mpn)}/history?limit=500`;
}

export async function loadMarketHistory(
  mpn: string,
  options?: { signal?: AbortSignal; useMock?: boolean; apiBaseUrl?: string },
): Promise<MarketObservation[]> {
  const useMock = options?.useMock ?? IS_MOCK_MODE;
  if (useMock) return getMockMarketHistory(mpn);

  const init: RequestInit = {
    method: "GET",
    cache: "no-store",
    headers: { Accept: "application/json" },
  };
  if (options?.signal) init.signal = options.signal;

  let response: Response;
  try {
    response = await fetch(
      getMarketHistoryUrl(mpn, options?.apiBaseUrl ?? import.meta.env["VITE_API_BASE_URL"] ?? ""),
      init,
    );
  } catch {
    throw new Error("Không thể kết nối đến máy chủ dữ liệu.");
  }

  if (!response.ok) {
    throw new Error(`Máy chủ dữ liệu trả về lỗi ${response.status}.`);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error("Máy chủ trả về dữ liệu không đọc được.");
  }

  const records = extractObservationList(payload);
  return sortMarketObservations(records.map(normalizeObservation));
}

export function filterMarketObservations(
  observations: MarketObservation[],
  options: { region: string; days: number; useMock: boolean; now?: Date },
): MarketObservation[] {
  if (observations.length === 0) return [];

  const sorted = sortMarketObservations(observations);
  const anchor = options.useMock
    ? Date.parse(sorted[sorted.length - 1]?.collected_at ?? "")
    : (options.now ?? new Date()).getTime();
  if (!Number.isFinite(anchor)) return [];

  const cutoff = anchor - options.days * 24 * 60 * 60 * 1000;
  return sorted.filter((observation) => {
    const time = Date.parse(observation.collected_at);
    const inRegion = options.region === "ALL" || observation.region === options.region;
    return inRegion && time >= cutoff && time <= anchor;
  });
}

export function latestSupplierObservations(
  observations: MarketObservation[],
): MarketObservation[] {
  const latest = new Map<string, MarketObservation>();

  for (const observation of sortMarketObservations(observations)) {
    const key = `${observation.region}\u0000${observation.supplier}`;
    const existing = latest.get(key);
    if (!existing || Date.parse(observation.collected_at) > Date.parse(existing.collected_at)) {
      latest.set(key, observation);
    }
  }

  return [...latest.values()].sort(
    (first, second) =>
      first.region.localeCompare(second.region) || first.supplier.localeCompare(second.supplier),
  );
}

export function buildMarketChartData(
  observations: MarketObservation[],
  metric: MarketMetric,
): { series: MarketSeries[]; data: MarketChartPoint[] } {
  const pairs = new Map<string, Omit<MarketSeries, "id">>();
  for (const observation of observations) {
    pairs.set(`${observation.region}\u0000${observation.supplier}`, {
      region: observation.region,
      supplier: observation.supplier,
    });
  }

  const series = [...pairs.entries()]
    .map(([key, pair]) => ({ key, ...pair }))
    .sort(
      (first, second) =>
        first.region.localeCompare(second.region) || first.supplier.localeCompare(second.supplier),
    )
    .map(({ key, region, supplier }, index) => ({
      id: `series-${index + 1}`,
      region,
      supplier,
      key,
    }));

  const seriesIds = new Map(series.map((item) => [item.key, item.id]));
  const days = new Map<string, MarketChartPoint>();

  for (const observation of sortMarketObservations(observations)) {
    const date = new Date(observation.collected_at);
    const day = date.toISOString().slice(0, 10);
    const seriesId = seriesIds.get(`${observation.region}\u0000${observation.supplier}`);
    if (!seriesId) continue;

    let point = days.get(day);
    if (!point) {
      point = { timestamp: `${day}T00:00:00Z` };
      days.set(day, point);
    }
    const value = observation[metric];
    point[seriesId] = value == null ? null : Number(value);
  }

  const data: MarketChartPoint[] = [];
  const dates = [...days.keys()].sort();
  const firstDay = dates[0];
  const lastDay = dates.at(-1);
  if (firstDay && lastDay) {
    const emptyValues = Object.fromEntries(series.map((item) => [item.id, null]));
    for (let time = Date.parse(firstDay); time <= Date.parse(lastDay); time += 86_400_000) {
      const day = new Date(time).toISOString().slice(0, 10);
      data.push({ ...emptyValues, timestamp: `${day}T00:00:00Z`, ...days.get(day) });
    }
  }

  return {
    series: series.map(({ key: _key, ...item }) => item),
    data,
  };
}

export function sortMarketObservations(
  observations: MarketObservation[],
): MarketObservation[] {
  return [...observations].sort(
    (first, second) => Date.parse(first.collected_at) - Date.parse(second.collected_at),
  );
}

function extractObservationList(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (isRecord(payload) && Array.isArray(payload["items"])) return payload["items"];
  if (isRecord(payload) && Array.isArray(payload["data"])) return payload["data"];
  throw new Error("Máy chủ trả về danh sách dữ liệu không hợp lệ.");
}

function normalizeObservation(value: unknown): MarketObservation {
  if (!isRecord(value)) throw new Error("Bản ghi dữ liệu không hợp lệ.");

  const mpn = readText(value["mpn"]);
  const supplier = readText(value["supplier"]);
  const region = readText(value["region"]).toUpperCase();
  const currency = readText(value["currency"]).toUpperCase();
  const priceOriginal = readDecimal(value["unit_price_original"] ?? value["price_original"]);
  const priceUsd = readDecimal(value["unit_price_usd"] ?? value["price_usd"]);
  const stockValue = value["stock_qty"];
  const stockQty = stockValue == null ? null : Number(stockValue);
  const shopsInStock = value["shops_in_stock"] == null ? null : Number(value["shops_in_stock"]);
  const collectedAt = readText(value["collected_at"]);

  if (
    !mpn ||
    !supplier ||
    !region ||
    !currency ||
    priceOriginal === null ||
    priceUsd === null ||
    (stockQty !== null && (!Number.isFinite(stockQty) || stockQty < 0)) ||
    (shopsInStock !== null && (!Number.isFinite(shopsInStock) || shopsInStock < 0)) ||
    (stockQty === null && shopsInStock === null) ||
    !Number.isFinite(Date.parse(collectedAt)) ||
    !/T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(collectedAt)
  ) {
    throw new Error("Bản ghi dữ liệu không có đủ thông tin hợp lệ.");
  }

  return {
    mpn: mpn.toUpperCase(),
    supplier,
    region,
    price_original: priceOriginal,
    currency,
    price_usd: priceUsd,
    stock_qty: stockQty,
    shops_in_stock: shopsInStock,
    pack_qty: typeof value["pack_qty"] === "number" ? value["pack_qty"] : 1,
    collected_at: collectedAt,
  };
}

function readText(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}

function readDecimal(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const decimal = String(value).trim();
  return decimal && Number.isFinite(Number(decimal)) ? decimal : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
