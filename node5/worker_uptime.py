import asyncio
import logging
import os
from datetime import datetime, timezone

import httpx
import psycopg


logger = logging.getLogger(__name__)
SAMPLE_INTERVAL = 15

UPDATE_UPTIME = """
    WITH recorded AS (
    INSERT INTO ai_worker_uptime (worker, healthy, checked_at, last_seen_at, session_started_at)
    VALUES (%(worker)s, %(healthy)s, %(at)s,
            CASE WHEN %(healthy)s THEN %(at)s ELSE NULL END,
            CASE WHEN %(healthy)s THEN %(at)s ELSE NULL END)
    ON CONFLICT (worker) DO UPDATE SET
        total_seconds = ai_worker_uptime.total_seconds + CASE
            WHEN ai_worker_uptime.healthy AND EXCLUDED.healthy
                 AND EXCLUDED.checked_at - ai_worker_uptime.checked_at <= interval '30 seconds'
            THEN EXTRACT(EPOCH FROM EXCLUDED.checked_at - ai_worker_uptime.checked_at)
            ELSE 0 END,
        session_seconds = CASE
            WHEN ai_worker_uptime.healthy AND EXCLUDED.healthy
                 AND EXCLUDED.checked_at - ai_worker_uptime.checked_at <= interval '30 seconds'
            THEN ai_worker_uptime.session_seconds
                 + EXTRACT(EPOCH FROM EXCLUDED.checked_at - ai_worker_uptime.checked_at)
            ELSE 0 END,
        healthy = EXCLUDED.healthy,
        checked_at = EXCLUDED.checked_at,
        session_started_at = CASE
            WHEN ai_worker_uptime.healthy AND EXCLUDED.healthy
                 AND EXCLUDED.checked_at - ai_worker_uptime.checked_at <= interval '30 seconds'
            THEN COALESCE(ai_worker_uptime.session_started_at, EXCLUDED.session_started_at)
            ELSE EXCLUDED.session_started_at END,
        last_seen_at = COALESCE(EXCLUDED.last_seen_at, ai_worker_uptime.last_seen_at)
    WHERE EXCLUDED.checked_at > ai_worker_uptime.checked_at
    RETURNING worker, session_started_at, last_seen_at
    )
    INSERT INTO ai_worker_sessions (worker, started_at, last_seen_at)
    SELECT worker, session_started_at, last_seen_at
    FROM recorded
    WHERE session_started_at IS NOT NULL
    ON CONFLICT (worker, started_at) DO UPDATE
        SET last_seen_at = GREATEST(ai_worker_sessions.last_seen_at, EXCLUDED.last_seen_at)
"""


def worker_endpoints() -> dict[str, str]:
    endpoints = {"P5": "http://127.0.0.1:8000/health"}
    for worker, setting, path in (
        ("P1", "P1_EXPORTER_URL", "/metrics"),
        ("P2", "P2_EXPORTER_URL", "/metrics"),
        ("P3", "P3_FORECAST_URL", "/health"),
        ("P4", "P4_WORKER_URL", "/health"),
    ):
        url = os.getenv(setting, "").strip().rstrip("/")
        if url and not (worker == "P4" and url == "http://mock-p4:8000"):
            endpoints[worker] = f"{url}{path}"
    return endpoints


async def monitor_worker_uptime() -> None:
    urls = worker_endpoints()
    if not urls:
        return

    async with httpx.AsyncClient(timeout=3) as client:
        async def probe(worker: str, url: str) -> dict:
            try:
                async with client.stream("GET", url) as result:
                    healthy = result.status_code == 200
            except (httpx.RequestError, httpx.InvalidURL):
                healthy = False
            return {"worker": worker, "healthy": healthy, "at": datetime.now(timezone.utc)}

        while True:
            samples = await asyncio.gather(*(probe(worker, url) for worker, url in urls.items()))
            try:
                async with await psycopg.AsyncConnection.connect(
                    host="db", dbname="market", user="market", connect_timeout=3
                ) as db:
                    for sample in samples:
                        await db.execute(UPDATE_UPTIME, sample)
            except psycopg.Error:
                logger.warning("Could not persist AI worker health samples.", exc_info=True)
            await asyncio.sleep(SAMPLE_INTERVAL)
