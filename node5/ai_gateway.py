import os
from datetime import date, datetime, timezone
from decimal import Decimal
from statistics import median
from typing import Literal, TypeVar

import httpx
from fastapi import APIRouter, HTTPException, Response
from pydantic import AwareDatetime, BaseModel, Field, HttpUrl


router = APIRouter(tags=["AI Gateway"])
WorkerResult = TypeVar("WorkerResult", bound=BaseModel)
P4_FIRST = (("P4", "P4_WORKER_URL"), ("P3", "P3_WORKER_URL"))
NewsImpact = Literal["increase", "decrease", "neutral", "unknown"]
P4_NEWS_IMPACTS: dict[str, NewsImpact] = {
    "tang": "increase",
    "giam": "decrease",
    "trung_tinh": "neutral",
    "khong_ro": "unknown",
}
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


class ForecastRequest(BaseModel):
    mpn: str = Field(min_length=1, max_length=128, pattern=r"\S", examples=["LM2596S-ADJ"])
    region: Literal["US", "EU", "CN", "JP", "VN"] = Field(examples=["VN"])
    horizon_days: Literal[7, 14, 30] = Field(examples=[7])


class ForecastPoint(BaseModel):
    date: date
    price_usd: Decimal = Field(ge=0, allow_inf_nan=False)


class ForecastAnalysis(BaseModel):
    risk: str | None = None
    days_to_zero: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    price_change_pct: float | None = Field(default=None, allow_inf_nan=False)
    alternative_region: str | None = None


def suggested_region(data: dict, region: str, assessment: dict | None = None) -> str | None:
    explicit = data.get("khu_vuc_nhap_thay_the") or (assessment or {}).get("khu_vuc_nhap_thay_the")
    if isinstance(explicit, str) and explicit.strip():
        return explicit.strip()
    for recommendation in data.get("sourcing_recommendations") or []:
        if not isinstance(recommendation, dict):
            continue
        source = recommendation.get("from_region")
        target = recommendation.get("to_region") or recommendation.get("recommended_region") or recommendation.get("region")
        if (not source or source == region) and isinstance(target, str) and target != region:
            return target
    return None


class ForecastResponse(ForecastRequest):
    is_mock: bool
    points: list[ForecastPoint] = Field(min_length=1)
    issued_at: AwareDatetime | None = None
    analysis: ForecastAnalysis | None = None


@router.post("/ai/map-mpn", response_model=MapMpnResponse)
@router.post("/api/v1/ai/map-mpn", response_model=MapMpnResponse)
async def map_mpn(request: MapMpnRequest, response: Response) -> MapMpnResponse:
    return await forward_to_worker("/ai/map-mpn", request, response, MapMpnResponse, 5)


@router.post("/ai/nlp-news", response_model=NlpNewsResponse)
async def nlp_news(request: NlpNewsRequest, response: Response) -> NlpNewsResponse:
    return await forward_to_worker("/ai/nlp-news", request, response, NlpNewsResponse, 130)


async def forecast(
    request: ForecastRequest, response: Response, observations: list[dict] | None = None
) -> ForecastResponse:
    return await forward_to_worker(
        "/ai/forecast", request, response, ForecastResponse, 30,
        workers=P4_FIRST[::-1], observations=observations,
    )


async def forward_to_worker(
    path: str,
    request: BaseModel,
    response: Response,
    response_model: type[WorkerResult],
    timeout: float,
    *,
    workers: tuple[tuple[str, str], ...] = P4_FIRST,
    observations: list[dict] | None = None,
) -> WorkerResult:
    async with httpx.AsyncClient(timeout=httpx.Timeout(timeout, connect=2)) as client:
        for worker, setting in workers:
            p3_analyze = worker == "P3" and observations is not None
            p4_forecast = path == "/ai/forecast" and worker == "P4"
            p4_history = p4_forecast and os.getenv("P4_FORECAST_HISTORY") == "true"
            if p4_forecast:
                if os.getenv("P4_FORECAST_ENABLED", "true").lower() == "false":
                    continue
                if p4_history and observations is None:
                    continue
            base_url = os.getenv("P3_FORECAST_URL" if p3_analyze else setting, "").strip().rstrip("/")
            if not base_url:
                continue
            api_key = os.getenv("P4_WORKER_API_KEY", "").strip() if worker == "P4" else ""
            if p3_analyze:
                api_key = os.getenv("P3_FORECAST_API_KEY", "").strip()
            headers = {"X-API-Key": api_key} if api_key else {}
            worker_timeout = 15 if worker == "P4" and path == "/ai/nlp-news" else timeout
            payload = request.model_dump(mode="json")
            upstream_path = path
            if p3_analyze:
                upstream_path = "/api/v1/forecast/analyze"
                payload = {
                    "mpn": payload["mpn"],
                    "horizon_days": payload["horizon_days"],
                    "target_regions": [payload["region"]],
                    "observations": observations,
                    "use_llm": False,
                }
            if p4_history and observations is not None:
                payload["history"] = build_p4_history(observations)
            if worker == "P4" and isinstance(request, MapMpnRequest):
                field = os.getenv("P4_MPN_REQUEST_FIELD", "product_name")
                payload = {field: request.product_name}
            try:
                upstream = await client.post(
                    f"{base_url}{upstream_path}",
                    json=payload,
                    headers=headers,
                    timeout=httpx.Timeout(worker_timeout, connect=2),
                )
                upstream.raise_for_status()
                data = upstream.json()
                if p3_analyze:
                    data = normalize_p3_forecast(data, payload["target_regions"][0])
                if p4_history and isinstance(data, dict) and "forecast" in data:
                    stockout = data.get("stockout") or {}
                    data = {**data, "points": data["forecast"], "is_mock": False, "analysis": {
                        "risk": stockout.get("risk"),
                        "days_to_zero": stockout.get("days_to_zero"),
                        "price_change_pct": data.get("price_change_pct"),
                        "alternative_region": suggested_region(data, str(data.get("region", ""))),
                    }}
                if worker == "P4" and isinstance(request, MapMpnRequest) and isinstance(data, dict):
                    data.setdefault("status", "matched" if data.get("mpn") else "uncertain")
                if worker == "P4" and isinstance(request, NlpNewsRequest) and isinstance(data, dict):
                    if "regions" in data:
                        data.setdefault("affected_regions", data["regions"])
                    for source, target in (("impact_price", "price_impact"), ("impact_supply", "supply_impact")):
                        value = data.get(source)
                        if isinstance(value, str):
                            data.setdefault(target, P4_NEWS_IMPACTS.get(value, "unknown"))
                result = response_model.model_validate(data)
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


def build_p4_history(observations: list[dict]) -> list[dict]:
    daily: dict[str, dict[str, tuple[datetime, dict]]] = {}
    for observation in observations:
        timestamp = datetime.fromisoformat(observation["collected_at"]).astimezone(timezone.utc)
        suppliers = daily.setdefault(timestamp.date().isoformat(), {})
        supplier = observation["supplier"]
        previous = suppliers.get(supplier)
        if previous is None or timestamp > previous[0]:
            suppliers[supplier] = (timestamp, observation)

    return [
        {
            "date": day,
            "price_usd": median(row["price_usd"] for _, row in suppliers.values()),
            "stock_qty": sum(row["stock_qty"] for _, row in suppliers.values()),
        }
        for day, suppliers in sorted(daily.items())
    ]


def normalize_p3_forecast(data: dict, region: str) -> dict:
    try:
        assessment = next(
            item for item in data["regional_assessments"] if item["region"] == region
        )
        return {
            "mpn": data["mpn"],
            "region": region,
            "horizon_days": data["horizon_days"],
            "is_mock": False,
            "analysis": {
                "risk": assessment.get("severity"),
                "days_to_zero": assessment.get("days_of_supply_est"),
                "price_change_pct": assessment.get("expected_price_change_pct"),
                "alternative_region": suggested_region(data, region, assessment),
            },
            "points": [
                {"date": point["date"], "price_usd": point["predicted_price_usd"]}
                for point in assessment["forecast_series"]
            ],
        }
    except (KeyError, TypeError, StopIteration) as exc:
        raise ValueError("Unexpected P3 forecast response") from exc
