import { useEffect, useState } from "react";
import { Bell, BellRing, ExternalLink, LoaderCircle } from "lucide-react";

import { Button } from "@/components/ui/button";

const LINK_TOKEN_KEY = "node5.telegram.browser-link.v1";

type LinkState = "checking" | "unlinked" | "pending" | "linked";

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function responseError(response: Response, fallback: string) {
  try {
    const body: unknown = await response.json();
    if (body && typeof body === "object" && "detail" in body && typeof body.detail === "string") {
      return body.detail;
    }
  } catch {
    // Use the caller's fallback for non-JSON errors.
  }
  return `${fallback} (HTTP ${response.status}).`;
}

export function TelegramFollowControl({ mpn }: { mpn: string }) {
  const [linkToken, setLinkToken] = useState("");
  const [linkState, setLinkState] = useState<LinkState>("checking");
  const [following, setFollowing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [startUrl, setStartUrl] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const stored = window.localStorage.getItem(LINK_TOKEN_KEY) ?? "";
    setLinkToken(stored);
    setLinkState(stored ? "pending" : "unlinked");
  }, []);

  useEffect(() => {
    if (!linkToken) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const checkLink = async () => {
      try {
        const response = await fetch("/api/v1/telegram/link/status", {
          headers: { Authorization: `Bearer ${linkToken}` },
          cache: "no-store",
        });
        if (!response.ok) throw new Error(await responseError(response, "Không kiểm tra được liên kết Telegram"));
        const status: unknown = await response.json();
        if (!active || !status || typeof status !== "object") return;
        const data = status as { linked?: unknown; expired?: unknown };
        if (data.linked === true) {
          setLinkState("linked");
          setStartUrl("");
          setError("");
          return;
        }
        if (data.expired === true) {
          window.localStorage.removeItem(LINK_TOKEN_KEY);
          setLinkToken("");
          setLinkState("unlinked");
          setStartUrl("");
          setError("Liên kết đã hết hạn. Hãy tạo liên kết mới.");
          return;
        }
        setLinkState("pending");
        timer = setTimeout(() => void checkLink(), 2500);
      } catch (caught) {
        if (!active) return;
        setError(caught instanceof Error ? caught.message : "Không thể kiểm tra liên kết Telegram.");
        timer = setTimeout(() => void checkLink(), 5000);
      }
    };

    void checkLink();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [linkToken]);

  useEffect(() => {
    if (linkState !== "linked" || !linkToken) return;
    let active = true;
    const loadSubscriptions = async () => {
      try {
        const response = await fetch("/api/v1/telegram/subscriptions", {
          headers: { Authorization: `Bearer ${linkToken}` },
          cache: "no-store",
        });
        if (!response.ok) throw new Error(await responseError(response, "Không tải được danh sách theo dõi"));
        const result: unknown = await response.json();
        if (!active || !result || typeof result !== "object") return;
        const mpns = "mpns" in result ? result.mpns : null;
        setFollowing(Array.isArray(mpns) && mpns.includes(mpn));
      } catch (caught) {
        if (active) setError(caught instanceof Error ? caught.message : "Không tải được danh sách theo dõi.");
      }
    };
    void loadSubscriptions();
    return () => { active = false; };
  }, [linkState, linkToken, mpn]);

  async function connectTelegram() {
    setBusy(true);
    setError("");
    const telegramWindow = window.open("about:blank", "_blank");
    const browserToken = window.localStorage.getItem(LINK_TOKEN_KEY) ?? randomToken();
    try {
      const response = await fetch("/api/v1/telegram/link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ browser_token: browserToken }),
      });
      if (!response.ok) throw new Error(await responseError(response, "Không tạo được liên kết Telegram"));
      const result = await response.json() as { start_url?: unknown };
      if (typeof result.start_url !== "string") throw new Error("API chưa trả về liên kết Telegram hợp lệ.");
      window.localStorage.setItem(LINK_TOKEN_KEY, browserToken);
      setLinkToken(browserToken);
      setLinkState("pending");
      setStartUrl(result.start_url);
      if (telegramWindow) {
        telegramWindow.opener = null;
        telegramWindow.location.replace(result.start_url);
      }
    } catch (caught) {
      telegramWindow?.close();
      setError(caught instanceof Error ? caught.message : "Không thể kết nối Telegram.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleFollowing() {
    if (!linkToken) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/v1/telegram/subscriptions/${encodeURIComponent(mpn)}`, {
        method: following ? "DELETE" : "PUT",
        headers: { Authorization: `Bearer ${linkToken}` },
      });
      if (!response.ok) throw new Error(await responseError(response, "Không cập nhật được mã theo dõi"));
      setFollowing(!following);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Không cập nhật được mã theo dõi.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-2 rounded-md border border-border bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
      aria-label={`Cảnh báo Telegram cho ${mpn}`}>
      <div className="min-w-0">
        <p className="flex items-center gap-2 text-sm font-semibold">
          {following ? <BellRing aria-hidden="true" className="size-4 text-primary" /> : <Bell aria-hidden="true" className="size-4 text-primary" />}
          Cảnh báo Telegram · <span className="font-mono">{mpn}</span>
        </p>
        <p className="mt-1 text-xs text-muted-foreground" aria-live="polite">
          {linkState === "checking" && "Đang kiểm tra kết nối Telegram…"}
          {linkState === "unlinked" && "Kết nối Telegram một lần, sau đó có thể theo dõi nhiều mã linh kiện."}
          {linkState === "pending" && "Mở bot và bấm Start; trang này sẽ tự nhận kết nối."}
          {linkState === "linked" && (following
            ? "Đang nhận cảnh báo giá và tồn kho của mã này khi có dữ liệu mới vượt ngưỡng."
            : "Telegram đã kết nối. Bấm theo dõi để nhận cảnh báo cho mã này.")}
        </p>
        {error && <p role="alert" className="mt-1 text-xs text-destructive">{error}</p>}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {linkState === "unlinked" && (
          <Button type="button" variant="outline" disabled={busy} onClick={() => void connectTelegram()}>
            {busy ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" /> : null}
            Kết nối Telegram
          </Button>
        )}
        {linkState === "pending" && startUrl && (
          <a href={startUrl} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-2 rounded-md border border-border px-3 text-sm font-medium hover:bg-muted">
            Mở Telegram <ExternalLink aria-hidden="true" className="size-4" />
          </a>
        )}
        {linkState === "linked" && (
          <Button type="button" variant={following ? "outline" : "default"} disabled={busy} onClick={() => void toggleFollowing()}>
            {busy ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" /> : null}
            {following ? "Bỏ theo dõi" : "Theo dõi mã này"}
          </Button>
        )}
      </div>
    </section>
  );
}
