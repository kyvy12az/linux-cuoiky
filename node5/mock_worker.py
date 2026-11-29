import re
from datetime import datetime, timedelta, timezone
from decimal import Decimal

from fastapi import FastAPI

from ai_gateway import (
    SAMPLE_NEWS_CONTENT,
    ForecastPoint,
    ForecastRequest,
    ForecastResponse,
    MapMpnRequest,
    MapMpnResponse,
    NlpNewsRequest,
    NlpNewsResponse,
)


app = FastAPI(title="Mock AI worker")
MPN_PATTERN = re.compile(
    r"(?<![A-Z0-9-])[A-Z]{1,8}[0-9][A-Z0-9]{2,}(?:-[A-Z0-9]+)*(?![A-Z0-9-])"
)


@app.post("/ai/map-mpn", response_model=MapMpnResponse)
def map_mpn(request: MapMpnRequest) -> MapMpnResponse:
    candidates = list(dict.fromkeys(MPN_PATTERN.findall(request.product_name.upper())))
    if len(candidates) == 1:
        return MapMpnResponse(mpn=candidates[0], status="matched", candidates=candidates)
    return MapMpnResponse(mpn=None, status="uncertain", candidates=candidates)


@app.post("/ai/nlp-news", response_model=NlpNewsResponse)
def nlp_news(request: NlpNewsRequest) -> NlpNewsResponse:
    is_sample = request.content.strip() == SAMPLE_NEWS_CONTENT
    return NlpNewsResponse(
        summary_vi=(
            "Nhà máy tạm dừng sản xuất, làm giảm lượng chip giao trong tuần."
            if is_sample
            else "Worker mô phỏng chưa phân tích bản tin này."
        ),
        manufacturers=[],
        chip_families=[],
        affected_regions=[],
        price_impact="unknown",
        supply_impact="decrease" if is_sample else "unknown",
    )


@app.post("/ai/forecast", response_model=ForecastResponse)
def forecast(request: ForecastRequest) -> ForecastResponse:
    today = datetime.now(timezone.utc).date()
    return ForecastResponse(
        mpn=request.mpn.strip().upper(),
        region=request.region,
        horizon_days=request.horizon_days,
        is_mock=True,
        points=[
            ForecastPoint(
                date=today + timedelta(days=day),
                price_usd=Decimal("1.25") + Decimal("0.01") * day,
            )
            for day in range(1, request.horizon_days + 1)
        ],
    )
