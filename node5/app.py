import asyncio
import os
from contextlib import asynccontextmanager, suppress
from datetime import datetime, timezone
from decimal import Decimal
from typing import Annotated, Literal

import psycopg
from fastapi import Depends, FastAPI, HTTPException, Query, Response
from starlette.concurrency import run_in_threadpool
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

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
Price = Annotated[Decimal, Field(ge=0, allow_inf_nan=False)]


class MarketObservation(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    mpn: str = Field(min_length=1, max_length=128, examples=["LM2596S-ADJ"])
    supplier: str = Field(min_length=1, max_length=128, examples=["Demo US"])
    region: Region = Field(examples=["US"])
    price_original: Price = Field(examples=["1.25"])
    currency: str = Field(pattern=r"^[A-Z]{3}$", examples=["USD"])
    price_usd: Price = Field(examples=["1.25"])
    stock_qty: int = Field(ge=0, le=2147483647, examples=[120])
    collected_at: AwareDatetime = Field(examples=["2026-11-29T09:00:00Z"])


class StockAlert(BaseModel):
    mpn: str
    supplier: str
    region: Region
    currency: str
    stock_qty: int
    collected_at: AwareDatetime
    detected_at: AwareDatetime


class MarketComponent(BaseModel):
    mpn: str
    observation_count: int
    regions: list[Region]
    last_collected_at: AwareDatetime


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
    await run_in_threadpool(save_forecast, db, result, response.headers["X-AI-Worker"])
    return result


def save_forecast(db: Database, result: ForecastResponse, worker: str) -> None:
    db.execute(
        """
        INSERT INTO forecast_runs (mpn, region, horizon_days, issued_at, worker, points)
        VALUES (%s, %s, %s, %s, %s, %s)
        """,
        (
            result.mpn, result.region, result.horizon_days, result.issued_at, worker,
            Jsonb([point.model_dump(mode="json") for point in result.points]),
        ),
    )
    db.commit()


@app.get("/api/v1/market/{mpn}/forecasts", response_model=list[SavedForecast])
def saved_forecasts(mpn: str, region: Region, horizon_days: int, db: Database):
    if horizon_days not in (7, 14, 30):
        raise HTTPException(422, detail="Kỳ dự báo phải là 7, 14 hoặc 30 ngày.")
    return db.execute(
        """
        SELECT id, mpn, region, horizon_days, issued_at, worker, points, false AS is_mock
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
        SELECT mpn, supplier, region, price_original, currency, price_usd, stock_qty, collected_at
        FROM price_stock_timeseries
        WHERE mpn = %s AND region = %s AND price_usd > 0 AND collected_at <= now()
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
    db.execute("SELECT 1 FROM price_stock_timeseries LIMIT 1")
    return {"status": "ok", "database": "ok"}


@app.post("/api/v1/ingest/market", response_model=MarketObservation)
def ingest_market(observation: MarketObservation, db: Database):
    values = observation.model_dump()
    values["mpn"] = observation.mpn.upper()
    row = db.execute(
        """
        INSERT INTO price_stock_timeseries
            (mpn, supplier, region, price_original, currency, price_usd, stock_qty, collected_at)
        VALUES (%(mpn)s, %(supplier)s, %(region)s, %(price_original)s,
                %(currency)s, %(price_usd)s, %(stock_qty)s, %(collected_at)s)
        ON CONFLICT (mpn, collected_at, supplier, region, currency) DO UPDATE
        SET price_original = EXCLUDED.price_original,
            price_usd = EXCLUDED.price_usd,
            stock_qty = EXCLUDED.stock_qty
        RETURNING mpn, supplier, region, price_original, currency, price_usd, stock_qty, collected_at
        """,
        values,
    ).fetchone()
    if values["mpn"] == "LM2596S-ADJ" and observation.region == "VN" and observation.stock_qty < 10:
        db.execute(
            """
            INSERT INTO stock_alerts (mpn, supplier, region, currency, collected_at, stock_qty)
            VALUES (%(mpn)s, %(supplier)s, %(region)s, %(currency)s, %(collected_at)s, %(stock_qty)s)
            ON CONFLICT DO NOTHING
            """,
            values,
        )
    db.commit()
    return row


@app.get("/api/v1/market/components", response_model=list[MarketComponent])
def market_components(db: Database):
    return db.execute(
        """
        SELECT mpn, COUNT(*) AS observation_count,
               ARRAY_AGG(DISTINCT region ORDER BY region) AS regions,
               MAX(collected_at) AS last_collected_at
        FROM price_stock_timeseries
        GROUP BY mpn
        ORDER BY last_collected_at DESC, mpn
        """
    ).fetchall()


@app.get("/api/v1/market/{mpn}/history", response_model=list[MarketObservation])
def market_history(
    mpn: str,
    db: Database,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
):
    return db.execute(
        """
        SELECT mpn, supplier, region, price_original, currency, price_usd, stock_qty, collected_at
        FROM price_stock_timeseries
        WHERE mpn = %s
        ORDER BY collected_at DESC, supplier, region, currency
        LIMIT %s
        """,
        (mpn.strip().upper(), limit),
    ).fetchall()


@app.get("/api/v1/market/{mpn}/alerts", response_model=list[StockAlert])
def market_alerts(mpn: str, db: Database):
    return db.execute(
        """
        SELECT mpn, supplier, region, currency, stock_qty, collected_at, detected_at
        FROM stock_alerts
        WHERE mpn = %s
        ORDER BY detected_at DESC, collected_at DESC, supplier, region, currency
        LIMIT 100
        """,
        (mpn.strip().upper(),),
    ).fetchall()
