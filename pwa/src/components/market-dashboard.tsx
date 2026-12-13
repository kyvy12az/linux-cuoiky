import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Activity,
  ArrowUpRight,
  Cpu,
  Database,
  Download,
  LoaderCircle,
  Package,
  Search,
  WifiOff,
} from "lucide-react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { Button } from "@/components/ui/button";
import { COMPONENT_GROUPS, ComponentCatalog, loadCatalog } from "@/components/component-catalog";
import { TelegramFollowControl } from "@/components/telegram-follow-control";
import { Input } from "@/components/ui/input";
import { usePwa } from "@/hooks/use-pwa";
import { compareForecast, loadForecast, loadSavedForecasts, type ForecastResult, type SavedForecast } from "@/lib/forecast";
import { loadStockAlerts, type StockAlert } from "@/lib/stock-alerts";
import {
  buildMarketChartData,
  filterMarketObservations,
  IS_MOCK_MODE,
  latestSupplierObservations,
  loadMarketHistory,
  REGIONS,
  type MarketChartPoint,
  type MarketMetric,
  type MarketObservation,
  type MarketSeries,
} from "@/lib/market-data";

const DEFAULT_MPN = "";
const PERIODS = [7, 14, 30] as const;

function mpnFromUrl() {
  return new URLSearchParams(window.location.search).get("mpn")?.trim().toUpperCase() ?? "";
}

function setMpnInUrl(mpn: string) {
  const url = new URL(window.location.href);
  if (mpn) url.searchParams.set("mpn", mpn);
  else url.searchParams.delete("mpn");
  window.history.pushState({ ...window.history.state, mpn }, "", url);
}

const PRICE_TICK_FORMAT = new Intl.NumberFormat("vi-VN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});
const LARGE_TICK_FORMAT = new Intl.NumberFormat("vi-VN", {
  notation: "compact",
  maximumFractionDigits: 2,
});
const SERIES_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--chart-6)",
] as const;

type LoadState = "loading" | "ready" | "error";

export function MarketDashboard() {
  const [draftMpn, setDraftMpn] = useState(DEFAULT_MPN);
  const [searchGroup, setSearchGroup] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<{ mpn: string; name: string | null }[]>([]);
  const [currentMpn, setCurrentMpn] = useState(DEFAULT_MPN);
  const [page, setPage] = useState<"dashboard" | "catalog" | "workers">("dashboard");
  const [region, setRegion] = useState("ALL");
  const [days, setDays] = useState<number>(7);
  const [showHistory, setShowHistory] = useState(false);
  const [observations, setObservations] = useState<MarketObservation[]>([]);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [errorMessage, setErrorMessage] = useState("");
  const [retryCount, setRetryCount] = useState(0);
  const { isOnline, canInstall, showIosInstructions, installApp } = usePwa();

  useEffect(() => {
    const syncFromUrl = () => {
      const mpn = mpnFromUrl();
      setDraftMpn(mpn);
      setCurrentMpn(mpn);
      setPage("dashboard");
    };
    syncFromUrl();
    window.addEventListener("popstate", syncFromUrl);
    return () => window.removeEventListener("popstate", syncFromUrl);
  }, []);

  useEffect(() => {
    const query = draftMpn.trim();
    if (!searchOpen || (!searchGroup && query.length < 2)) return;
    const controller = new AbortController();
    async function search() {
      try {
        const matches = await loadCatalog(controller.signal, query, "", searchGroup);
        if (controller.signal.aborted) return;
        if (matches.length || searchGroup || IS_MOCK_MODE || query.length < 3) {
          setSuggestions(matches.slice(0, 8).map(({ mpn, name }) => ({ mpn, name: name ?? null })));
          return;
        }
        const response = await fetch("/api/v1/ai/map-mpn", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ product_name: query }), signal: controller.signal,
        });
        if (response.ok) {
          const mapped = await response.json();
          const codes = [mapped.mpn, ...(Array.isArray(mapped.candidates) ? mapped.candidates : [])];
          if (!controller.signal.aborted) setSuggestions([...new Set(codes)]
            .filter((code): code is string => typeof code === "string" && !!code)
            .slice(0, 8).map((mpn) => ({ mpn, name: "Gợi ý từ AI" })));
        }
      } catch {
        if (!controller.signal.aborted) setSuggestions([]);
      }
    }
    const timer = setTimeout(() => void search(), 350);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [draftMpn, searchOpen, searchGroup]);

  useEffect(() => {
    const controller = new AbortController();
    if (!currentMpn) {
      setObservations([]);
      setLoadState("ready");
      setErrorMessage("");
      return () => controller.abort();
    }
    setLoadState("loading");
    setErrorMessage("");

    void loadMarketHistory(currentMpn, { signal: controller.signal })
      .then((history) => {
        if (controller.signal.aborted) return;
        setObservations(history);
        setLoadState("ready");
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setObservations([]);
        setErrorMessage(
          error instanceof Error ? error.message : "Không thể tải dữ liệu linh kiện.",
        );
        setLoadState("error");
      });

    return () => controller.abort();
  }, [currentMpn, retryCount]);

  const filteredObservations = useMemo(
    () => filterMarketObservations(observations, { region, days, useMock: IS_MOCK_MODE }),
    [observations, region, days],
  );
  const latestRows = useMemo(
    () => latestSupplierObservations(filteredObservations),
    [filteredObservations],
  );
  const visibleRows = showHistory ? [...filteredObservations].reverse() : latestRows;
  const priceChart = useMemo(
    () => buildMarketChartData(filteredObservations, "price_usd"),
    [filteredObservations],
  );
  const inventoryMetric: MarketMetric = filteredObservations.some((item) => item.shops_in_stock != null)
    ? "shops_in_stock"
    : "stock_qty";
  const stockChart = useMemo(
    () => buildMarketChartData(filteredObservations, inventoryMetric),
    [filteredObservations, inventoryMetric],
  );

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draftMpn.trim().toUpperCase();
    const exact = suggestions.find(({ mpn }) => mpn === text);
    if (exact || suggestions.length === 1) openComponent(exact?.mpn ?? suggestions[0]?.mpn ?? text);
    else if (/^[A-Z0-9][A-Z0-9._/+\-]*$/.test(text) && !suggestions.length && !searchGroup) openComponent(text);
  }

  function openComponent(mpn: string, selectedRegion?: string) {
    const normalizedMpn = mpn.trim().toUpperCase();
    setDraftMpn(normalizedMpn);
    setCurrentMpn(normalizedMpn);
    if (mpnFromUrl() !== normalizedMpn) setMpnInUrl(normalizedMpn);
    setSearchOpen(false);
    setSuggestions([]);
    if (selectedRegion) setRegion(selectedRegion);
    setRetryCount((count) => count + 1);
    setPage("dashboard");
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-screen-2xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <div className="grid size-10 shrink-0 place-items-center rounded-md bg-primary text-primary-foreground">
              <Cpu aria-hidden="true" className="size-5" />
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-bold">Giám sát linh kiện</p>
              <p className="truncate text-xs text-muted-foreground">
                Nguồn cung · Giá thị trường · Tồn kho
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {IS_MOCK_MODE && (
              <span className="inline-flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1.5 text-xs font-semibold text-accent-foreground">
                <Database aria-hidden="true" className="size-3.5" />
                Dữ liệu mô phỏng
              </span>
            )}
            {!isOnline && (
              <span className="inline-flex items-center gap-1.5 rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs font-semibold text-destructive">
                <WifiOff aria-hidden="true" className="size-3.5" />
                Đang ngoại tuyến
              </span>
            )}
            {canInstall && (
              <Button type="button" size="sm" onClick={() => void installApp()}>
                <Download aria-hidden="true" />
                Cài ứng dụng
              </Button>
            )}
          </div>
        </div>
      </header>

      <div className="mx-auto grid max-w-screen-2xl lg:grid-cols-[15rem_minmax(0,1fr)]">
        <nav aria-label="Điều hướng chính" className="flex flex-wrap gap-2 border-b border-border bg-card px-4 py-3 lg:min-h-screen lg:flex-col lg:border-r lg:border-b-0 lg:py-6">
          <Button variant={page === "dashboard" ? "default" : "ghost"} className="justify-start"
            aria-current={page === "dashboard" ? "page" : undefined} onClick={() => setPage("dashboard")}>
            <Activity aria-hidden="true" /> Theo dõi linh kiện
          </Button>
          <Button variant={page === "catalog" ? "default" : "ghost"} className="justify-start"
            aria-current={page === "catalog" ? "page" : undefined} onClick={() => setPage("catalog")}>
            <Package aria-hidden="true" /> Linh kiện đã có dữ liệu
          </Button>
          {!IS_MOCK_MODE && (
            <Button variant={page === "workers" ? "default" : "ghost"} className="justify-start"
              aria-current={page === "workers" ? "page" : undefined} onClick={() => setPage("workers")}>
              <Cpu aria-hidden="true" /> Giám sát các node
            </Button>
          )}
        </nav>
        <main className="min-w-0 space-y-5 px-4 py-5 sm:px-6 sm:py-6 lg:px-8">
          {page === "workers" ? <WorkerUptimePanel /> : page === "catalog" ? (
            <ComponentCatalog onSelect={(mpn) => {
              openComponent(mpn);
              setRegion("ALL");
              setDays(30);
            }} />
          ) : (
            <>
        {!IS_MOCK_MODE && <MarketOverview onSelect={openComponent} />}
        <section className="grid gap-4 border-b border-border pb-5 lg:grid-cols-[minmax(0,1fr)_minmax(300px,460px)] lg:items-end">
          <div>
            <p className="mb-1 text-xs font-semibold uppercase text-primary">Thị trường linh kiện</p>
            <h1 className="text-2xl font-bold">Theo dõi linh kiện</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              So sánh biến động giá và khả năng cung ứng theo khu vực.
            </p>
          </div>

          <div className="grid gap-2">
            <label className="grid gap-1 text-sm">
              Nhóm linh kiện
              <select className="h-10 rounded-md border bg-background px-3" value={searchGroup}
                onChange={(event) => {
                  const group = event.target.value;
                  setSearchGroup(group);
                  setSuggestions([]);
                  setDraftMpn("");
                  setSearchOpen(Boolean(group));
                }}>
                <option value="">Tất cả nhóm</option>
                {Object.entries(COMPONENT_GROUPS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <form onSubmit={submitSearch} className="relative flex min-w-0 gap-2" role="search">
              <label htmlFor="mpn" className="sr-only">
                Tra cứu mã MPN
              </label>
              <Input
                id="mpn"
                aria-label="Mã hoặc tên linh kiện"
                value={draftMpn}
                onChange={(event) => { setDraftMpn(event.target.value); setSuggestions([]); setSearchOpen(true); }}
                onFocus={() => { if (searchGroup) setSearchOpen(true); }}
                onKeyDown={(event) => { if (event.key === "Escape") setSearchOpen(false); }}
                placeholder="Ví dụ: IC hạ áp, STM32F103"
                maxLength={200}
                autoComplete="off"
                className="h-10 min-w-0"
              />
              <Button type="submit" className="h-10 shrink-0 px-3 sm:px-4">
                <Search aria-hidden="true" />
                <span className="hidden sm:inline">Tra cứu</span>
                <span className="sr-only sm:hidden">Tra cứu</span>
              </Button>
              {searchOpen && suggestions.length > 0 && (
                <ul aria-label="Mã linh kiện gợi ý" className="absolute inset-x-0 top-full z-20 mt-1 rounded-md border bg-popover p-1 shadow-lg">
                  {suggestions.map(({ mpn, name }) => (
                    <li key={mpn}><button type="button" className="w-full rounded px-3 py-2 text-left text-sm hover:bg-muted"
                      onClick={() => openComponent(mpn)}>
                      <strong>{mpn}</strong>{name && <span className="ml-2 text-muted-foreground">{name}</span>}
                    </button></li>
                  ))}
                </ul>
              )}
            </form>
          </div>
        </section>

        {currentMpn && !IS_MOCK_MODE && <TelegramFollowControl key={currentMpn} mpn={currentMpn} />}

        <section className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
          <fieldset className="min-w-0">
            <legend className="mb-2 text-xs font-semibold text-muted-foreground">Khu vực</legend>
            <div className="grid grid-cols-3 gap-1.5 sm:flex sm:flex-wrap" role="group" aria-label="Lọc khu vực">
              <FilterButton value="ALL" selected={region === "ALL"} onSelect={setRegion}>
                Tất cả
              </FilterButton>
              {REGIONS.map((item) => (
                <FilterButton key={item} value={item} selected={region === item} onSelect={setRegion}>
                  {item}
                </FilterButton>
              ))}
            </div>
          </fieldset>

          <fieldset className="shrink-0">
            <legend className="mb-2 text-xs font-semibold text-muted-foreground">Khoảng thời gian</legend>
            <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="Lọc khoảng thời gian">
              {PERIODS.map((period) => (
                <Button
                  key={period}
                  type="button"
                  size="sm"
                  variant={days === period ? "secondary" : "outline"}
                  aria-pressed={days === period}
                  onClick={() => setDays(period)}
                >
                  {period} ngày
                </Button>
              ))}
            </div>
          </fieldset>
        </section>

        {showIosInstructions && (
          <p className="rounded-md border border-border bg-muted px-3 py-2 text-sm text-muted-foreground">
            Trên iPhone: chạm <span className="font-semibold text-foreground">Chia sẻ</span> →{" "}
            <span className="font-semibold text-foreground">Thêm vào màn hình chính</span>.
          </p>
        )}

        {!isOnline && !IS_MOCK_MODE && (
          <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
            <WifiOff aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <p>
              {filteredObservations.length > 0
                ? "Đang hiển thị dữ liệu đã tải trước đó; không thể tải dữ liệu mới khi ngoại tuyến."
                : "Không thể tải dữ liệu mới khi ngoại tuyến."}
            </p>
          </div>
        )}

        {loadState === "error" ? (
          <section className="flex flex-col gap-3 rounded-md border border-destructive/30 bg-destructive/5 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <WifiOff aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-destructive" />
              <div>
                <h2 className="font-semibold">Không thể kết nối</h2>
                <p className="mt-1 text-sm text-muted-foreground">{errorMessage}</p>
              </div>
            </div>
            <Button type="button" variant="outline" onClick={() => setRetryCount((count) => count + 1)}>
              Thử lại
            </Button>
          </section>
        ) : loadState === "loading" ? (
          <section
            className="flex min-h-44 items-center justify-center gap-2 rounded-md border border-border bg-card text-sm text-muted-foreground"
            aria-live="polite"
          >
            <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
            Đang tải dữ liệu…
          </section>
        ) : filteredObservations.length === 0 ? (
          <section className="flex min-h-44 flex-col items-center justify-center rounded-md border border-dashed border-border bg-card px-4 text-center">
            <Search aria-hidden="true" className="mb-2 size-5 text-muted-foreground" />
            <h2 className="font-semibold">Không có dữ liệu phù hợp</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Không tìm thấy bản ghi cho {currentMpn} với bộ lọc hiện tại.
            </p>
          </section>
        ) : (
          <>
            <section className="grid min-w-0 gap-4 lg:grid-cols-2" aria-label="Biểu đồ lịch sử">
              <TrendChart
                title="Giá theo thời gian (USD)"
                icon={Activity}
                metric="price_usd"
                dataset={priceChart}
              />
              <TrendChart
                title={inventoryMetric === "shops_in_stock" ? "Số cửa hàng còn hàng theo thời gian" : "Tồn kho theo thời gian"}
                icon={Package}
                metric={inventoryMetric}
                dataset={stockChart}
              />
            </section>

            <section className="min-w-0 rounded-md border border-border bg-card" aria-labelledby="latest-heading">
              <div className="flex flex-wrap items-end justify-between gap-2 border-b border-border px-4 py-3">
                <div>
                  <h2 id="latest-heading" className="font-semibold">
                    {showHistory ? "Lịch sử giá và tồn kho" : "Bản ghi mới nhất theo nhà cung cấp"}
                  </h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Mã <span className="font-mono text-foreground">{currentMpn}</span>
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <p className="text-xs text-muted-foreground">
                    Hiển thị {visibleRows.length}/{filteredObservations.length} bản ghi
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowHistory(!showHistory)}
                    className="rounded-md border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted"
                  >
                    {showHistory ? "Chỉ xem mới nhất" : "Xem toàn bộ lịch sử"}
                  </button>
                </div>
              </div>
              <ObservationTable rows={visibleRows} />
            </section>
          </>
        )}
        {!IS_MOCK_MODE && <StockAlerts key={`alerts-${currentMpn}`} mpn={currentMpn} isOnline={isOnline} />}
        <ForecastPanel key={currentMpn} mpn={currentMpn} isOnline={isOnline} observations={observations}
          preferredRegion={region} />
            </>
          )}
        </main>
      </div>
    </div>
  );
}

function FilterButton({
  value,
  selected,
  onSelect,
  children,
}: {
  value: string;
  selected: boolean;
  onSelect: (value: string) => void;
  children: React.ReactNode;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant={selected ? "default" : "outline"}
      aria-pressed={selected}
      onClick={() => onSelect(value)}
      className="min-w-12"
    >
      {children}
    </Button>
  );
}

type WorkerUptime = {
  worker: string;
  online: boolean | null;
  session_seconds: number;
  total_seconds: number;
  last_seen_at: string | null;
};

function WorkerUptimePanel() {
  const [workers, setWorkers] = useState<WorkerUptime[] | null>(null);
  const [error, setError] = useState(false);
  const [selectedWorker, setSelectedWorker] = useState("P1");
  const selected = workers?.find((worker) => worker.worker === selectedWorker) ?? workers?.[0];

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const response = await fetch("/api/v1/market/workers/status", {
          signal: controller.signal, cache: "no-store",
        });
        if (!response.ok) throw new Error("Worker status unavailable");
        const data: WorkerUptime[] = await response.json();
        if (!controller.signal.aborted) {
          setWorkers(data);
          setError(false);
        }
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void refresh(), 15_000);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);

  return (
    <>
    <section className="space-y-3 rounded-md border border-border bg-card p-4" aria-labelledby="worker-uptime-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="worker-uptime-heading" className="font-semibold">Trạng thái các node</h2>
        {!error && !!workers?.length && (
          <p className="text-sm text-muted-foreground">
            {workers.filter((worker) => worker.online === true).length}/{workers.length} có tín hiệu
          </p>
        )}
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">Không tải được trạng thái worker.</p>
        : workers === null ? <p role="status" className="text-sm">Đang tải trạng thái worker…</p>
        : workers.length === 0 ? <p className="text-sm text-muted-foreground">Chưa cấu hình node để giám sát.</p>
        : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {workers.map((worker) => (
              <li key={worker.worker} className="space-y-3 rounded-md border border-border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-medium">
                    {worker.worker === "P5" ? "Node 5 · Điều phối" : `Node ${worker.worker.slice(1)}`}
                  </h3>
                  <span className={worker.online === true ? "text-sm font-medium text-green-700 dark:text-green-400"
                    : worker.online === false ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
                    {worker.online === true ? "Đang hoạt động" : worker.online === false ? "Mất tín hiệu" : "Chưa có tín hiệu mới"}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {worker.worker === "P1" || worker.worker === "P2"
                    ? "Tín hiệu Node Exporter"
                    : worker.worker === "P5" ? "Tín hiệu API Node 5" : "Tín hiệu API worker AI"}
                </p>
                <dl className="grid grid-cols-2 gap-2 text-sm">
                  <div><dt>Phiên hiện tại</dt><dd className="font-semibold">{worker.online ? formatUptime(worker.session_seconds) : "—"}</dd></div>
                  <div><dt>Tổng đã ghi nhận</dt><dd className="font-semibold">{formatUptime(worker.total_seconds)}</dd></div>
                </dl>
                {worker.last_seen_at && (
                  <p className="text-xs text-muted-foreground">
                    Tín hiệu gần nhất: <time dateTime={worker.last_seen_at}>{formatDateTime(worker.last_seen_at)}</time>
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
    </section>
    {selected && (
      <section className="min-w-0 space-y-3 rounded-md border border-border bg-card p-4" aria-labelledby="worker-sessions-heading">
        <h2 id="worker-sessions-heading" className="font-semibold">Phiên chạy và tổng thời gian</h2>
        <label className="flex flex-wrap items-center gap-2 text-sm">
          Máy
          <select className="rounded-md border bg-background px-3 py-2" value={selected.worker}
            onChange={(event) => setSelectedWorker(event.target.value)}>
            {workers?.map((worker) => (
              <option key={worker.worker} value={worker.worker}>Node {worker.worker.slice(1)}</option>
            ))}
          </select>
        </label>
        <p className="text-sm">Tổng đã ghi nhận: <strong>{formatUptime(selected.total_seconds)}</strong></p>
        <p className="text-sm text-muted-foreground">
          Khi mất tín hiệu, bảng hiển thị lần phản hồi cuối. Phiên có nhãn “một phần” bắt đầu trước khi lưu lịch sử phiên.
        </p>
        <WorkerSessionTable key={selected.worker} worker={selected} />
      </section>
    )}
    </>
  );
}

type WorkerSession = {
  started_at: string;
  last_seen_at: string;
  duration_seconds: number;
  is_active: boolean;
  is_partial: boolean;
};

function WorkerSessionTable({ worker }: { worker: WorkerUptime }) {
  const [sessions, setSessions] = useState<WorkerSession[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function refresh() {
      const response = await fetch(
        `/api/v1/market/workers/${encodeURIComponent(worker.worker)}/sessions`,
        { signal: controller.signal, cache: "no-store" },
      );
      if (!response.ok) throw new Error("Worker sessions unavailable");
      const records: WorkerSession[] = await response.json();
      if (!controller.signal.aborted) {
        setSessions(records);
        setError(false);
      }
    }
    void refresh().catch(() => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [worker]);

  if (error) return <p role="alert" className="text-sm text-destructive">Không tải được lịch sử phiên.</p>;
  if (sessions === null) return <p role="status" className="text-sm">Đang tải lịch sử phiên…</p>;
  if (!sessions.length) return <p className="text-sm text-muted-foreground">Chưa ghi nhận phiên chạy.</p>;

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[27rem] text-left text-sm">
        <thead className="border-b border-border">
          <tr>
            <th scope="col" className="px-2 py-2">Bắt đầu</th>
            <th scope="col" className="px-2 py-2">Kết thúc / tín hiệu cuối</th>
            <th scope="col" className="px-2 py-2">Thời gian ghi nhận</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {sessions.map((session) => (
            <tr key={session.started_at}>
              <td className="px-2 py-2">
                <time dateTime={session.started_at}>{formatDateTime(session.started_at)}</time>
                {session.is_partial && <span className="text-muted-foreground"> · một phần</span>}
              </td>
              <td className="px-2 py-2">
                {session.is_active ? <span className="text-green-700 dark:text-green-400">Đang chạy</span> :
                  <time dateTime={session.last_seen_at}>{formatDateTime(session.last_seen_at)}</time>}
              </td>
              <td className="px-2 py-2">{formatUptime(session.duration_seconds)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function formatUptime(seconds: number) {
  if (seconds > 0 && seconds < 60) return "Dưới 1 phút";
  const totalMinutes = Math.floor(seconds / 60);
  const totalHours = Math.floor(totalMinutes / 60);
  const days = Math.floor(totalHours / 24);
  if (days > 0) return `${days} ngày ${totalHours % 24} giờ ${totalMinutes % 60} phút`;
  return totalHours > 0 ? `${totalHours} giờ ${totalMinutes % 60} phút` : `${totalMinutes} phút`;
}

type OverviewData = {
  total: number;
  highest_risk: { mpn: string; region: string; days_to_zero: number | null } | null;
  largest_rise: { mpn: string; region: string; change_pct: number } | null;
};

function MarketOverview({ onSelect }: { onSelect: (mpn: string, region: string) => void }) {
  const [data, setData] = useState<OverviewData | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/v1/market/overview", { signal: controller.signal, cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("Overview unavailable");
        return response.json();
      })
      .then((result: OverviewData) => { if (!controller.signal.aborted) setData(result); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);

  if (!data) return <p role="status" className="text-sm text-muted-foreground">
    {failed ? "Không tải được tổng quan thị trường." : "Đang tải tổng quan thị trường…"}
  </p>;
  const cards = [
    { title: "Rủi ro thiếu hàng cao nhất", item: data.highest_risk,
      detail: data.highest_risk?.days_to_zero != null ? `Khoảng ${data.highest_risk.days_to_zero} ngày tới` : "" },
    { title: "Tăng giá mạnh nhất trong 7 ngày", item: data.largest_rise,
      detail: data.largest_rise ? `+${data.largest_rise.change_pct}%` : "" },
  ];
  return (
    <section aria-label="Tổng quan thị trường" className="grid gap-3 sm:grid-cols-3">
      <div className="rounded-lg border bg-card p-4">
        <p className="text-sm text-muted-foreground">Tổng mã đang giám sát</p>
        <strong className="text-2xl">{formatNumber(data.total)} mã</strong>
      </div>
      {cards.map(({ title, item, detail }) => (
        <div key={title} className="rounded-lg border bg-card p-4">
          <p className="text-sm text-muted-foreground">{title}</p>
          {item ? (
            <button type="button" onClick={() => onSelect(item.mpn, item.region)}
              className="max-w-full break-all text-lg font-semibold text-primary underline-offset-4 hover:underline">
              {item.mpn} · {item.region}{detail && ` · ${detail}`}
            </button>
          ) : <p className="text-sm">Chưa có dữ liệu phù hợp</p>}
        </div>
      ))}
    </section>
  );
}

function StockAlerts({ mpn, isOnline }: { mpn: string; isOnline: boolean }) {
  const [alerts, setAlerts] = useState<StockAlert[] | null>(null);
  const [error, setError] = useState(false);
  const [refreshCount, setRefreshCount] = useState(0);

  useEffect(() => {
    if (!isOnline) return;
    const controller = new AbortController();
    setError(false);

    void loadStockAlerts(mpn, controller.signal).then(
      (items) => {
        if (!controller.signal.aborted) setAlerts(items);
      },
      () => {
        if (!controller.signal.aborted) setError(true);
      },
    );
    return () => controller.abort();
  }, [mpn, isOnline, refreshCount]);

  return (
    <section className="min-w-0 rounded-md border border-border bg-card p-4" aria-labelledby="alerts-heading">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="alerts-heading" className="font-semibold">Cảnh báo giá và tồn kho</h2>
          <p className="text-sm text-muted-foreground">Mã {mpn}</p>
        </div>
        <Button type="button" variant="outline" size="sm" disabled={!isOnline}
          onClick={() => setRefreshCount((count) => count + 1)}>
          Làm mới cảnh báo
        </Button>
      </div>
      {!isOnline && <p role="status" className="mt-3 text-sm">Đang ngoại tuyến.</p>}
      {error && <p role="alert" className="mt-3 text-sm text-destructive">Không tải được cảnh báo tồn kho.</p>}
      {isOnline && !error && alerts === null && <p role="status" className="mt-3 text-sm">Đang tải cảnh báo…</p>}
      {isOnline && !error && alerts?.length === 0 && <p className="mt-3 text-sm text-muted-foreground">Chưa có cảnh báo cho mã này.</p>}
      {!!alerts?.length && (
        <ul className="mt-3 divide-y divide-border">
          {alerts.map((alert) => (
            <li key={JSON.stringify([alert.supplier, alert.region, alert.currency, alert.collected_at, alert.kind])}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3 text-sm">
              <div className="min-w-0">
                <p className="break-words font-medium">{alert.supplier} · {alert.region}</p>
                <p className="text-xs text-muted-foreground">
                  Phát hiện lúc <time dateTime={alert.detected_at}>{formatDateTime(alert.detected_at)}</time>
                </p>
              </div>
              <span className="font-semibold text-destructive">
                {alert.detail || (alert.shops_in_stock != null
                  ? `Còn hàng tại ${formatNumber(alert.shops_in_stock)} cửa hàng`
                  : alert.stock_qty == null
                    ? "Cảnh báo nguồn cung"
                    : `Còn ${formatNumber(alert.stock_qty)} linh kiện`)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ForecastPanel({ mpn, isOnline, observations, preferredRegion }: {
  mpn: string;
  isOnline: boolean;
  observations: MarketObservation[];
  preferredRegion: string;
}) {
  const [region, setRegion] = useState(preferredRegion === "ALL" ? "VN" : preferredRegion);
  const [days, setDays] = useState(7);
  const [result, setResult] = useState<ForecastResult | null>(null);
  const [saved, setSaved] = useState<SavedForecast[]>([]);
  const [selectedRun, setSelectedRun] = useState("");
  const [savedError, setSavedError] = useState(false);
  const [savedRevision, setSavedRevision] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [availableRegions, setAvailableRegions] = useState<string[] | null>(null);
  const pendingRequest = useRef<AbortController | null>(null);

  useEffect(() => () => pendingRequest.current?.abort(), []);
  useEffect(() => {
    if (preferredRegion === "ALL") return;
    pendingRequest.current?.abort();
    pendingRequest.current = null;
    setLoading(false);
    setRegion(preferredRegion);
    setSaved([]);
    setSelectedRun("");
    setResult(null);
    setError("");
  }, [preferredRegion]);
  useEffect(() => {
    if (IS_MOCK_MODE || !isOnline) return;
    const controller = new AbortController();
    void fetch(`/api/v1/market/${encodeURIComponent(mpn)}/forecast-regions`, {
      signal: controller.signal, cache: "no-store",
    }).then((response) => {
      if (!response.ok) throw new Error("Forecast regions unavailable");
      return response.json();
    }).then((regions: string[]) => {
      if (!controller.signal.aborted) setAvailableRegions(regions);
    }).catch(() => {});
    return () => controller.abort();
  }, [mpn, isOnline]);
  useEffect(() => {
    if (IS_MOCK_MODE || !isOnline) return;
    const controller = new AbortController();
    setSavedError(false);
    void loadSavedForecasts(mpn, region, days, controller.signal).then(
      (runs) => { if (!controller.signal.aborted) setSaved(runs); },
      () => { if (!controller.signal.aborted) setSavedError(true); },
    );
    return () => controller.abort();
  }, [mpn, region, days, isOnline, savedRevision]);
  const comparison = compareForecast(
    !result || result.is_mock === IS_MOCK_MODE ? observations : [], result, mpn, region,
  );
  const hasHistory = availableRegions?.includes(region) ?? observations.some(
    (row) => row.mpn === mpn && row.region === region && Number(row.price_usd) > 0
      && Date.parse(row.collected_at) <= Date.now(),
  );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isOnline || !hasHistory || pendingRequest.current) return;

    const controller = new AbortController();
    pendingRequest.current = controller;
    setResult(null);
    setSelectedRun("");
    setError("");
    setLoading(true);
    try {
      const forecast = await loadForecast(mpn, region, days, controller.signal);
      if (!controller.signal.aborted) {
        setResult(forecast);
        if (forecast.issued_at) setSavedRevision((revision) => revision + 1);
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : "Không tải được dự báo.");
      }
    } finally {
      if (pendingRequest.current === controller) pendingRequest.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  function resetSelection() {
    setSaved([]);
    setSavedError(false);
    setSelectedRun("");
    setResult(null);
    setError("");
  }

  return (
    <section className="min-w-0 space-y-4 rounded-md border border-border bg-card p-4" aria-labelledby="forecast-heading">
      <div>
        <h2 id="forecast-heading" className="font-semibold">Dự báo giá</h2>
        <p className="text-sm text-muted-foreground">Mã {mpn}</p>
      </div>
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-sm">
          Khu vực dự báo
          <select value={region} disabled={loading} className="rounded-md border bg-background px-3 py-2"
            onChange={(event) => { setRegion(event.target.value); resetSelection(); }}>
            {REGIONS.map((option) => <option key={option}>{option}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          Kỳ dự báo
          <select value={days} disabled={loading} className="rounded-md border bg-background px-3 py-2"
            onChange={(event) => { setDays(Number(event.target.value)); resetSelection(); }}>
            {PERIODS.map((option) => <option key={option} value={option}>{option} ngày</option>)}
          </select>
        </label>
        <Button type="submit" disabled={loading || !isOnline || !hasHistory}>Tạo dự báo mới</Button>
      </form>
      {!hasHistory && <p className="text-sm text-muted-foreground">Khu vực này chưa có dữ liệu lịch sử để dự báo.</p>}
      {!IS_MOCK_MODE && (
        <label className="grid max-w-sm gap-1 text-sm">
          Dự báo đã lưu
          <select value={selectedRun} disabled={loading || saved.length === 0}
            className="rounded-md border bg-background px-3 py-2"
            onChange={(event) => {
              const id = event.target.value;
              setSelectedRun(id);
              setResult(saved.find((run) => String(run.id) === id) ?? null);
              setError("");
            }}>
            <option value="">{savedError ? "Không tải được danh sách" : saved.length ? "Chọn lần phát hành" : "Chưa có dự báo đã lưu"}</option>
            {saved.map((run) => (
              <option key={run.id} value={run.id}>{formatDateTime(run.issued_at)} · Worker {run.worker}</option>
            ))}
          </select>
        </label>
      )}
      {savedError && <p role="alert" className="text-sm text-destructive">Không tải được dự báo đã lưu.</p>}
      {!isOnline && <p role="status" className="text-sm">Cần kết nối mạng để tải dự báo.</p>}
      {loading && <p role="status" className="text-sm">Đang tải dự báo…</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {(result || comparison.data.length > 0) && (
        <div className={result ? "grid min-w-0 gap-3 xl:grid-cols-[minmax(0,1fr)_16rem]" : "min-w-0"}>
        <TrendChart
          title={result ? (result.is_mock ? "So sánh giá mô phỏng (USD)" : "Giá quan sát và giá dự báo (USD)") : "Giá quan sát (USD)"}
          subtitle={result
            ? `${result.points.length} điểm dự báo${result.worker ? ` · Worker ${result.worker}` : ""}${result.issued_at ? ` · Phát hành ${formatDateTime(result.issued_at)}` : ""} · Giá quan sát là trung vị theo ngày UTC`
            : "14 ngày gần nhất · Trung vị giá quan sát theo ngày UTC"}
          icon={Activity}
          metric="price_usd"
          dashedSeries="forecast"
          dataset={{
            series: [
              { id: "actual", region, supplier: "Giá quan sát" },
              ...(result ? [{ id: "forecast", region, supplier: result.is_mock ? "Dự báo mô phỏng" : "Giá dự báo" }] : []),
            ],
            data: comparison.data,
          }}
        />
        {result && <ForecastAnalysisCard result={result} horizon={days} />}
        </div>
      )}
      {!result && comparison.data.length === 0 && (
        <p className="text-sm text-muted-foreground">Chưa có giá quan sát trong 14 ngày gần nhất cho khu vực này.</p>
      )}
      {result && (
        <p className="text-sm text-muted-foreground">
          {comparison.matchedDays > 0
            ? `Sai số tuyệt đối trung bình: ${PRICE_TICK_FORMAT.format(comparison.errorTotal / comparison.matchedDays)} USD trên ${comparison.matchedDays} ngày có cả hai giá.`
            : "Chưa có ngày nào có cả giá quan sát và giá dự báo để tính sai số."}
        </p>
      )}
    </section>
  );
}

function ForecastAnalysisCard({ result, horizon }: { result: ForecastResult; horizon: number }) {
  const analysis = result.analysis;
  const risk = analysis?.risk?.toLowerCase();
  const high = ["cao", "high", "critical", "rat_cao"].includes(risk ?? "");
  const medium = ["trung_binh", "medium"].includes(risk ?? "");
  const low = ["thap", "low"].includes(risk ?? "");
  const change = analysis?.price_change_pct;
  return (
    <aside className="space-y-3 rounded-md border bg-card p-3 text-sm" aria-label="Phân tích AI">
      <h3 className="font-semibold">Phân tích AI</h3>
      {(high || medium || low) && (
        <p>Rủi ro thiếu hàng{" "}
          <span className={high ? "rounded bg-red-100 px-2 py-1 text-red-800"
            : medium ? "rounded bg-amber-100 px-2 py-1 text-amber-900"
            : "rounded bg-green-100 px-2 py-1 text-green-800"}>
            {high ? "Cao" : medium ? "Trung bình" : "Thấp"}
          </span>
        </p>
      )}
      {analysis?.days_to_zero != null && <p>Ước tính cạn kho sau {analysis.days_to_zero} ngày.</p>}
      {change != null && <p>{change > 0 ? "+" : ""}{change}% trong {horizon} ngày tới.</p>}
      <p className="text-muted-foreground">
        {analysis?.alternative_region
          ? `Gợi ý chuyển nguồn: ${analysis.alternative_region}`
          : "Chưa có gợi ý chuyển nguồn."}
      </p>
      {!analysis && <p className="text-muted-foreground">Worker chưa trả thông tin rủi ro.</p>}
    </aside>
  );
}

function TrendChart({
  title,
  icon: Icon,
  metric,
  dataset,
  subtitle = "Bản ghi cuối mỗi ngày UTC",
  dashedSeries,
}: {
  title: string;
  icon: typeof Activity;
  metric: MarketMetric;
  dataset: { series: MarketSeries[]; data: MarketChartPoint[] };
  subtitle?: string;
  dashedSeries?: string;
}) {
  const isPrice = metric === "price_usd";

  return (
    <article className="min-w-0 rounded-md border border-border bg-card p-3 sm:p-4">
      <div className="mb-2 flex items-center gap-2">
        <span className="grid size-8 shrink-0 place-items-center rounded-md bg-secondary text-secondary-foreground">
          <Icon aria-hidden="true" className="size-4" />
        </span>
        <div className="min-w-0">
          <h2 className="font-semibold">{title}</h2>
          <p className="text-xs text-muted-foreground">{subtitle}</p>
        </div>
      </div>

      <div className="h-56 w-full min-w-0 sm:h-64">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={dataset.data} margin={{ top: 10, right: 8, left: 4, bottom: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 5" />
            <XAxis
              dataKey="timestamp"
              tickFormatter={formatShortDate}
              tick={{ fill: "var(--muted-foreground)" }}
              tickLine={false}
              axisLine={false}
              minTickGap={18}
            />
            <YAxis
              width={64}
              tickMargin={6}
              allowDecimals={isPrice}
              tickFormatter={(value: number) =>
                Math.abs(value) >= 10000
                  ? LARGE_TICK_FORMAT.format(value)
                  : isPrice
                    ? PRICE_TICK_FORMAT.format(value)
                    : formatNumber(value)
              }
              tick={{ fill: "var(--muted-foreground)" }}
              tickLine={false}
              axisLine={false}
              domain={isPrice ? ["auto", "auto"] : [0, "auto"]}
            />
            <Tooltip
              cursor={{ stroke: "var(--border)", strokeDasharray: "4 4" }}
              content={({ active, payload, label }) => {
                if (!active || !payload?.length) return null;
                const timestamp = typeof label === "string" ? label : String(label ?? "");
                const values = payload.filter((entry) => typeof entry.value === "number");
                if (values.length === 0) return null;

                return (
                  <div className="max-w-64 rounded-md border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-lg">
                    <p className="mb-2 font-semibold">{formatShortDate(timestamp)} (UTC)</p>
                    <div className="space-y-1.5">
                      {values.map((entry) => {
                        const color = typeof entry.color === "string" ? entry.color : "var(--primary)";
                        const value = Number(entry.value);
                        return (
                          <div
                            key={`${String(entry.dataKey)}-${String(entry.name)}`}
                            className="flex items-center justify-between gap-3"
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <svg aria-hidden="true" viewBox="0 0 8 8" className="size-2 shrink-0">
                                <circle cx="4" cy="4" r="4" fill={color} />
                              </svg>
                              <span className="truncate">{String(entry.name ?? "")}</span>
                            </span>
                            <span className="shrink-0 font-semibold tabular-nums">
                              {isPrice ? formatCurrency(String(value), "USD") : formatNumber(value)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              }}
            />
            {dataset.series.map((item, index) => (
              <Line
                key={item.id}
                name={`${item.region} · ${item.supplier}`}
                dataKey={item.id}
                type="monotone"
                stroke={SERIES_COLORS[index % SERIES_COLORS.length]}
                strokeWidth={2}
                dot={{ r: 3 }}
                {...(item.id === dashedSeries ? { strokeDasharray: "6 4" } : {})}
                activeDot={{ r: 4, strokeWidth: 0 }}
                connectNulls={false}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>

      <div className="mt-1 flex max-h-14 flex-wrap gap-x-3 gap-y-1 overflow-y-auto border-t border-border pt-2">
        {dataset.series.map((item, index) => (
          <span key={item.id} className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <svg aria-hidden="true" viewBox="0 0 8 8" className="size-2 shrink-0">
              <circle cx="4" cy="4" r="4" fill={SERIES_COLORS[index % SERIES_COLORS.length]} />
            </svg>
            <span className="truncate">{item.region} · {item.supplier}</span>
          </span>
        ))}
      </div>
    </article>
  );
}

function ObservationTable({ rows }: { rows: MarketObservation[] }) {
  return (
    <>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full table-fixed text-left text-sm">
          <thead className="bg-muted text-xs text-muted-foreground">
            <tr>
              <th className="w-[22%] px-4 py-2.5 font-semibold">Nhà cung cấp</th>
              <th className="w-[11%] px-3 py-2.5 font-semibold">Khu vực</th>
              <th className="w-[18%] px-3 py-2.5 font-semibold">Giá gốc/đơn vị</th>
              <th className="w-[15%] px-3 py-2.5 font-semibold">USD/đơn vị</th>
              <th className="w-[14%] px-3 py-2.5 font-semibold">
                {rows.some((row) => row.shops_in_stock != null) ? "Số cửa hàng còn hàng" : "Tồn kho"}
              </th>
              <th className="w-[20%] px-3 py-2.5 font-semibold">Cập nhật</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={observationKey(row)} className="border-t border-border">
                <td className="truncate px-4 py-3 font-medium">
                  {row.supplier}
                  {(row.pack_qty ?? 1) > 1 && <div className="text-xs text-muted-foreground">Quy cách {row.pack_qty} đơn vị</div>}
                </td>
                <td className="px-3 py-3">
                  <span className="rounded-md bg-secondary px-2 py-1 text-xs font-semibold text-secondary-foreground">
                    {row.region}
                  </span>
                </td>
                <td className="truncate px-3 py-3 tabular-nums">
                  {formatCurrency(row.price_original, row.currency)}
                </td>
                <td className="truncate px-3 py-3 font-semibold tabular-nums">
                  {formatCurrency(row.price_usd, "USD")}
                </td>
                <td className="px-3 py-3 tabular-nums">
                  <InventoryValue row={row} />
                </td>
                <td className="px-3 py-3 text-xs text-muted-foreground">
                  <time dateTime={row.collected_at}>{formatDateTime(row.collected_at)}</time>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="divide-y divide-border md:hidden">
        {rows.map((row) => (
          <article key={observationKey(row)} className="px-4 py-3.5">
            <div className="mb-3 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="truncate font-semibold">{row.supplier}</h3>
                {(row.pack_qty ?? 1) > 1 && <p className="text-xs text-muted-foreground">Quy cách {row.pack_qty} đơn vị</p>}
                <span className="mt-1 inline-block rounded-md bg-secondary px-2 py-0.5 text-xs font-semibold text-secondary-foreground">
                  {row.region}
                </span>
              </div>
              <div className="shrink-0 text-right">
                <p className="text-[11px] text-muted-foreground">USD/đơn vị</p>
                <p className="font-semibold tabular-nums">{formatCurrency(row.price_usd, "USD")}</p>
              </div>
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-sm">
              <div>
                <dt className="text-xs text-muted-foreground">Giá gốc/đơn vị</dt>
                <dd className="mt-0.5 truncate tabular-nums">{formatCurrency(row.price_original, row.currency)}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">
                  {row.shops_in_stock != null ? "Số cửa hàng còn hàng" : "Tồn kho"}
                </dt>
                <dd className="mt-0.5"><InventoryValue row={row} /></dd>
              </div>
              <div className="col-span-2">
                <dt className="text-xs text-muted-foreground">Cập nhật</dt>
                <dd className="mt-0.5 text-xs text-muted-foreground">
                  <time dateTime={row.collected_at}>{formatDateTime(row.collected_at)}</time>
                </dd>
              </div>
            </dl>
          </article>
        ))}
      </div>
    </>
  );
}

function observationKey(row: MarketObservation) {
  return JSON.stringify([row.mpn, row.region, row.supplier, row.currency, row.collected_at]);
}

function InventoryValue({ row }: { row: MarketObservation }) {
  if (row.shops_in_stock != null) {
    const count = row.shops_in_stock;
    return <span>{formatNumber(count)} cửa hàng còn hàng</span>;
  }
  if (row.stock_qty == null) return <span>—</span>;
  return <StockValue quantity={row.stock_qty} />;
}

function StockValue({ quantity }: { quantity: number }) {
  return quantity === 0 ? (
    <span className="font-semibold text-destructive">Hết hàng</span>
  ) : (
    <span>{formatNumber(quantity)}</span>
  );
}

function formatCurrency(value: string, currency: string) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return `${value} ${currency}`;

  try {
    return new Intl.NumberFormat("vi-VN", {
      style: "currency",
      currency,
      maximumFractionDigits: currency === "VND" ? 0 : 3,
    }).format(amount);
  } catch {
    return `${value} ${currency}`;
  }
}

function formatNumber(value: number) {
  return new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 0 }).format(value);
}

function formatShortDate(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return new Intl.DateTimeFormat("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "UTC",
  }).format(date);
}

function formatDateTime(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return new Intl.DateTimeFormat("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Ho_Chi_Minh",
  }).format(date);
}
