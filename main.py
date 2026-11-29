import re
from typing import Literal

from fastapi import FastAPI
from pydantic import BaseModel, Field


app = FastAPI(title="Node 4 – AI Worker", version="0.1.0")

# Recognize common compact codes such as LM2596S-ADJ and STM32F103C8T6.
MPN_PATTERN = re.compile(
    r"(?<![A-Z0-9-])[A-Z]{1,8}[0-9][A-Z0-9]{2,}(?:-[A-Z0-9]+)*(?![A-Z0-9-])"
)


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


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/ai/map-mpn", response_model=MapMpnResponse)
async def map_mpn(request: MapMpnRequest) -> MapMpnResponse:
    candidates = list(dict.fromkeys(MPN_PATTERN.findall(request.product_name.upper())))
    if len(candidates) == 1:
        return MapMpnResponse(mpn=candidates[0], status="matched", candidates=candidates)
    return MapMpnResponse(mpn=None, status="uncertain", candidates=candidates)
