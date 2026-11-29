import os
from typing import Literal

import httpx
from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field


router = APIRouter(tags=["AI Gateway"])


class MapMpnRequest(BaseModel):
    product_name: str = Field(min_length=1, pattern=r"\S")


class MapMpnResponse(BaseModel):
    mpn: str | None
    status: Literal["matched", "uncertain"]
    candidates: list[str]


@router.post("/ai/map-mpn", response_model=MapMpnResponse)
async def map_mpn(request: MapMpnRequest, response: Response) -> MapMpnResponse:
    async with httpx.AsyncClient(timeout=httpx.Timeout(5, connect=2)) as client:
        for worker, setting in (("P4", "P4_WORKER_URL"), ("P3", "P3_WORKER_URL")):
            base_url = os.getenv(setting, "").strip().rstrip("/")
            if not base_url:
                continue
            try:
                upstream = await client.post(
                    f"{base_url}/ai/map-mpn", json=request.model_dump()
                )
                upstream.raise_for_status()
                result = MapMpnResponse.model_validate(upstream.json())
            except httpx.HTTPStatusError as exc:
                status = exc.response.status_code
                if status in (408, 429) or status >= 500:
                    continue
                if 400 <= status < 500:
                    raise HTTPException(status, detail="AI worker rejected the request") from exc
                continue
            except (httpx.RequestError, httpx.InvalidURL, ValueError):
                continue
            response.headers["X-AI-Worker"] = worker
            return result

    raise HTTPException(503, detail="No AI worker is available")
