import { useEffect, useState } from "react";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getMockMarketHistory, IS_MOCK_MODE, MOCK_MPN, REGIONS } from "@/lib/market-data";

const catalogSchema = z.array(z.object({
  mpn: z.string(),
  observation_count: z.number().int().positive(),
  regions: z.array(z.enum(REGIONS)),
  last_collected_at: z.iso.datetime({ offset: true }),
}));

const collectedTime = new Intl.DateTimeFormat("vi-VN", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "Asia/Ho_Chi_Minh",
});

async function loadCatalog(signal: AbortSignal): Promise<z.infer<typeof catalogSchema>> {
  if (IS_MOCK_MODE) {
    const records = getMockMarketHistory(MOCK_MPN);
    return catalogSchema.parse([{
      mpn: MOCK_MPN,
      observation_count: records.length,
      regions: [...new Set(records.map((record) => record.region))].sort(),
      last_collected_at: records.map((record) => record.collected_at).sort().at(-1),
    }]);
  }
  const base = (import.meta.env["VITE_API_BASE_URL"] ?? "").trim().replace(/\/+$/, "");
  const response = await fetch(`${base}/api/v1/market/components`, { cache: "no-store", signal });
  if (!response.ok) throw new Error("Không tải được danh sách linh kiện.");
  return catalogSchema.parse(await response.json());
}

export function ComponentCatalog({ onSelect }: { onSelect: (mpn: string) => void }) {
  const [items, setItems] = useState<z.infer<typeof catalogSchema> | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState(false);
  const [reloadCount, setReloadCount] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void loadCatalog(controller.signal).then(
      (data) => { if (!controller.signal.aborted) setItems(data); },
      () => { if (!controller.signal.aborted) setError(true); },
    );
    return () => controller.abort();
  }, [reloadCount]);

  const matches = items?.filter((item) => item.mpn.includes(query.trim().toUpperCase()));

  return (
    <section className="space-y-4" aria-labelledby="catalog-heading">
      <h1 id="catalog-heading" className="text-2xl font-semibold">Linh kiện đã có dữ liệu</h1>
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid min-w-0 gap-1 text-sm">
          Lọc theo mã MPN
          <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Nhập một phần mã" />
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
      {!!matches?.length && (
        <ul className="divide-y divide-border rounded-md border border-border bg-card">
          {matches.map((item) => (
            <li key={item.mpn}>
              <button type="button" onClick={() => onSelect(item.mpn)}
                className="flex w-full flex-wrap items-center justify-between gap-2 px-4 py-3 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
                <span className="min-w-0 break-all font-mono font-semibold">{item.mpn}</span>
                <span className="text-sm text-muted-foreground">
                  {item.regions.join(", ")} · {item.observation_count} bản ghi ·{" "}
                  <time dateTime={item.last_collected_at}>{collectedTime.format(new Date(item.last_collected_at))}</time>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
