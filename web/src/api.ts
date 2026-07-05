// Typed client for the volfit REST API. Types mirror volfit_ui/schemas.py; float arrays are
// `(number | null)[]` because some vols are undefined (non-two-sided or deep-ITM strikes) → null → chart gaps.

export type Floats = (number | null)[];

export interface Query {
  root: string;
  expiration: string;
  date: string;
  time: string;
}

export interface Forward {
  bid: number;
  mid: number;
  ask: number;
  discount: number;
  discountBid: number;
  discountAsk: number;
  nDays: number;
}

export interface Dfwd {
  strikes: Floats;
  cpAsk: Floats;
  cpBid: Floats;
  fwdBid: number;
  fwdMid: number;
  fwdAsk: number;
  discount: number;
  refStrikes: Record<string, number> | null; // named strike guides drawn as vertical lines
}

export interface Vols {
  strikes: Floats;
  logMoneyness: Floats;
  callBidVol: Floats;
  callAskVol: Floats;
  callMidVol: Floats;
  putBidVol: Floats;
  putAskVol: Floats;
  putMidVol: Floats;
}

export interface QuoteRow {
  strike: number;
  callBid: number | null;
  callAsk: number | null;
  putBid: number | null;
  putAsk: number | null;
}

export interface Bounds {
  lo: number;
  hi: number;
}

export interface Calibration {
  success: boolean;
  logStrikes: Floats;
  curves: Record<string, Floats>; // named fitted curves, drawn in order; the LAST one is primary
  bestAsk: Floats;
  bestBid: Floats;
  markers: Record<string, number>; // named x-positions drawn as vertical guides
  bounds: Bounds; // fitted x-range (log-moneyness)
}

export interface FitResponse {
  query: Query;
  spot: number | null; // underlying spot when the engine has one; null otherwise
  forward: Forward;
  dfwd: Dfwd;
  vols: Vols;
  quotes: QuoteRow[];
  calibration: Calibration | null;
}

export interface FitRequest {
  root: string;
  exp: string;
  date: string;
  time: string;
  calibrate: boolean;
}

async function asError(response: Response): Promise<Error> {
  let detail = `${response.status} ${response.statusText}`;
  try {
    const body = await response.json();
    if (body?.detail) detail = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail);
  } catch {
    // non-JSON error body; keep the status line
  }
  return new Error(detail);
}

export async function fetchFit(request: FitRequest): Promise<FitResponse> {
  const response = await fetch("/api/fit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  if (!response.ok) throw await asError(response);
  return response.json();
}

export interface Progress {
  stage: string;
  message: string;
  elapsed?: number;
  strikes?: number;
  forwardMid?: number;
  discount?: number;
  nDays?: number;
}

export interface StreamHandlers {
  onProgress?: (progress: Progress) => void;
  onPartial?: (fit: FitResponse) => void; // market data ready, calibration still null
}

// Stream a fit over Server-Sent Events. Resolves with the final result (calibration included if
// requested). `onProgress` fires per stage; `onPartial` fires once the snapshot loads so charts
// can draw before calibration finishes.
export function streamFit(request: FitRequest, handlers: StreamHandlers = {}): Promise<FitResponse> {
  const params = new URLSearchParams({
    root: request.root, exp: request.exp, date: request.date, time: request.time,
    calibrate: String(request.calibrate),
  });
  return new Promise((resolve, reject) => {
    const source = new EventSource(`/api/fit/stream?${params.toString()}`);
    let settled = false;
    const finish = (fn: () => void) => {
      settled = true;
      source.close();
      fn();
    };

    source.addEventListener("progress", (event) => {
      handlers.onProgress?.(JSON.parse((event as MessageEvent).data));
    });
    source.addEventListener("partial", (event) => {
      handlers.onPartial?.(JSON.parse((event as MessageEvent).data));
    });
    source.addEventListener("result", (event) => {
      finish(() => resolve(JSON.parse((event as MessageEvent).data)));
    });
    source.addEventListener("failed", (event) => {
      finish(() => reject(new Error(JSON.parse((event as MessageEvent).data).detail)));
    });
    // Genuine connection loss (server down, network drop). EventSource would otherwise auto-retry.
    source.onerror = () => {
      if (!settled) finish(() => reject(new Error("connection to server lost")));
    };
  });
}

export async function fetchExpirations(root: string): Promise<string[]> {
  const response = await fetch(`/api/expirations?root=${encodeURIComponent(root)}`);
  if (!response.ok) throw await asError(response);
  const body = await response.json();
  return body.expirations as string[];
}

export async function fetchRoots(): Promise<string[]> {
  const response = await fetch("/api/roots");
  if (!response.ok) throw await asError(response);
  const body = await response.json();
  return body.roots as string[];
}
