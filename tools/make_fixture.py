"""Generate volfit_ui/demo_fixture.json — the demo engine's canned FitResponse.

Everything here is synthetic and generated from scratch: a textbook Black-76 pricer on a
made-up smile, fabricated spreads, deterministic sin-based jitter, placeholder marker
names. No market data of any kind. Rerun after schema changes:

    python tools/make_fixture.py
"""

import json
import math
from pathlib import Path

SPOT = 100.0
DISCOUNT = 0.9950
N_DAYS = 21
FWD_MID = 100.45
FWD_BID, FWD_ASK = 100.30, 100.60
STRIKES = [70.0 + step for step in range(61)]

# Annualised-% -> Black total vol at N_DAYS (the same sqrt(252/n)*100 scaling the UI expects).
VOL_SCALE = math.sqrt(252.0 / N_DAYS) * 100.0


def smile_pct(x: float) -> float:
    """Made-up smile in annualised %: convex, mildly skewed, softly clamped wings."""
    v = 19.5 + 55.0 * x * x - 8.0 * x + 30.0 * x * x * x
    return max(v, 8.0)


def norm_cdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def black76(forward: float, strike: float, total_vol: float, q: int) -> float:
    """Undiscounted Black-76 price, q=+1 call / -1 put."""
    if total_vol <= 0:
        return max(q * (forward - strike), 0.0)
    d1 = math.log(forward / strike) / total_vol + 0.5 * total_vol
    d2 = d1 - total_vol
    return q * (forward * norm_cdf(q * d1) - strike * norm_cdf(q * d2))


def vega(forward: float, strike: float, total_vol: float) -> float:
    d1 = math.log(forward / strike) / total_vol + 0.5 * total_vol
    return forward * math.exp(-0.5 * d1 * d1) / math.sqrt(2.0 * math.pi)


def jitter(seed: float, scale: float) -> float:
    """Deterministic noise in [-scale, scale]."""
    return scale * math.sin(seed * 12.9898 + 78.233)


def round_tick(value: float, tick: float = 0.05) -> float:
    return round(round(value / tick) * tick, 2)


def build() -> dict:
    quotes = []
    log_m, call_bid_v, call_ask_v, call_mid_v = [], [], [], []
    put_bid_v, put_ask_v, put_mid_v = [], [], []
    cp_ask, cp_bid = [], []

    for strike in STRIKES:
        x = math.log(strike / FWD_MID)
        log_m.append(x)
        vol_pct = smile_pct(x) + jitter(strike, 0.15)
        total_vol = vol_pct / VOL_SCALE

        call = DISCOUNT * black76(FWD_MID, strike, total_vol, +1)
        put = DISCOUNT * black76(FWD_MID, strike, total_vol, -1)
        half = 0.04 + 0.006 * (call + put) / 2.0 + abs(jitter(strike * 2.0, 0.02))

        quotes.append({
            "strike": strike,
            "callBid": round_tick(max(call - half, 0.0)),
            "callAsk": round_tick(call + half),
            "putBid": round_tick(max(put - half, 0.0)),
            "putAsk": round_tick(put + half),
        })

        # Quote spread -> vol spread through vega (both sides), annualised %.
        v = vega(FWD_MID, strike, total_vol)
        dvol_pct = (half / (DISCOUNT * v)) * VOL_SCALE if v > 1e-8 else None

        def side(mid_pct: float, delta: float | None, sign: int) -> float | None:
            if delta is None or delta > 25.0:
                return None  # no informative quote (mirrors deep-ITM gaps)
            return round(mid_pct + sign * delta, 3)

        # Deep-ITM sides carry no time value -> None, like the real pipeline's NaN gaps.
        call_itm = x < -0.16
        put_itm = x > 0.16
        call_bid_v.append(None if call_itm else side(vol_pct, dvol_pct, -1))
        call_ask_v.append(None if call_itm else side(vol_pct, dvol_pct, +1))
        call_mid_v.append(None if call_itm else round(vol_pct, 3))
        put_bid_v.append(None if put_itm else side(vol_pct, dvol_pct, -1))
        put_ask_v.append(None if put_itm else side(vol_pct, dvol_pct, +1))
        put_mid_v.append(None if put_itm else round(vol_pct, 3))

        cp_mid = DISCOUNT * (FWD_MID - strike)
        half_cp = 0.06 + abs(jitter(strike * 3.0, 0.03))
        cp_ask.append(round(cp_mid + half_cp, 4))
        cp_bid.append(round(cp_mid - half_cp, 4))

    n_curve = 501
    lo, hi = -0.32, 0.32
    curve_x = [lo + (hi - lo) * index / (n_curve - 1) for index in range(n_curve)]
    final = [round(smile_pct(x), 4) for x in curve_x]
    smooth = [round(max(19.5 + 55.0 * x * x - 8.0 * x, 8.0), 4) for x in curve_x]  # no wing term
    best_ask = [round(v + 0.35 + 1.2 * abs(x), 4) for v, x in zip(final, curve_x)]
    best_bid = [round(v - 0.35 - 1.2 * abs(x), 4) for v, x in zip(final, curve_x)]

    return {
        "query": {"root": "DEMO", "expiration": "20260731", "date": "20260710", "time": "14:15:00"},
        "spot": SPOT,
        "forward": {
            "bid": FWD_BID, "mid": FWD_MID, "ask": FWD_ASK,
            "discount": DISCOUNT, "discountBid": DISCOUNT - 0.0004, "discountAsk": DISCOUNT + 0.0004,
            "nDays": N_DAYS,
        },
        "dfwd": {
            "strikes": STRIKES, "cpAsk": cp_ask, "cpBid": cp_bid,
            "fwdBid": FWD_BID, "fwdMid": FWD_MID, "fwdAsk": FWD_ASK, "discount": DISCOUNT,
            "refStrikes": {"a0": 84.0, "a1": 116.0, "b0": 82.0, "b1": 118.0},
        },
        "vols": {
            "strikes": STRIKES, "logMoneyness": [round(x, 6) for x in log_m],
            "callBidVol": call_bid_v, "callAskVol": call_ask_v, "callMidVol": call_mid_v,
            "putBidVol": put_bid_v, "putAskVol": put_ask_v, "putMidVol": put_mid_v,
        },
        "quotes": quotes,
        "calibration": {
            "success": True,
            "logStrikes": [round(x, 6) for x in curve_x],
            "curves": {"smooth": smooth, "final": final},
            "bestAsk": best_ask, "bestBid": best_bid,
            "markers": {"m1": -0.24, "m2": -0.12, "m3": -0.04, "m4": 0.04, "m5": 0.12, "m6": 0.24},
            "bounds": {"lo": -0.26, "hi": 0.28},
        },
    }


if __name__ == "__main__":
    out_path = Path(__file__).resolve().parent.parent / "volfit_ui" / "demo_fixture.json"
    out_path.write_text(json.dumps(build(), indent=1) + "\n", encoding="utf-8")
    print(f"wrote {out_path}")
