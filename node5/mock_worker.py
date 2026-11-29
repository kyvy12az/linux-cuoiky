import re

from fastapi import FastAPI

from ai_gateway import MapMpnRequest, MapMpnResponse


app = FastAPI(title="Mock MPN worker")
MPN_PATTERN = re.compile(
    r"(?<![A-Z0-9-])[A-Z]{1,8}[0-9][A-Z0-9]{2,}(?:-[A-Z0-9]+)*(?![A-Z0-9-])"
)


@app.post("/ai/map-mpn", response_model=MapMpnResponse)
def map_mpn(request: MapMpnRequest) -> MapMpnResponse:
    candidates = list(dict.fromkeys(MPN_PATTERN.findall(request.product_name.upper())))
    if len(candidates) == 1:
        return MapMpnResponse(mpn=candidates[0], status="matched", candidates=candidates)
    return MapMpnResponse(mpn=None, status="uncertain", candidates=candidates)
