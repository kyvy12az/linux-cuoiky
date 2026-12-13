import asyncio
import hashlib
import os
import re
import secrets
from contextlib import asynccontextmanager, suppress
from datetime import datetime, timezone
from decimal import Decimal
from typing import Annotated, Literal

import psycopg
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Response
from starlette.concurrency import run_in_threadpool
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, HttpUrl, model_validator

from ai_gateway import ForecastRequest, ForecastResponse, forecast, router as ai_router
from worker_uptime import monitor_worker_uptime, worker_endpoints


@asynccontextmanager
async def lifespan(_app: FastAPI):
    monitor = asyncio.create_task(monitor_worker_uptime())
    try:
        yield
    finally:
        monitor.cancel()
        with suppress(asyncio.CancelledError):
            await monitor


app = FastAPI(title="Node 5 – Market API", version="0.1.0", lifespan=lifespan)
app.include_router(ai_router)
Region = Literal["US", "EU", "CN", "JP", "VN"]
ComponentGroup = Literal[
    "ics", "discrete", "passive", "sensors_modules", "optoelectronics",
    "electromechanical_connectors", "pc",
]
Price = Annotated[Decimal, Field(ge=0, allow_inf_nan=False)]


class MarketObservation(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    mpn: str = Field(min_length=1, max_length=128)
    supplier: str = Field(min_length=1, max_length=128)
    region: Region = Field(examples=["US"])
    price_original: Price = Field(examples=["1.25"])
    currency: str = Field(pattern=r"^[A-Z]{3}$", examples=["USD"])
    price_usd: Price = Field(examples=["1.25"])
    stock_qty: int | None = Field(default=None, ge=0, le=2147483647)
    shops_in_stock: int | None = Field(default=None, ge=0, le=2147483647)
    pack_qty: int = Field(default=1, ge=1, le=2147483647)
    collected_at: AwareDatetime = Field(examples=["2026-11-29T09:00:00Z"])


class MarketHistoryObservation(MarketObservation):
    unit_price_original: Price
    unit_price_usd: Price


class StockAlert(BaseModel):
    mpn: str
    supplier: str
    region: Region
    currency: str
    stock_qty: int | None
    shops_in_stock: int | None = None
    collected_at: AwareDatetime
    detected_at: AwareDatetime
    kind: str
    detail: str | None = None


class MarketIngest(MarketObservation):
    name: str | None = Field(default=None, max_length=250)
    category: str | None = Field(default=None, max_length=100)
    image_url: HttpUrl | None = None
    component_group: ComponentGroup | None = None

    @model_validator(mode="after")
    def validate_inventory_source(self):
        is_pc = self.component_group == "pc" or (
            self.stock_qty is None and self.shops_in_stock is not None
        )
        if is_pc:
            if self.shops_in_stock is None or self.stock_qty is not None:
                raise ValueError("Nhóm PC cần shops_in_stock.")
            if self.component_group is None:
                self.component_group = "pc"
        elif self.stock_qty is None:
            raise ValueError("Cần stock_qty cho nhóm linh kiện ngoài PC.")
        return self


class MarketComponent(BaseModel):
    mpn: str
    observation_count: int
    regions: list[Region]
    last_collected_at: AwareDatetime
    name: str | None = None
    category: str | None = None
    image_url: str | None = None
    component_group: ComponentGroup | None = None
    latest_price_usd: Decimal
    min_price_usd: Decimal
    alert: bool


class TelegramLinkRequest(BaseModel):
    browser_token: str = Field(pattern=r"^[a-f0-9]{64}$")


def telegram_token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def linked_telegram_chat(db, authorization: str | None) -> str:
    scheme, _, browser_token = (authorization or "").partition(" ")
    if scheme.lower() != "bearer" or not re.fullmatch(r"[a-f0-9]{64}", browser_token):
        raise HTTPException(401, detail="Cần liên kết Telegram từ trình duyệt này.")
    link = db.execute(
        "SELECT chat_id, expires_at FROM telegram_browser_links WHERE browser_token_hash = %s",
        (telegram_token_hash(browser_token),),
    ).fetchone()
    if link is None:
        raise HTTPException(401, detail="Liên kết Telegram không hợp lệ hoặc đã bị thu hồi.")
    if link["chat_id"] is None:
        if link["expires_at"] is None or link["expires_at"] <= datetime.now(timezone.utc):
            raise HTTPException(410, detail="Liên kết Telegram đã hết hạn. Hãy tạo liên kết mới.")
        raise HTTPException(409, detail="Hãy mở bot Telegram và bấm Start để hoàn tất liên kết.")
    return link["chat_id"]


class SavedForecast(ForecastResponse):
    id: int
    worker: str
    issued_at: AwareDatetime


def database():
    try:
        with psycopg.connect(
            host="db", dbname="market", user="market", connect_timeout=3, row_factory=dict_row
        ) as connection:
            yield connection
    except psycopg.OperationalError as exc:
        raise HTTPException(status_code=503, detail="Database unavailable") from exc


Database = Annotated[psycopg.Connection, Depends(database)]


@app.post("/api/v1/telegram/link")
def create_telegram_link(request: TelegramLinkRequest, db: Database):
    if not os.getenv("TELEGRAM_BOT_TOKEN", "").strip():
        raise HTTPException(503, detail="Bot Telegram chưa được cấu hình trên Node 5.")
    bot_username = os.getenv("TELEGRAM_BOT_USERNAME", "KyvyLinhKienAlertBot").strip().lstrip("@")
    if not re.fullmatch(r"[A-Za-z0-9_]{5,32}", bot_username):
        raise HTTPException(503, detail="Thiếu hoặc sai TELEGRAM_BOT_USERNAME trên Node 5.")
    db.execute(
        "DELETE FROM telegram_browser_links WHERE chat_id IS NULL AND expires_at < now() - interval '1 day'"
    )
    # Telegram deep-link start payloads are limited to 64 characters. The
    # "link_" prefix is 5 chars, so use a 58-char hex token (63 total).
    start_token = secrets.token_hex(29)
    db.execute(
        """
        INSERT INTO telegram_browser_links (token_hash, browser_token_hash, created_at, expires_at)
        VALUES (%s, %s, now(), now() + interval '15 minutes')
        ON CONFLICT (browser_token_hash) DO UPDATE
        SET token_hash = EXCLUDED.token_hash, chat_id = NULL,
            created_at = now(), expires_at = now() + interval '15 minutes', linked_at = NULL
        """,
        (telegram_token_hash(start_token), telegram_token_hash(request.browser_token)),
    )
    db.commit()
    return {
        "start_url": f"https://t.me/{bot_username}?start=link_{start_token}",
        "expires_in_seconds": 900,
    }


@app.get("/api/v1/telegram/link/status")
def telegram_link_status(db: Database, authorization: Annotated[str | None, Header()] = None):
    scheme, _, browser_token = (authorization or "").partition(" ")
    if scheme.lower() != "bearer" or not re.fullmatch(r"[a-f0-9]{64}", browser_token):
        raise HTTPException(401, detail="Liên kết Telegram không hợp lệ.")
    link = db.execute(
        "SELECT chat_id, expires_at FROM telegram_browser_links WHERE browser_token_hash = %s",
        (telegram_token_hash(browser_token),),
    ).fetchone()
    if link is None:
        raise HTTPException(401, detail="Liên kết Telegram không tồn tại.")
    expired = link["chat_id"] is None and (
        link["expires_at"] is None or link["expires_at"] <= datetime.now(timezone.utc)
    )
    return {"linked": link["chat_id"] is not None, "expired": expired}


@app.get("/api/v1/telegram/subscriptions")
def telegram_subscriptions(db: Database, authorization: Annotated[str | None, Header()] = None):
    chat_id = linked_telegram_chat(db, authorization)
    rows = db.execute(
        "SELECT mpn FROM telegram_subscriptions WHERE chat_id = %s ORDER BY mpn",
        (chat_id,),
    ).fetchall()
    return {"mpns": [row["mpn"] for row in rows]}


@app.put("/api/v1/telegram/subscriptions/{mpn}")
def follow_component(
    mpn: str, db: Database, authorization: Annotated[str | None, Header()] = None,
):
    normalized_mpn = mpn.strip().upper()
    chat_id = linked_telegram_chat(db, authorization)
    exists = db.execute(
        "SELECT EXISTS (SELECT 1 FROM market_unit_observations WHERE mpn = %s)",
        (normalized_mpn,),
    ).fetchone()["exists"]
    if not exists:
        raise HTTPException(404, detail="Chưa có dữ liệu cho mã linh kiện này.")
    db.execute(
        "INSERT INTO telegram_subscriptions (chat_id, mpn) VALUES (%s, %s) ON CONFLICT DO NOTHING",
        (chat_id, normalized_mpn),
    )
    db.commit()
    return {"mpn": normalized_mpn, "following": True}


@app.delete("/api/v1/telegram/subscriptions/{mpn}")
def unfollow_component(
    mpn: str, db: Database, authorization: Annotated[str | None, Header()] = None,
):
    chat_id = linked_telegram_chat(db, authorization)
    normalized_mpn = mpn.strip().upper()
    db.execute(
        "DELETE FROM telegram_subscriptions WHERE chat_id = %s AND mpn = %s",
        (chat_id, normalized_mpn),
    )
    db.commit()
    return {"mpn": normalized_mpn, "following": False}


class WorkerUptime(BaseModel):
    worker: str
    online: bool | None = None
    total_seconds: float = 0
    session_seconds: float = 0
    last_seen_at: AwareDatetime | None = None


class WorkerSession(BaseModel):
    started_at: AwareDatetime
    last_seen_at: AwareDatetime
    duration_seconds: float
    is_active: bool
    is_partial: bool


@app.get("/api/v1/market/workers/{worker}/sessions", response_model=list[WorkerSession])
def worker_sessions(worker: Literal["P1", "P2", "P3", "P4", "P5"], db: Database):
    return db.execute(
        """
        SELECT s.started_at, s.last_seen_at,
               EXTRACT(EPOCH FROM s.last_seen_at - s.started_at) AS duration_seconds,
               s.is_partial,
               COALESCE(u.healthy AND u.session_started_at = s.started_at
                        AND u.checked_at >= now() - interval '45 seconds', false) AS is_active
        FROM ai_worker_sessions s
        LEFT JOIN ai_worker_uptime u USING (worker)
        WHERE s.worker = %s
        ORDER BY s.started_at DESC
        LIMIT 100
        """,
        (worker,),
    ).fetchall()


@app.get("/api/v1/market/workers/status", response_model=list[WorkerUptime])
def worker_status(db: Database):
    rows = db.execute(
        """
        SELECT worker, total_seconds, last_seen_at,
               CASE WHEN checked_at >= now() - interval '45 seconds' THEN healthy END AS online,
               CASE WHEN healthy AND checked_at >= now() - interval '45 seconds'
                    THEN session_seconds ELSE 0 END AS session_seconds
        FROM ai_worker_uptime
        """
    ).fetchall()
    stored = {row["worker"]: row for row in rows}
    return [
        stored.get(worker, {"worker": worker})
        for worker in sorted(worker_endpoints().keys() | stored.keys())
    ]


@app.post("/ai/forecast", response_model=ForecastResponse, tags=["AI Gateway"])
async def market_forecast(request: ForecastRequest, response: Response, db: Database):
    if not os.getenv("P3_FORECAST_URL", "").strip():
        return await forecast(request, response)

    request = request.model_copy(update={"mpn": request.mpn.strip().upper()})
    observations = await run_in_threadpool(forecast_observations, db, request)
    if not observations:
        raise HTTPException(422, detail="Chưa có dữ liệu giá hợp lệ cho mã và khu vực này.")
    await run_in_threadpool(db.commit)
    result = await forecast(request, response, observations)
    if result.is_mock:
        return result

    if (result.mpn, result.region, result.horizon_days) != (
        request.mpn, request.region, request.horizon_days
    ):
        raise HTTPException(502, detail="Phản hồi dự báo không khớp với yêu cầu.")
    issued_at = datetime.now(timezone.utc)
    result = result.model_copy(update={"issued_at": issued_at})
    await run_in_threadpool(save_forecast, db, result, response.headers["X-AI-Worker"], observations)
    return result


def save_forecast(db: Database, result: ForecastResponse, worker: str, observations: list[dict]) -> None:
    db.execute(
        """
        INSERT INTO forecast_runs (mpn, region, horizon_days, issued_at, worker, points, analysis)
        VALUES (%s, %s, %s, %s, %s, %s, %s)
        """,
        (
            result.mpn, result.region, result.horizon_days, result.issued_at, worker,
            Jsonb([point.model_dump(mode="json") for point in result.points]),
            Jsonb(result.analysis.model_dump(mode="json")) if result.analysis else None,
        ),
    )
    if worker == "P3" and result.analysis:
        days = result.analysis.days_to_zero
        if days is not None and days <= 7:
            db.execute(
                """
                INSERT INTO stock_alerts (mpn, supplier, region, currency, collected_at, stock_qty, kind, detail)
                VALUES (%s, 'Dự báo', %s, 'USD', date_trunc('day', %s, 'UTC'), %s, 'forecast_stockout', %s)
                ON CONFLICT DO NOTHING
                """,
                (result.mpn, result.region, result.issued_at, observations[-1]["stock_qty"],
                 f"Ước tính cạn kho sau {days:g} ngày"),
            )
    db.commit()


@app.get("/api/v1/market/{mpn}/forecasts", response_model=list[SavedForecast])
def saved_forecasts(mpn: str, region: Region, horizon_days: int, db: Database):
    if horizon_days not in (7, 14, 30):
        raise HTTPException(422, detail="Kỳ dự báo phải là 7, 14 hoặc 30 ngày.")
    return db.execute(
        """
        SELECT id, mpn, region, horizon_days, issued_at, worker, points, analysis, false AS is_mock
        FROM forecast_runs
        WHERE mpn = %s AND region = %s AND horizon_days = %s
        ORDER BY issued_at DESC, id DESC
        LIMIT 30
        """,
        (mpn.strip().upper(), region, horizon_days),
    ).fetchall()


def forecast_observations(db: Database, request: ForecastRequest) -> list[dict]:
    rows = db.execute(
        """
        SELECT mpn, supplier, region, price_original, currency, price_usd, stock_qty, shops_in_stock, collected_at
        FROM market_unit_observations
        WHERE mpn = %s AND region = %s AND price_usd > 0 AND stock_qty IS NOT NULL AND collected_at <= now()
        ORDER BY collected_at DESC, supplier, currency
        LIMIT 500
        """,
        (request.mpn, request.region),
    ).fetchall()
    return [
        {
            **row,
            "price_original": float(row["price_original"]),
            "price_usd": float(row["price_usd"]),
            "collected_at": row["collected_at"].isoformat(),
        }
        for row in reversed(rows)
    ]


@app.get("/health")
def health(db: Database):
    db.execute("SELECT 1 FROM market_unit_observations LIMIT 1")
    return {"status": "ok", "database": "ok"}


@app.post("/api/v1/ingest/market", response_model=MarketObservation)
def ingest_market(observation: MarketIngest, db: Database):
    values = observation.model_dump()
    values["mpn"] = observation.mpn.upper()
    row = db.execute(
        """
        INSERT INTO price_stock_timeseries
            (mpn, supplier, region, price_original, currency, price_usd, stock_qty, shops_in_stock, collected_at, pack_qty)
        VALUES (%(mpn)s, %(supplier)s, %(region)s, %(price_original)s,
                %(currency)s, %(price_usd)s, %(stock_qty)s, %(shops_in_stock)s, %(collected_at)s, %(pack_qty)s)
        ON CONFLICT (mpn, collected_at, supplier, region, currency) DO UPDATE
        SET price_original = EXCLUDED.price_original,
            price_usd = EXCLUDED.price_usd,
            stock_qty = EXCLUDED.stock_qty,
            shops_in_stock = EXCLUDED.shops_in_stock,
            pack_qty = EXCLUDED.pack_qty
        RETURNING mpn, supplier, region, price_original, currency, price_usd, stock_qty, shops_in_stock, collected_at, pack_qty
        """,
        values,
    ).fetchone()
    if observation.name or observation.category or observation.image_url or observation.component_group:
        db.execute(
            """
            INSERT INTO component_metadata (mpn, name, category, image_url, component_group)
            VALUES (%(mpn)s, %(name)s, %(category)s, %(image_url)s,
                    COALESCE(%(component_group)s, market_component_group(%(category)s)))
            ON CONFLICT (mpn) DO UPDATE SET
                name = COALESCE(EXCLUDED.name, component_metadata.name),
                category = COALESCE(EXCLUDED.category, component_metadata.category),
                image_url = COALESCE(EXCLUDED.image_url, component_metadata.image_url),
                component_group = COALESCE(EXCLUDED.component_group, component_metadata.component_group)
            """,
            {**values, "name": observation.name or None, "category": observation.category or None,
             "image_url": str(observation.image_url) if observation.image_url else None},
        )
    values["unit_price_usd"] = observation.price_usd / observation.pack_qty
    db.execute(
        """
        WITH history AS (
            SELECT collected_at, price_usd, stock_qty, shops_in_stock
            FROM market_unit_observations
            WHERE mpn = %(mpn)s AND supplier = %(supplier)s AND region = %(region)s
              AND currency = %(currency)s
              AND collected_at >= %(collected_at)s - interval '7 days'
              AND collected_at < %(collected_at)s
        ), baseline AS (
            SELECT AVG(stock_qty) AS avg_stock,
                   AVG(shops_in_stock) AS avg_shops,
                   (SELECT price_usd FROM history
                    WHERE price_usd > 0 AND collected_at >= %(collected_at)s - interval '24 hours'
                    ORDER BY collected_at LIMIT 1) AS price_24h,
                   (SELECT price_usd FROM history WHERE price_usd > 0
                    ORDER BY collected_at LIMIT 1) AS price_7d
            FROM history
        ), change AS (
            SELECT avg_stock, avg_shops, market_low_stock_limit((
                    SELECT component_group FROM component_metadata WHERE mpn = %(mpn)s
                )) AS low_stock_limit,
                CASE WHEN ABS(%(unit_price_usd)s / price_24h - 1) >= ABS(%(unit_price_usd)s / price_7d - 1)
                    THEN %(unit_price_usd)s / price_24h - 1
                    ELSE %(unit_price_usd)s / price_7d - 1 END AS price_change
            FROM baseline
        )
        INSERT INTO stock_alerts
            (mpn, supplier, region, currency, collected_at, stock_qty, shops_in_stock, kind, detail)
        SELECT %(mpn)s, %(supplier)s, %(region)s, %(currency)s, %(collected_at)s,
               CAST(%(stock_qty)s AS integer), CAST(%(shops_in_stock)s AS integer), alert.kind, alert.detail
        FROM change
        CROSS JOIN LATERAL (VALUES
            ('low_stock', 'Tồn kho còn ' || CAST(%(stock_qty)s AS integer) || ' linh kiện',
              CAST(%(stock_qty)s AS integer) IS NOT NULL
                  AND CAST(%(stock_qty)s AS integer) <= low_stock_limit),
            ('stock_drop', 'Tồn kho giảm hơn 50%% so với trung bình 7 ngày',
              CAST(%(stock_qty)s AS integer) IS NOT NULL
                  AND CAST(%(stock_qty)s AS integer) > low_stock_limit
                  AND CAST(%(stock_qty)s AS integer) < avg_stock / 2),
            ('shops_low', 'Chỉ còn hàng tại ' || CAST(%(shops_in_stock)s AS integer) || ' cửa hàng',
              CAST(%(shops_in_stock)s AS integer) IS NOT NULL
                  AND CAST(%(shops_in_stock)s AS integer) <= 2),
            ('shops_drop', 'Số cửa hàng còn hàng giảm hơn 50%% so với trung bình 7 ngày',
              CAST(%(shops_in_stock)s AS integer) IS NOT NULL
                  AND CAST(%(shops_in_stock)s AS integer) > 2
                  AND CAST(%(shops_in_stock)s AS integer) < avg_shops / 2),
            ('price_change', 'Giá thay đổi ' ||
              ROUND(100 * price_change, 1) || '%% so với mốc 24 giờ–7 ngày',
              %(unit_price_usd)s > 0 AND ABS(price_change) >= 0.10)
        ) AS alert(kind, detail, triggered)
        WHERE alert.triggered AND %(collected_at)s <= now()
        ON CONFLICT DO NOTHING
        """,
        values,
    )
    db.commit()
    return row


@app.get("/api/v1/market/components", response_model=list[MarketComponent])
def market_components(
    db: Database, q: str = Query(default="", max_length=200), region: Region | None = None,
    component_group: ComponentGroup | None = None,
):
    search = q.strip()
    return db.execute(
        """
        WITH matching AS (
            SELECT p.*, m.name, m.category, m.image_url, m.component_group
            FROM market_unit_observations p LEFT JOIN component_metadata m USING (mpn)
            WHERE p.collected_at <= now() AND (%s::text IS NULL OR p.region = %s)
              AND (%s::text IS NULL OR m.component_group = %s) AND (
                %s = '' OR strpos(lower(p.mpn), lower(%s)) > 0
                OR strpos(lower(unaccent(COALESCE(m.name, ''))), lower(unaccent(%s))) > 0
                OR strpos(lower(unaccent(COALESCE(m.category, ''))), lower(unaccent(%s))) > 0)
        ), latest AS (
            SELECT DISTINCT ON (mpn, region, supplier, currency) mpn, stock_qty, shops_in_stock, component_group
            FROM matching
            ORDER BY mpn, region, supplier, currency, collected_at DESC
        ), low AS (
            SELECT mpn, BOOL_OR(stock_qty IS NOT NULL
                AND stock_qty <= market_low_stock_limit(component_group)) AS flagged
            FROM latest GROUP BY mpn
        ), risk AS (
            SELECT DISTINCT ON (mpn, region) mpn, analysis
            FROM forecast_runs
            WHERE analysis IS NOT NULL AND issued_at >= now() - interval '7 days'
            ORDER BY mpn, region, issued_at DESC, id DESC
        )
        SELECT m.mpn, m.name, m.category, m.image_url, m.component_group, COUNT(*) AS observation_count,
               ARRAY_AGG(DISTINCT m.region ORDER BY m.region) AS regions,
               MAX(m.collected_at) AS last_collected_at,
               (ARRAY_AGG(m.price_usd ORDER BY m.collected_at DESC, m.supplier, m.currency, m.region))[1] AS latest_price_usd,
               MIN(m.price_usd) AS min_price_usd,
               (low.flagged OR EXISTS (SELECT 1 FROM risk WHERE risk.mpn = m.mpn
                AND lower(analysis->>'risk') IN ('cao','high','critical','rat_cao'))) AS alert
        FROM matching m JOIN low USING (mpn)
        GROUP BY m.mpn, m.name, m.category, m.image_url, m.component_group, low.flagged
        ORDER BY last_collected_at DESC, m.mpn
        """,
        (region, region, component_group, component_group, search, search, search, search),
    ).fetchall()


@app.get("/api/v1/market/{mpn}/history", response_model=list[MarketHistoryObservation])
def market_history(
    mpn: str,
    db: Database,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
):
    return db.execute(
        """
        SELECT mpn, supplier, region, price_original, currency, price_usd, stock_qty, shops_in_stock, collected_at, pack_qty,
               price_original / pack_qty AS unit_price_original, price_usd / pack_qty AS unit_price_usd
        FROM price_stock_timeseries
        WHERE mpn = %s
        ORDER BY collected_at DESC, supplier, region, currency
        LIMIT %s
        """,
        (mpn.strip().upper(), limit),
    ).fetchall()


@app.get("/api/v1/market/{mpn}/forecast-regions", response_model=list[Region])
def forecast_regions(mpn: str, db: Database):
    rows = db.execute(
        """
        SELECT DISTINCT region FROM market_unit_observations
        WHERE mpn = %s AND collected_at <= now() AND price_usd > 0
        ORDER BY region
        """,
        (mpn.strip().upper(),),
    ).fetchall()
    return [row["region"] for row in rows]


@app.get("/api/v1/market/overview")
def market_overview(db: Database):
    return db.execute(
        """
        WITH latest AS (
            SELECT DISTINCT ON (mpn, region, supplier, currency) *
            FROM market_unit_observations WHERE collected_at <= now()
            ORDER BY mpn, region, supplier, currency, collected_at DESC
        ), rises AS (
            SELECT n.mpn, n.region, ROUND(100 * (n.price_usd / old.price_usd - 1), 1) AS change_pct
            FROM latest n
            JOIN LATERAL (
                SELECT price_usd FROM market_unit_observations p
                WHERE p.mpn = n.mpn AND p.region = n.region AND p.supplier = n.supplier
                  AND p.currency = n.currency AND p.price_usd > 0
                  AND p.collected_at >= now() - interval '7 days' AND p.collected_at < n.collected_at
                ORDER BY p.collected_at LIMIT 1
            ) old ON true
            WHERE n.price_usd > old.price_usd
        ), latest_forecast AS (
            SELECT DISTINCT ON (mpn, region) mpn, region, analysis
            FROM forecast_runs
            WHERE analysis IS NOT NULL AND issued_at >= now() - interval '7 days'
            ORDER BY mpn, region, issued_at DESC, id DESC
        ), risk AS (
            SELECT mpn, region, (analysis->>'days_to_zero')::numeric AS days_to_zero,
                   CASE lower(analysis->>'risk') WHEN 'critical' THEN 2 WHEN 'rat_cao' THEN 2 ELSE 1 END AS rank
            FROM latest_forecast
            WHERE lower(analysis->>'risk') IN ('cao', 'high', 'critical', 'rat_cao')
        )
        SELECT (SELECT COUNT(DISTINCT mpn) FROM latest) AS total,
               (SELECT to_jsonb(r) - 'rank' FROM risk r
                ORDER BY rank DESC, days_to_zero NULLS LAST, mpn, region LIMIT 1) AS highest_risk,
               (SELECT to_jsonb(r) FROM rises r ORDER BY change_pct DESC, mpn, region LIMIT 1) AS largest_rise
        """
    ).fetchone()


@app.get("/api/v1/market/{mpn}/alerts", response_model=list[StockAlert])
def market_alerts(mpn: str, db: Database):
    return db.execute(
        """
        SELECT mpn, supplier, region, currency, stock_qty, shops_in_stock, collected_at, detected_at, kind, detail
        FROM stock_alerts
        WHERE mpn = %s
        ORDER BY detected_at DESC, collected_at DESC, supplier, region, currency
        LIMIT 100
        """,
        (mpn.strip().upper(),),
    ).fetchall()
