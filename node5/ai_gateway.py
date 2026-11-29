import os
from typing import Literal, TypeVar

import httpx
from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field, HttpUrl


router = APIRouter(tags=["AI Gateway"])
WorkerResult = TypeVar("WorkerResult", bound=BaseModel)
NewsImpact = Literal["increase", "decrease", "neutral", "unknown"]
SAMPLE_NEWS_CONTENT = (
    "Một nhà máy tạm dừng sản xuất, khiến lượng chip giao trong tuần giảm. "
    "Bản tin chưa đề cập giá."
)


class MapMpnRequest(BaseModel):
    product_name: str = Field(min_length=1, pattern=r"\S")


class MapMpnResponse(BaseModel):
    mpn: str | None
    status: Literal["matched", "uncertain"]
    candidates: list[str]


class NlpNewsRequest(BaseModel):
    title: str = Field(min_length=1, pattern=r"\S", examples=["Nhà máy chip tạm dừng sản xuất"])
    content: str = Field(min_length=1, pattern=r"\S", examples=[SAMPLE_NEWS_CONTENT])
    url: HttpUrl = Field(examples=["https://example.com/news/chip-supply"])


class NlpNewsResponse(BaseModel):
    summary_vi: str = Field(min_length=1, pattern=r"\S")
    manufacturers: list[str]
    chip_families: list[str]
    affected_regions: list[str]
    price_impact: NewsImpact
    supply_impact: NewsImpact


@router.post("/ai/map-mpn", response_model=MapMpnResponse)
async def map_mpn(request: MapMpnRequest, response: Response) -> MapMpnResponse:
    return await forward_to_worker("/ai/map-mpn", request, response, MapMpnResponse, 5)


@router.post("/ai/nlp-news", response_model=NlpNewsResponse)
async def nlp_news(request: NlpNewsRequest, response: Response) -> NlpNewsResponse:
    return await forward_to_worker("/ai/nlp-news", request, response, NlpNewsResponse, 130)


async def forward_to_worker(
    path: str,
    request: BaseModel,
    response: Response,
    response_model: type[WorkerResult],
    timeout: float,
) -> WorkerResult:
    async with httpx.AsyncClient(timeout=httpx.Timeout(timeout, connect=2)) as client:
        for worker, setting in (("P4", "P4_WORKER_URL"), ("P3", "P3_WORKER_URL")):
            base_url = os.getenv(setting, "").strip().rstrip("/")
            if not base_url:
                continue
            try:
                upstream = await client.post(
                    f"{base_url}{path}", json=request.model_dump(mode="json")
                )
                upstream.raise_for_status()
                result = response_model.model_validate(upstream.json())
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
