import re
from typing import Literal

from fastapi import FastAPI
from pydantic import BaseModel, Field, HttpUrl


app = FastAPI(title="Node 4 – AI Worker", version="0.1.0")

# Recognize common compact codes such as LM2596S-ADJ and STM32F103C8T6.
MPN_PATTERN = re.compile(
    r"(?<![A-Z0-9-])[A-Z]{1,8}[0-9][A-Z0-9]{2,}(?:-[A-Z0-9]+)*(?![A-Z0-9-])"
)

SAMPLE_NEWS_CONTENT = (
    "Một nhà máy tạm dừng sản xuất, khiến lượng chip giao trong tuần giảm. "
    "Bản tin chưa đề cập giá."
)
NewsImpact = Literal["increase", "decrease", "neutral", "unknown"]


class MapMpnRequest(BaseModel):
    product_name: str = Field(
        min_length=1,
        pattern=r"\S",
        examples=["Mạch hạ áp dùng IC LM2596S-ADJ chân dán"],
    )


class MapMpnResponse(BaseModel):
    mpn: str | None
    status: Literal["matched", "uncertain"]
    candidates: list[str]


class NlpNewsRequest(BaseModel):
    title: str = Field(min_length=1, pattern=r"\S", examples=["Nhà máy chip tạm dừng sản xuất"])
    content: str = Field(min_length=1, pattern=r"\S", examples=[SAMPLE_NEWS_CONTENT])
    url: HttpUrl = Field(examples=["https://example.com/news/chip-supply"])


class NlpNewsResponse(BaseModel):
    summary_vi: str
    manufacturers: list[str]
    chip_families: list[str]
    affected_regions: list[str]
    price_impact: NewsImpact
    supply_impact: NewsImpact


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/ai/map-mpn", response_model=MapMpnResponse)
async def map_mpn(request: MapMpnRequest) -> MapMpnResponse:
    candidates = list(dict.fromkeys(MPN_PATTERN.findall(request.product_name.upper())))
    if len(candidates) == 1:
        return MapMpnResponse(mpn=candidates[0], status="matched", candidates=candidates)
    return MapMpnResponse(mpn=None, status="uncertain", candidates=candidates)


@app.post(
    "/ai/nlp-news",
    response_model=NlpNewsResponse,
    description="Bản thử nghiệm trả kết quả định sẵn cho nội dung mẫu trong Swagger.",
)
async def nlp_news(request: NlpNewsRequest) -> NlpNewsResponse:
    is_sample = request.content.strip() == SAMPLE_NEWS_CONTENT
    return NlpNewsResponse(
        summary_vi=(
            "Nhà máy tạm dừng sản xuất, làm giảm lượng chip giao trong tuần."
            if is_sample
            else "Bản thử nghiệm chưa phân tích nội dung này."
        ),
        manufacturers=[],
        chip_families=[],
        affected_regions=[],
        price_impact="unknown",
        supply_impact="decrease" if is_sample else "unknown",
    )
