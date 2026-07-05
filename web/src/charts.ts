// Plotly renderers for the three figures. The API already delivers the data; here we only
// shape it into traces + layout. Calibration payloads are generic — named curves, named
// vertical markers, an x-range — so nothing here assumes a particular model.
import { newPlot } from "plotly.js-dist-min";
import type { Calibration, Dfwd, Floats, Vols } from "./api";

const PLOT_CONFIG = { responsive: true, displaylogo: false };

// Colour cycle for named vertical markers and secondary curves.
const PALETTE = ["magenta", "darkblue", "blue", "red", "green", "olive", "grey", "indigo"];

type VLine = { x: number; color: string; dash: string; width: number };

function vlineShapes(lines: VLine[]): Record<string, unknown>[] {
  return lines.map((line) => ({
    type: "line", xref: "x", yref: "paper", x0: line.x, x1: line.x, y0: 0, y1: 1,
    line: { color: line.color, dash: line.dash, width: line.width },
  }));
}

function hline(y: number, color: string, width = 1): Record<string, unknown> {
  return {
    type: "line", xref: "paper", yref: "y", x0: 0, x1: 1, y0: y, y1: y,
    line: { color, width },
  };
}

/** Robust [lo, hi] over finite values via the [pLo, pHi] percentiles, with fractional padding. */
function robustRange(values: Floats, pLo: number, pHi: number, padFrac: number): [number, number] | null {
  const finite = values.filter((v): v is number => v !== null && Number.isFinite(v)).sort((a, b) => a - b);
  if (finite.length === 0) return null;
  const at = (pct: number) => finite[Math.min(finite.length - 1, Math.max(0, Math.round((pct / 100) * (finite.length - 1))))];
  const lo = at(pLo);
  const hi = at(pHi);
  const pad = (hi - lo) * padFrac + 1e-6;
  return [lo - pad, hi + pad];
}

/** Elementwise a[i] - b[i], propagating null. */
function subtract(a: Floats, b: Floats): Floats {
  return a.map((value, index) => {
    const other = b[index];
    return value === null || other === null ? null : value - other;
  });
}

/** The primary fitted curve: by convention the LAST entry in `curves`. */
function primaryCurve(calibration: Calibration): Floats {
  const keys = Object.keys(calibration.curves);
  return keys.length ? calibration.curves[keys[keys.length - 1]] : [];
}

/** dFwd figure: per-strike parity forward (C-P) centered on (Fwd-K)*Disc vs the fitted band. */
export function renderDfwd(container: HTMLElement, dfwd: Dfwd, windowLogm = 0.12): void {
  const { fwdMid, fwdAsk, fwdBid, discount } = dfwd;

  // Window strikes to |log(K/Fwd)| <= windowLogm to keep the near-money band readable.
  const inWindow = dfwd.strikes.map(
    (strike) => strike !== null && Math.abs(Math.log(strike / fwdMid)) <= windowLogm,
  );
  const anyWindow = inWindow.some(Boolean);
  const keep = (index: number) => (anyWindow ? inWindow[index] : true);

  const strikesW: number[] = [];
  const dataAsk: Floats = [];
  const dataBid: Floats = [];
  dfwd.strikes.forEach((strike, index) => {
    if (strike === null || !keep(index)) return;
    const reference = (fwdMid - strike) * discount;
    strikesW.push(strike);
    const ask = dfwd.cpAsk[index];
    const bid = dfwd.cpBid[index];
    dataAsk.push(ask === null ? null : ask - reference);
    dataBid.push(bid === null ? null : bid - reference);
  });

  const lineAsk = (fwdAsk - fwdMid) * discount; // lower envelope of ask scatter
  const lineBid = (fwdBid - fwdMid) * discount; // upper envelope of bid scatter

  const traces: Record<string, unknown>[] = [
    { x: strikesW, y: dataAsk, mode: "markers", type: "scatter", name: "FwdAskData",
      marker: { symbol: "triangle-down", size: 6, color: "#1f77b4" } },
    { x: strikesW, y: dataBid, mode: "markers", type: "scatter", name: "FwdBidData",
      marker: { symbol: "triangle-up", size: 6, color: "#ff7f0e" } },
    { x: strikesW, y: strikesW.map(() => lineAsk), mode: "lines", type: "scatter",
      name: `FwdAsk ${fwdAsk.toFixed(2)}`, line: { color: "lightblue", dash: "dash" } },
    { x: strikesW, y: strikesW.map(() => lineBid), mode: "lines", type: "scatter",
      name: `FwdBid ${fwdBid.toFixed(2)}`, line: { color: "blue", dash: "dashdot" } },
  ];

  const shapes = [hline(0, "black"), ...vlineShapes([{ x: fwdMid, color: "black", dash: "solid", width: 1.5 }])];
  if (dfwd.refStrikes) {
    // Reference strikes often sit far from the money; draw them but let xlim clip them.
    const lines = Object.entries(dfwd.refStrikes).map(([, value], index) => ({
      x: value, color: PALETTE[index % PALETTE.length],
      dash: index % 2 === 0 ? "dash" : "dashdot", width: 2,
    }));
    shapes.push(...vlineShapes(lines));
  }

  const xPad = strikesW.length ? 0.02 * (Math.max(...strikesW) - Math.min(...strikesW)) : 1;
  const yRange = robustRange([...dataAsk, ...dataBid], 2, 98, 0.25);

  const layout: Record<string, unknown> = {
    title: { text: `dFwd — Fwd ${fwdMid.toFixed(2)}  (disc ${discount.toFixed(4)})` },
    xaxis: { title: { text: "Strike" }, range: strikesW.length ? [Math.min(...strikesW) - xPad, Math.max(...strikesW) + xPad] : undefined },
    yaxis: { title: { text: "dFwd = (C-P) - (Fwd-K)·Disc" }, range: yRange ?? undefined },
    shapes, showlegend: true, legend: { font: { size: 10 } }, margin: { t: 40 },
  };
  void newPlot(container, traces, layout, PLOT_CONFIG);
}

/** Named markers + fit bounds as vertical guides. */
function markerShapes(calibration: Calibration): VLine[] {
  const lines: VLine[] = Object.entries(calibration.markers).map(([, value], index) => ({
    x: value, color: PALETTE[index % PALETTE.length], dash: "dash", width: 1.5,
  }));
  lines.push({ x: calibration.bounds.lo, color: "red", dash: "dot", width: 2 });
  lines.push({ x: calibration.bounds.hi, color: "green", dash: "dot", width: 2 });
  return lines;
}

/** Smile x-range: the marker span (falling back to the fit bounds), padded. */
function smileXRange(calibration: Calibration): [number, number] {
  const xs = [...Object.values(calibration.markers), calibration.bounds.lo, calibration.bounds.hi];
  const kLo = Math.min(...xs);
  const kHi = Math.max(...xs);
  const xPad = 0.1 * (kHi - kLo);
  return [kLo - xPad, kHi + xPad];
}

/** Smile figure: bid/ask vols + calibrated curves vs log-moneyness. */
export function renderSmile(
  container: HTMLElement, vols: Vols, calibration: Calibration, forwardMid: number,
): void {
  const x = vols.logMoneyness;
  const lx = calibration.logStrikes; // curve-native x (== logMoneyness grid)
  // Muted market markers so the calibrated smile reads clearly on top of them.
  const marketMarker = (symbol: string, color: string) => ({ symbol, size: 5, color, opacity: 0.5 });
  const traces: Record<string, unknown>[] = [
    { x, y: vols.callAskVol, mode: "markers", type: "scatter", name: "CallAsk", marker: marketMarker("triangle-down", "#1f77b4") },
    { x, y: vols.callBidVol, mode: "markers", type: "scatter", name: "CallBid", marker: marketMarker("triangle-up", "#1f77b4") },
    { x, y: vols.putAskVol, mode: "markers", type: "scatter", name: "PutAsk", marker: marketMarker("triangle-down", "#ff7f0e") },
    { x, y: vols.putBidVol, mode: "markers", type: "scatter", name: "PutBid", marker: marketMarker("triangle-up", "#ff7f0e") },
    // Best (OTM) bid/ask envelope — thin dotted band the fit should sit inside.
    { x: lx, y: calibration.bestAsk, mode: "lines", type: "scatter", name: "BestAsk", line: { width: 1, color: "#17becf", dash: "dot" }, connectgaps: false },
    { x: lx, y: calibration.bestBid, mode: "lines", type: "scatter", name: "BestBid", line: { width: 1, color: "#17becf", dash: "dot" }, connectgaps: false },
  ];

  // Fitted curves drawn last so they sit on top: secondary curves dashed, primary solid + bold.
  const curveKeys = Object.keys(calibration.curves);
  curveKeys.forEach((key, index) => {
    const isPrimary = index === curveKeys.length - 1;
    traces.push({
      x: lx, y: calibration.curves[key], mode: "lines", type: "scatter", name: key,
      line: isPrimary
        ? { width: 3, color: "#111" }
        : { width: 1.5, color: PALETTE[(index + 3) % PALETTE.length], dash: "dash" },
      connectgaps: false,
    });
  });

  const xRange = smileXRange(calibration);

  // y-range from the primary curve + best bid/ask within the visible x window.
  const primary = primaryCurve(calibration);
  const visible: Floats = [];
  calibration.logStrikes.forEach((value, index) => {
    if (value === null || value < xRange[0] || value > xRange[1]) return;
    visible.push(primary[index], calibration.bestAsk[index], calibration.bestBid[index]);
  });
  const yRange = robustRange(visible, 0, 100, 0.15);

  const layout: Record<string, unknown> = {
    title: { text: `Smile vols — Fwd ${forwardMid.toFixed(2)}` },
    xaxis: { title: { text: "log-moneyness  (0 = forward)" }, range: xRange },
    yaxis: { title: { text: "Vol" }, range: yRange ? [Math.max(0, yRange[0]), yRange[1]] : undefined },
    shapes: [...vlineShapes([{ x: 0, color: "black", dash: "solid", width: 2 }]), ...vlineShapes(markerShapes(calibration))],
    showlegend: true, legend: { font: { size: 10 } }, margin: { t: 40 },
  };
  void newPlot(container, traces, layout, PLOT_CONFIG);
}

/** Residual figure: diffs (bps) of each quote vs the primary calibrated curve. */
export function renderDiffs(
  container: HTMLElement, vols: Vols, calibration: Calibration, forwardMid: number,
): void {
  const x = vols.logMoneyness;
  const ref = primaryCurve(calibration);
  const bps = (arr: Floats): Floats => subtract(arr, ref).map((v) => (v === null ? null : v * 100));

  const traces: Record<string, unknown>[] = [
    { x, y: bps(vols.callAskVol), mode: "lines+markers", type: "scatter", name: "CallAskD", marker: { size: 3 }, connectgaps: false },
    { x, y: bps(vols.callBidVol), mode: "lines+markers", type: "scatter", name: "CallBidD", marker: { size: 3 }, connectgaps: false },
    { x, y: bps(vols.putAskVol), mode: "lines+markers", type: "scatter", name: "PutAskD", marker: { size: 3 }, connectgaps: false },
    { x, y: bps(vols.putBidVol), mode: "lines+markers", type: "scatter", name: "PutBidD", marker: { size: 3 }, connectgaps: false },
  ];
  // Secondary curves as dotted references against the primary.
  const curveKeys = Object.keys(calibration.curves);
  curveKeys.slice(0, -1).forEach((key) => {
    traces.push({
      x: calibration.logStrikes, y: bps(calibration.curves[key]), mode: "lines", type: "scatter",
      name: `${key}D`, line: { dash: "dot" }, connectgaps: false,
    });
  });

  const xRange = smileXRange(calibration);

  const visible: Floats = [];
  calibration.logStrikes.forEach((value, index) => {
    if (value === null || value < xRange[0] || value > xRange[1]) return;
    const a = calibration.bestAsk[index];
    const b = calibration.bestBid[index];
    const r = ref[index];
    if (r === null) return;
    if (a !== null) visible.push((a - r) * 100);
    if (b !== null) visible.push((b - r) * 100);
  });
  let yRange = robustRange(visible, 0, 100, 0.15);
  if (yRange) yRange = [Math.max(-200, Math.min(-1, yRange[0])), Math.min(200, Math.max(1, yRange[1]))];

  const layout: Record<string, unknown> = {
    title: { text: `Fit residuals (bps) — Fwd ${forwardMid.toFixed(2)}` },
    xaxis: { title: { text: "log-moneyness  (0 = forward)" }, range: xRange },
    yaxis: { title: { text: "Vol diff (bps)" }, range: yRange ?? undefined },
    shapes: [hline(0, "black"), ...vlineShapes([{ x: 0, color: "black", dash: "solid", width: 2 }]), ...vlineShapes(markerShapes(calibration))],
    showlegend: true, legend: { font: { size: 10 } }, margin: { t: 40 },
  };
  void newPlot(container, traces, layout, PLOT_CONFIG);
}
