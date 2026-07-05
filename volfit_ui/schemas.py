"""Pydantic schemas for the volfit REST API.

These define the OpenAPI contract the TS frontend types itself against. Float arrays are
`list[float | None]` because some vols are undefined (non-two-sided or deep-ITM strikes);
NaN serializes to null and the charts render nulls as line gaps.

The calibration payload is deliberately generic: named curves, named vertical markers,
and an opaque name->value parameter dict. The engine decides what the names mean; the
frontend just renders whatever arrives.
"""

from pydantic import BaseModel

Floats = list[float | None]


class FitRequest(BaseModel):
    root: str
    exp: str   # YYYYMMDD
    date: str  # YYYYMMDD
    time: str  # HH:MM or HH:MM:SS
    calibrate: bool = True


class QueryOut(BaseModel):
    root: str
    expiration: str
    date: str
    time: str


class ForwardOut(BaseModel):
    bid: float
    mid: float
    ask: float
    discount: float
    discountBid: float
    discountAsk: float
    nDays: int


class DfwdOut(BaseModel):
    strikes: Floats
    cpAsk: Floats
    cpBid: Floats
    fwdBid: float
    fwdMid: float
    fwdAsk: float
    discount: float
    refStrikes: dict[str, float] | None  # named strike guides drawn as vertical lines


class VolsOut(BaseModel):
    strikes: Floats
    logMoneyness: Floats
    callBidVol: Floats
    callAskVol: Floats
    callMidVol: Floats
    putBidVol: Floats
    putAskVol: Floats
    putMidVol: Floats


class QuoteRow(BaseModel):
    strike: float
    callBid: float | None
    callAsk: float | None
    putBid: float | None
    putAsk: float | None


class BoundsOut(BaseModel):
    lo: float
    hi: float


class CalibrationOut(BaseModel):
    success: bool
    logStrikes: Floats
    curves: dict[str, Floats]   # named fitted curves, drawn in order; the LAST one is primary
    bestAsk: Floats             # cleaned ask composite the fit should sit inside
    bestBid: Floats             # cleaned bid composite
    markers: dict[str, float]   # named x-positions drawn as vertical guides
    bounds: BoundsOut           # fitted x-range (log-moneyness)


class FitResponse(BaseModel):
    query: QueryOut
    spot: float | None = None  # underlying spot when the engine has one; None otherwise
    forward: ForwardOut
    dfwd: DfwdOut
    vols: VolsOut
    quotes: list[QuoteRow]
    calibration: CalibrationOut | None


class ExpirationsResponse(BaseModel):
    root: str
    expirations: list[str]


class RootsResponse(BaseModel):
    roots: list[str]
