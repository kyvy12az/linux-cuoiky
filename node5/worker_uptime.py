import asyncio
import logging
import os
from datetime import datetime, timezone

import httpx
import psycopg


logger = logging.getLogger(__name__)
SAMPLE_INTERVAL = 15

UPDATE_UPTIME = """
    INSERT INTO ai_worker_uptime (worker, healthy, checked_at, last_seen_at)
    VALUES (%(worker)s, %(healthy)s, %(at)s,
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
        last_seen_at = COALESCE(EXCLUDED.last_seen_at, ai_worker_uptime.last_seen_at)
    WHERE EXCLUDED.checked_at > ai_worker_uptime.checked_at
"""


def worker_endpoints() -> dict[str, str]:
    urls = {"P3": os.getenv("P3_FORECAST_URL", "")}
    p4_url = os.getenv("P4_WORKER_URL", "")
    if p4_url and "mock-p4" not in p4_url:
        urls["P4"] = p4_url
    return {worker: url.strip().rstrip("/") for worker, url in urls.items() if url.strip()}


async def monitor_worker_uptime() -> None:
    urls = worker_endpoints()
    if not urls:
        return

    async with httpx.AsyncClient(timeout=3) as client:
        async def probe(worker: str, url: str) -> dict:
            try:
                result = await client.get(f"{url}/health")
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
