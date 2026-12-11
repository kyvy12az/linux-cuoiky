import { useEffect, useState } from "react";
import { Cpu } from "lucide-react";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getMockMarketHistory, IS_MOCK_MODE, MOCK_MPN, REGIONS } from "@/lib/market-data";

export const COMPONENT_GROUPS = {
  ics: "Vi mạch và vi điều khiển",
  discrete: "Bán dẫn rời",
  passive: "Linh kiện thụ động",
  sensors_modules: "Cảm biến và module",
  optoelectronics: "Linh kiện quang điện",
  electromechanical_connectors: "Cơ điện và kết nối",
  pc: "Phần cứng PC",
} as const;

const COMPONENT_GROUPS_KEYS = Object.keys(COMPONENT_GROUPS) as (keyof typeof COMPONENT_GROUPS)[];

const catalogSchema = z.array(z.object({
  mpn: z.string(),
  observation_count: z.number().int().positive(),
  regions: z.array(z.enum(REGIONS)),
  last_collected_at: z.iso.datetime({ offset: true }),
  name: z.string().nullish(),
  category: z.string().nullish(),
  component_group: z.enum(COMPONENT_GROUPS_KEYS).nullish(),
  image_url: z.string().nullish(),
  latest_price_usd: z.coerce.number().optional(),
  min_price_usd: z.coerce.number().optional(),
  alert: z.boolean().optional(),
}));

const PAGE_SIZE = 24;
const currency = new Intl.NumberFormat("vi-VN", {
  style: "currency", currency: "USD", maximumFractionDigits: 4,
});

function searchKey(text: string) {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/đ/g, "d");
}

const collectedTime = new Intl.DateTimeFormat("vi-VN", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "Asia/Ho_Chi_Minh",
});

export async function loadCatalog(signal: AbortSignal, query = "", region = "", group = ""): Promise<z.infer<typeof catalogSchema>> {
  if (IS_MOCK_MODE) {
    const records = getMockMarketHistory(MOCK_MPN).filter((record) => !region || record.region === region);
    if (!records.length || (group && group !== "ics")) return [];
    return catalogSchema.parse([{
      mpn: MOCK_MPN,
      name: "IC hạ áp điều chỉnh LM2596",
      category: "IC nguồn",
      component_group: "ics",
      observation_count: records.length,
      regions: [...new Set(records.map((record) => record.region))].sort(),
      last_collected_at: records.map((record) => record.collected_at).sort().at(-1),
    }]).filter((item) => searchKey(`${item.mpn} ${item.name} ${item.category}`).includes(searchKey(query)));
  }
  const base = (import.meta.env["VITE_API_BASE_URL"] ?? "").trim().replace(/\/+$/, "");
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (region) params.set("region", region);
  if (group) params.set("component_group", group);
  const suffix = params.size ? `?${params}` : "";
  const response = await fetch(`${base}/api/v1/market/components${suffix}`, { cache: "no-store", signal });
  if (!response.ok) throw new Error("Không tải được danh sách linh kiện.");
  return catalogSchema.parse(await response.json());
}

function ProductImage({ imageUrl }: { imageUrl: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? <Cpu aria-hidden="true" className="size-12" /> :
    <img src={imageUrl} alt="" className="h-full w-full object-contain" loading="lazy"
      referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
}

export function ComponentCatalog({ onSelect }: { onSelect: (mpn: string) => void }) {
  const [items, setItems] = useState<z.infer<typeof catalogSchema> | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState(false);
  const [reloadCount, setReloadCount] = useState(0);
  const [region, setRegion] = useState("");
  const [category, setCategory] = useState("");
  const [sort, setSort] = useState("recent");
  const [page, setPage] = useState(1);

  useEffect(() => {
    const controller = new AbortController();
    void loadCatalog(controller.signal, "", region, category).then(
      (data) => { if (!controller.signal.aborted) setItems(data); },
      () => { if (!controller.signal.aborted) setError(true); },
    );
    return () => controller.abort();
  }, [reloadCount, region, category]);

  const matches = items?.filter((item) =>
    (!region || item.regions.some((value) => value === region))
    && (!category || item.component_group === category)
    && searchKey(`${item.mpn} ${item.name ?? ""} ${item.category ?? ""}`).includes(searchKey(query.trim())),
  );
  matches?.sort((a, b) => {
    if (sort === "mpn") return a.mpn.localeCompare(b.mpn);
    if (sort === "count") return b.observation_count - a.observation_count;
    if (sort === "price") return (a.latest_price_usd ?? Infinity) - (b.latest_price_usd ?? Infinity);
    return Date.parse(b.last_collected_at) - Date.parse(a.last_collected_at);
  });
  const pageCount = Math.max(1, Math.ceil((matches?.length ?? 0) / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const visible = matches?.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  return (
    <section className="space-y-4" aria-labelledby="catalog-heading">
      <h1 id="catalog-heading" className="text-2xl font-semibold">Linh kiện đã có dữ liệu</h1>
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid min-w-0 gap-1 text-sm">
          Lọc theo mã hoặc tên
          <Input value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} placeholder="Mã, tên hoặc nhóm" />
        </label>
        <label className="grid gap-1 text-sm">Khu vực
          <select className="rounded-md border bg-background px-3 py-2" value={region}
            onChange={(event) => { setRegion(event.target.value); setItems(null); setError(false); setPage(1); }}>
            <option value="">Tất cả</option>
            {REGIONS.map((value) => <option key={value}>{value}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-sm">Nhóm linh kiện
          <select className="rounded-md border bg-background px-3 py-2" value={category}
            onChange={(event) => { setCategory(event.target.value); setItems(null); setError(false); setPage(1); }}>
            <option value="">Tất cả</option>
            {Object.entries(COMPONENT_GROUPS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-sm">Sắp xếp
          <select className="rounded-md border bg-background px-3 py-2" value={sort}
            onChange={(event) => { setSort(event.target.value); setPage(1); }}>
            <option value="recent">Mới cập nhật nhất</option>
            <option value="count">Nhiều dữ liệu nhất</option>
            <option value="price">Giá mới nhất tăng dần</option>
            <option value="mpn">MPN A–Z</option>
          </select>
        </label>
        <Button variant="outline" onClick={() => {
          setError(false);
          setItems(null);
          setReloadCount((count) => count + 1);
        }}>Làm mới</Button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">Không tải được danh sách linh kiện.</p>}
      {!error && items === null && <p role="status" className="text-sm">Đang tải danh sách…</p>}
      {items?.length === 0 && <p className="text-sm text-muted-foreground">Node 5 chưa nhận dữ liệu linh kiện.</p>}
      {!!items?.length && matches?.length === 0 && <p className="text-sm text-muted-foreground">Không tìm thấy mã phù hợp.</p>}
      {!!visible?.length && (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {visible.map((item) => (
            <li key={item.mpn}>
              <button type="button" onClick={() => onSelect(item.mpn)}
                className="flex h-full w-full flex-col gap-2 rounded-lg border border-border bg-card p-3 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
                <span className="grid h-28 w-full place-items-center overflow-hidden rounded-md bg-muted text-muted-foreground">
                  {item.image_url?.startsWith("https://")
                    ? <ProductImage key={item.image_url} imageUrl={item.image_url} />
                    : <Cpu aria-hidden="true" className="size-12" />}
                </span>
                <span className="break-words font-semibold">{item.name || item.mpn}</span>
                <span className="break-all font-mono text-sm">{item.mpn}</span>
                {(item.category || item.component_group) && <span className="text-sm text-muted-foreground">
                  {item.category || (item.component_group && COMPONENT_GROUPS[item.component_group])}
                </span>}
                <span className="text-sm">{item.regions.join(", ")} · {item.observation_count} bản ghi</span>
                <span className="text-xs text-muted-foreground">
                  <time dateTime={item.last_collected_at}>{collectedTime.format(new Date(item.last_collected_at))}</time>
                </span>
                {item.latest_price_usd !== undefined && <span className="text-sm">Mới nhất: {currency.format(item.latest_price_usd)}</span>}
                {item.min_price_usd !== undefined && <span className="text-sm">Thấp nhất: {currency.format(item.min_price_usd)}</span>}
                {item.alert && <span className="rounded bg-red-100 px-2 py-0.5 text-xs text-red-800">Cảnh báo tồn kho</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {pageCount > 1 && (
        <nav aria-label="Phân trang linh kiện" className="flex flex-wrap items-center justify-center gap-3">
          <Button variant="outline" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>Trang trước</Button>
          <span className="text-sm">Trang {currentPage}/{pageCount} · {matches?.length} mã</span>
          <Button variant="outline" disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)}>Trang sau</Button>
        </nav>
      )}
    </section>
  );
}
