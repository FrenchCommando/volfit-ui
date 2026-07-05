import "./style.css";
import { fetchExpirations, fetchRoots, streamFit } from "./api";
import type { FitResponse, QuoteRow } from "./api";
import { renderDfwd, renderDiffs, renderSmile } from "./charts";

const $ = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`missing #${id}`);
  return element as T;
};

const form = $<HTMLFormElement>("fit-form");
const submit = $<HTMLButtonElement>("submit");
const statusBar = $("status");
const summaryBox = $("summary");
const chartsSection = $<HTMLElement>("charts");
const tableWrap = $<HTMLDetailsElement>("table-wrap");

// Root picker: a curated dropdown + an "Other…" entry that reveals a search box backed by
// the engine's full root list (potentially large, lazy-loaded on first use).
const rootSelect = $<HTMLSelectElement>("root");
const rootOther = $<HTMLInputElement>("root-other");
const rootOtherLabel = $<HTMLLabelElement>("root-other-label");
const CURATED_ROOTS = new Set(["DEMO", "ACME", "XMPL"]);

// The effective root: the dropdown value, or the search box when "Other…" is selected.
const currentRoot = (): string =>
  (rootSelect.value === "__other__" ? rootOther.value : rootSelect.value).trim().toUpperCase();

let rootsLoaded = false;
async function ensureRootsList(): Promise<void> {
  if (rootsLoaded) return;
  rootsLoaded = true;
  try {
    const roots = await fetchRoots();
    $("all-roots").innerHTML = roots.map((root) => `<option value="${root}"></option>`).join("");
  } catch {
    rootsLoaded = false; // allow a retry next time "Other…" is picked
  }
}

// Show the search box only when "Other…" is selected; lazy-load the full root list the first time.
function syncRootOther(): void {
  const isOther = rootSelect.value === "__other__";
  rootOtherLabel.hidden = !isOther;
  if (isOther) void ensureRootsList();
}

// Set the picker to a root: use the dropdown if it's a curated one, else "Other…" + the search box.
function setRoot(root: string): void {
  if (CURATED_ROOTS.has(root)) {
    rootSelect.value = root;
  } else {
    rootSelect.value = "__other__";
    void ensureRootsList();
    rootOther.value = root;
  }
  syncRootOther();
}

function setStatus(message: string, kind: "info" | "warn" | "error" | "" = ""): void {
  statusBar.textContent = message;
  statusBar.className = `status ${kind}`.trim();
}

// ── Live run clock ───────────────────────────────────────────────────────────────────────────────
// The chain fetch + calibration block on the server; between the discrete SSE progress events the
// page would otherwise look frozen. This interval ticks a client-side elapsed counter next to the
// current status message (and the "calibrating…" card) so it's always visibly working. Server-side
// elapsed is still used for the history timings — that's the accurate figure; this clock is only to
// prove the UI is alive.
let runStartMs = 0;
let calibStartMs = 0; // set when the "calibrating" stage begins, cleared when it ends
let statusMessage = ""; // latest server/status message, sans the ticking seconds suffix
let statusKind: "info" | "warn" | "error" | "" = "info";
let tickHandle: ReturnType<typeof setInterval> | null = null;

// Repaint the status line (info messages get the live seconds; warnings/errors stay clean) and, if a
// calibration is in flight, the calibration card's live seconds.
function paintClock(): void {
  const showSecs = statusKind === "info" && runStartMs > 0 && statusMessage !== "";
  const secs = showSecs ? ` (${((Date.now() - runStartMs) / 1000).toFixed(1)}s)` : "";
  statusBar.textContent = statusMessage + secs;
  statusBar.className = `status ${statusKind}`.trim();
  if (calibStartMs > 0) {
    const card = document.getElementById("calib-status");
    if (card) card.textContent = `calibrating… ${((Date.now() - calibStartMs) / 1000).toFixed(1)}s`;
  }
}

// Set the live status message + kind and repaint immediately (don't wait for the next tick).
function liveStatus(message: string, kind: "info" | "warn" | "error" | "" = "info"): void {
  statusMessage = message;
  statusKind = kind;
  paintClock();
}

function startClock(): void {
  runStartMs = Date.now();
  calibStartMs = 0;
  if (tickHandle === null) tickHandle = setInterval(paintClock, 100);
}

function stopClock(): void {
  if (tickHandle !== null) {
    clearInterval(tickHandle);
    tickHandle = null;
  }
  runStartMs = 0;
  calibStartMs = 0;
}

// The last successful fit, so the table's "show all strikes" toggle re-renders without a refetch.
let lastFit: FitResponse | null = null;

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ymd = (date: Date): string =>
  `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, "0")}${String(date.getUTCDate()).padStart(2, "0")}`;

// The date field is a native <input type="date"> (YYYY-MM-DD); the API wants YYYYMMDD. Convert at
// the edges: read the field as YYYYMMDD, and set it back from a stored YYYYMMDD.
const dateAsYmd = (): string => $<HTMLInputElement>("date").value.replaceAll("-", "");
const ymdToDateInput = (yyyymmdd: string): string =>
  /^\d{8}$/.test(yyyymmdd) ? `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}` : "";

// Client-side date check. A malformed/impossible date is a hard `error` (can't compute). A weekend
// is only a `warn` — it names the day and the nearest weekday to correct to, but does NOT block:
// the user may deliberately run an off-day (holidays are additionally flagged by the backend, which
// knows the calendar). Returns null when the date is a normal weekday.
function dateIssue(yyyymmdd: string): { level: "warn" | "error"; message: string } | null {
  if (yyyymmdd === "") return null; // empty is handled by the field's `required`, not flagged here
  if (!/^\d{8}$/.test(yyyymmdd)) return { level: "error", message: "Date must be 8 digits (YYYYMMDD)." };
  const year = Number(yyyymmdd.slice(0, 4));
  const month = Number(yyyymmdd.slice(4, 6));
  const day = Number(yyyymmdd.slice(6, 8));
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day)
    return { level: "error", message: `${yyyymmdd} is not a valid calendar date.` };
  const weekday = date.getUTCDay(); // 0 = Sunday, 6 = Saturday
  if (weekday === 0 || weekday === 6) {
    const prev = new Date(date);
    do { prev.setUTCDate(prev.getUTCDate() - 1); } while (prev.getUTCDay() === 0 || prev.getUTCDay() === 6);
    return {
      level: "warn",
      message: `${yyyymmdd} is a ${WEEKDAYS[weekday]} — markets are closed. Nearest weekday: ${WEEKDAYS[prev.getUTCDay()]} ${ymd(prev)}.`,
    };
  }
  return null;
}

// ── Expiration inference ───────────────────────────────────────────────────────────────────────
// The expiry is not typed — it's chosen from the root's REAL expirations, filtered to those on/after
// the selected date (you can't snapshot an option after it expired). We cache each root's full list
// (it's effectively static) so changing the DATE just re-filters locally; only a new ROOT refetches.
const expSelect = $<HTMLSelectElement>("exp");
const expCache = new Map<string, string[]>();

async function ensureExpirations(root: string): Promise<string[]> {
  const cached = expCache.get(root);
  if (cached) return cached;
  const exps = await fetchExpirations(root); // sorted YYYYMMDD; may throw
  expCache.set(root, exps);
  return exps;
}

const dayMs = 86_400_000;
const ymdToUtc = (yyyymmdd: string): number =>
  Date.UTC(Number(yyyymmdd.slice(0, 4)), Number(yyyymmdd.slice(4, 6)) - 1, Number(yyyymmdd.slice(6, 8)));

// A human label for an expiry option: ISO date + calendar days to expiry from the snapshot date.
function expLabel(exp: string, dateYmd: string): string {
  const iso = `${exp.slice(0, 4)}-${exp.slice(4, 6)}-${exp.slice(6, 8)}`;
  if (!/^\d{8}$/.test(dateYmd)) return iso;
  const days = Math.round((ymdToUtc(exp) - ymdToUtc(dateYmd)) / dayMs);
  return days === 0 ? `${iso} · 0DTE` : `${iso} · +${days}d`;
}

const setExpPlaceholder = (text: string): void => {
  expSelect.innerHTML = `<option value="" disabled selected>${text}</option>`;
};

// Rebuild the expiry <select> for the current (root, date): fetch the root's list if needed, keep
// only expirations >= date, and select `preferred` if still valid else the nearest expiry. Guards a
// race where root/date changes mid-fetch. Best-effort; failures show an inert placeholder.
async function refreshExpiryOptions(preferred?: string): Promise<void> {
  const root = currentRoot();
  const prior = preferred ?? expSelect.value;
  if (!root) {
    setExpPlaceholder("pick a root…");
    return;
  }
  setExpPlaceholder("loading expirations…");
  let all: string[];
  try {
    all = await ensureExpirations(root);
  } catch {
    setExpPlaceholder(`no expirations for ${root}`);
    return;
  }
  if (currentRoot() !== root) return; // root changed while awaiting — a later call owns the <select>

  const dateYmd = dateAsYmd();
  const valid = /^\d{8}$/.test(dateYmd) ? all.filter((exp) => exp >= dateYmd) : all;
  if (valid.length === 0) {
    setExpPlaceholder(`no expirations on/after ${dateYmd || "the date"}`);
    return;
  }
  expSelect.innerHTML = valid
    .map((exp) => `<option value="${exp}">${expLabel(exp, dateYmd)}</option>`)
    .join("");
  expSelect.value = valid.includes(prior) ? prior : valid[0];
}

function fmt(value: number | null, digits = 2): string {
  return value === null || !Number.isFinite(value) ? "—" : value.toFixed(digits);
}

// Implied vols come from the pipeline in annualised percent (e.g. 27.1 = 27.1%); show one decimal
// with a % suffix. Null (deep-ITM with no time value, or a bad strike) renders as a dash.
function fmtPct(value: number | null): string {
  return value === null || !Number.isFinite(value) ? "—" : `${value.toFixed(1)}%`;
}

// Calibration runs on the server *after* the market-data `partial` is streamed, so `fit.calibration`
// is legitimately null while it's still working. Trust `calibState` in that window rather than the
// absent result — otherwise the card wrongly reads "not requested" mid-run. When the result object
// is present it wins (it carries the real success/fail outcome).
type CalibState = "off" | "running" | "failed";

function calibLabel(fit: FitResponse, calibState: CalibState): string {
  if (fit.calibration) return fit.calibration.success ? "✓ calibrated" : "calibration failed";
  if (calibState === "failed") return "calibration failed";
  return calibState === "running" ? "calibrating…" : "not requested";
}

function renderSummary(fit: FitResponse, calibState: CalibState): void {
  const { query, forward } = fit;
  // Spot is present only when the engine has one; show it plus the implied carry (fwd/spot). When
  // absent the card is omitted rather than showing a dash.
  const spotCard = fit.spot != null
    ? `<div class="card"><span>spot · carry</span><b>${fmt(fit.spot)} · ${fmt(forward.mid / fit.spot, 4)}</b></div>`
    : "";
  summaryBox.innerHTML = `
    <div class="cards">
      <div class="card"><span>query</span><b>${query.root} · E${query.expiration} · ${query.date} ${query.time}</b></div>
      <div class="card"><span>forward (bid / mid / ask)</span><b>${fmt(forward.bid)} / ${fmt(forward.mid)} / ${fmt(forward.ask)}</b></div>
      ${spotCard}
      <div class="card"><span>discount</span><b>${fmt(forward.discount, 5)}</b></div>
      <div class="card"><span>days to expiry</span><b>${forward.nDays}</b></div>
      <div class="card"><span>calibration</span><b id="calib-status">${calibLabel(fit, calibState)}</b></div>
    </div>`;
}

// Strike rows: a window around the forward by default (readable), or the full chain when the
// "Show all strikes" toggle is on. Reads `#full-range` so toggling re-renders from the same result.
function renderTable(fit: FitResponse, span = 15): void {
  const target = fit.forward.mid;
  const rows = fit.quotes;
  if (rows.length === 0) {
    $("table").innerHTML = "";
    return;
  }
  let nearest = 0;
  rows.forEach((row, index) => {
    if (Math.abs(row.strike - target) < Math.abs(rows[nearest].strike - target)) nearest = index;
  });
  const full = $<HTMLInputElement>("full-range").checked;
  const start = full ? 0 : Math.max(0, nearest - span);
  const end = full ? rows.length : Math.min(rows.length, nearest + span + 1);

  // Per-side implied vols, index-aligned with quotes (the backend builds them from the same strike
  // array). We show the bid-price IV and ask-price IV separately — a single "Call IV" is ambiguous
  // (implied from which price?). Each is the IV inverted from that side's price. A dash appears where
  // a vol is genuinely undefined (deep-ITM with no time value, or a quote outside the no-arb bounds).
  const { callBidVol, callAskVol, putBidVol, putAskVol } = fit.vols;
  let body = "";
  for (let index = start; index < end; index++) {
    const row: QuoteRow = rows[index];
    const isAtm = index === nearest;
    body += `<tr class="${isAtm ? "atm" : ""}">
      <td>${fmt(row.strike, Number.isInteger(row.strike) ? 0 : 2)}</td>
      <td>${fmt(row.callBid)}</td><td>${fmt(row.callAsk)}</td>
      <td class="iv">${fmtPct(callBidVol[index])}</td><td class="iv">${fmtPct(callAskVol[index])}</td>
      <td>${fmt(row.putBid)}</td><td>${fmt(row.putAsk)}</td>
      <td class="iv">${fmtPct(putBidVol[index])}</td><td class="iv">${fmtPct(putAskVol[index])}</td></tr>`;
  }
  $("table").innerHTML = `
    <table>
      <thead><tr>
        <th>Strike</th><th>Call bid</th><th>Call ask</th><th>Call IV bid</th><th>Call IV ask</th>
        <th>Put bid</th><th>Put ask</th><th>Put IV bid</th><th>Put IV ask</th>
      </tr></thead>
      <tbody>${body}</tbody>
    </table>`;
}

// ── Recent-calibrations history (persisted in localStorage, newest first) ──────────────────────
interface HistoryEntry {
  at: number; // epoch ms when the run finished
  root: string; exp: string; date: string; time: string; calibrate: boolean;
  loadSecs: number | null;  // server elapsed to market-data-ready = when the charts appear (chain fetch dominates)
  ivSecs: number | null;    // of which, the implied-vol inversion (vols -> vols_done)
  calibSecs: number | null; // server-side calibration duration
  status: "ok" | "failed" | "calib-failed"; // "calib-failed" = market data OK but the smile fit failed
}
const HISTORY_KEY = "volfit-history";
const HISTORY_MAX = 25;

function loadHistory(): HistoryEntry[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
    return Array.isArray(parsed) ? (parsed as HistoryEntry[]) : [];
  } catch {
    return [];
  }
}

function addHistory(entry: HistoryEntry): void {
  const entries = [entry, ...loadHistory()].slice(0, HISTORY_MAX);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(entries));
  renderHistory();
}

function renderHistory(): void {
  const entries = loadHistory();
  const section = $<HTMLElement>("history");
  if (entries.length === 0) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  const secs = (value: number | null): string => (value === null ? "—" : `${value.toFixed(1)}s`);
  const clock = (ms: number): string => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  const body = entries
    .map((entry, index) => `
      <tr data-index="${index}" class="${entry.status === "failed" ? "failed" : entry.status === "calib-failed" ? "warn" : ""}">
        <td>${clock(entry.at)}</td>
        <td>${entry.root}</td><td>${entry.exp}</td><td>${entry.date}</td><td>${entry.time}</td>
        <td>${entry.calibrate ? "✓" : "—"}</td>
        <td>${secs(entry.loadSecs)}</td>
        <td>${secs(entry.ivSecs ?? null)}</td>
        <td>${entry.calibrate ? secs(entry.calibSecs) : "—"}</td>
        <td>${entry.status === "ok" ? "✓" : entry.status === "calib-failed" ? "calib ✗" : "failed"}</td>
      </tr>`)
    .join("");
  $("history-table").innerHTML = `
    <table>
      <thead><tr>
        <th>Ran</th><th>Root</th><th>Exp</th><th>Date</th><th>Time</th>
        <th>Calib</th><th>Load</th><th>IV&nbsp;t</th><th>Calib&nbsp;t</th><th>Status</th>
      </tr></thead>
      <tbody>${body}</tbody>
    </table>`;
}

function renderCharts(fit: FitResponse, calibState: CalibState): void {
  chartsSection.hidden = false;
  renderDfwd($("chart-dfwd"), fit.dfwd);
  if (fit.calibration) {
    renderSmile($("chart-vols"), fit.vols, fit.calibration, fit.forward.mid);
    renderDiffs($("chart-diffs"), fit.vols, fit.calibration, fit.forward.mid);
  } else {
    const message =
      calibState === "running" ? "Calibrating smile…"
      : calibState === "failed" ? "Calibration failed — see status above."
      : "Enable calibration to see the smile fit.";
    $("chart-vols").innerHTML = `<p class='muted'>${message}</p>`;
    $("chart-diffs").innerHTML = "";
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const request = {
    root: currentRoot(),
    exp: expSelect.value.trim(),
    date: dateAsYmd(),
    time: $<HTMLInputElement>("time").value.trim(),
    calibrate: $<HTMLInputElement>("calibrate").checked,
  };

  if (!request.root) {
    setStatus("Pick a root, or type one under “Other…”.", "error");
    return;
  }
  if (!request.exp) {
    setStatus("Pick an expiration (choose a root and date first).", "error");
    return;
  }

  const issue = dateIssue(request.date);
  if (issue?.level === "error") {
    dateInput.classList.add("invalid");
    dateInput.classList.remove("warn");
    setStatus(issue.message, "error");
    return; // only truly unparseable dates block; a weekend warns but proceeds below
  }
  dateInput.classList.remove("invalid");
  dateInput.classList.toggle("warn", issue?.level === "warn");

  submit.disabled = true;
  // Start the live clock and seed the first message (a weekend warning stays visible — and clean,
  // no ticking seconds — until the first progress event overwrites it).
  startClock();
  liveStatus(issue ? issue.message : "Connecting…", issue ? "warn" : "info");

  // Whether calibration is wanted, and its live outcome — drives the calibration card/chart text so
  // it never claims "not requested" while the fit is still calibrating. Flipped to "failed" if the
  // backend reports a calibration error; a present result object overrides it (calibrated / failed).
  let calibState: CalibState = request.calibrate ? "running" : "off";

  // Draw whatever we have so far — reused for the early `partial` (market data, no calibration)
  // and the final `result` (calibration included). Idempotent, so calling it twice is fine.
  const draw = (fit: FitResponse): void => {
    lastFit = fit;
    renderSummary(fit, calibState);
    renderCharts(fit, calibState);
    renderTable(fit);
    tableWrap.hidden = false;
  };

  // Timings pulled from the server's progress stream (accurate — excludes browser/network).
  let loadSecs: number | null = null;
  let volsStartSecs: number | null = null; // elapsed when vol inversion begins (data-ready)
  let ivSecs: number | null = null;
  let calibStartSecs: number | null = null;
  let calibSecs: number | null = null;

  try {
    const fit = await streamFit(request, {
      onProgress: (progress) => {
        if (progress.elapsed !== undefined) {
          // "vols" fires when the chain + forward are ready and the vol inversion starts; "vols_done"
          // when it finishes. Load = elapsed at vols_done (when the charts draw); IV t = the slice
          // between them, so the vol-inversion cost is broken out from the fetch.
          if (progress.stage === "vols") volsStartSecs = progress.elapsed;
          if (progress.stage === "vols_done") {
            loadSecs = progress.elapsed;
            if (volsStartSecs !== null) ivSecs = progress.elapsed - volsStartSecs;
          }
          if (progress.stage === "calibrating") calibStartSecs = progress.elapsed;
          if (progress.stage === "calibrated" && calibStartSecs !== null)
            calibSecs = progress.elapsed - calibStartSecs;
        }
        // Track the calibration phase so the live card ticks its own seconds, and stops when done.
        if (progress.stage === "calibrating") calibStartMs = Date.now();
        if (progress.stage === "calibrated") calibStartMs = 0;
        if (progress.stage === "calib_failed") {
          calibStartMs = 0;
          calibState = "failed";
        }
        // A backend `warning` (weekend/holiday) shows amber; everything else is normal info. The
        // ticking seconds are appended by the clock, so pass just the message here.
        liveStatus(progress.message, progress.stage === "warning" ? "warn" : "info");
      },
      // Market data is ready before the (optional) smile fit — show the dFwd + vol scatter now.
      onPartial: (partial) => {
        draw(partial);
        if (request.calibrate) liveStatus("Market data ready — calibrating smile…", "info");
      },
    });
    stopClock();
    draw(fit);
    // The fit itself succeeded (market data returned), but calibration is best-effort — the backend
    // still returns a result with calibration null/failed. Reflect that: a requested-but-failed
    // calibration is NOT a clean success, so it must show in the status bar and the history Status
    // column, not just the calibration card. Covers both failure modes (threw → calibration null;
    // ran but Success=false).
    const calibFailed = request.calibrate && fit.calibration?.success !== true;
    setStatus(calibFailed ? "Market data loaded — smile calibration failed." : "", calibFailed ? "warn" : "");
    addHistory({ at: Date.now(), ...request, loadSecs, ivSecs, calibSecs, status: calibFailed ? "calib-failed" : "ok" });
  } catch (error) {
    stopClock();
    chartsSection.hidden = true;
    tableWrap.hidden = true;
    summaryBox.innerHTML = "";
    setStatus(`Error: ${(error as Error).message}`, "error");
    addHistory({ at: Date.now(), ...request, loadSecs, ivSecs, calibSecs, status: "failed" });
  } finally {
    stopClock();
    submit.disabled = false;
  }
});

// Re-render the strike table (windowed vs full) without refetching.
$<HTMLInputElement>("full-range").addEventListener("change", () => {
  if (lastFit) renderTable(lastFit);
});

// History: click a row to load its inputs back into the form (doesn't auto-run — press Fit).
$("history-table").addEventListener("click", (event) => {
  const row = (event.target as HTMLElement).closest<HTMLTableRowElement>("tr[data-index]");
  if (!row) return;
  const entry = loadHistory()[Number(row.dataset.index)];
  if (!entry) return;
  setRoot(entry.root);
  $<HTMLInputElement>("date").value = ymdToDateInput(entry.date);
  $<HTMLInputElement>("time").value = entry.time;
  $<HTMLInputElement>("calibrate").checked = entry.calibrate;
  // Restore the exact expiry once its (root, date) options are rebuilt.
  void refreshExpiryOptions(entry.exp);
});

$<HTMLButtonElement>("history-clear").addEventListener("click", () => {
  localStorage.removeItem(HISTORY_KEY);
  renderHistory();
});

renderHistory(); // show any history from previous sessions on load

// Flag a weekend/bad date as soon as the field loses focus, before submit (red = can't compute,
// amber = weekend warning). The tooltip carries the day name + suggested weekday.
const dateInput = $<HTMLInputElement>("date");
dateInput.addEventListener("change", () => {
  const issue = dateIssue(dateAsYmd());
  dateInput.classList.toggle("invalid", issue?.level === "error");
  dateInput.classList.toggle("warn", issue?.level === "warn");
  dateInput.title = issue?.message ?? "";
  // The valid expirations depend on the date (>= date), so re-filter the expiry list. Cached per
  // root, so this is instant — no refetch. Keep the current pick if it's still valid.
  void refreshExpiryOptions();
});

// Default the date to today so the demo works out of the box (its expirations are
// generated relative to today).
if (!dateInput.value) {
  const now = new Date();
  dateInput.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

// Root dropdown: toggle the "Other…" search box, and rebuild the expiry list for the chosen root.
rootSelect.addEventListener("change", () => {
  syncRootOther();
  if (rootSelect.value === "__other__") rootOther.focus();
  else void refreshExpiryOptions();
});
// A typed/selected "Other…" root rebuilds its expiry list on blur.
rootOther.addEventListener("change", () => {
  if (currentRoot()) void refreshExpiryOptions();
});

// Infer the default root's expirations for the default date at startup.
void refreshExpiryOptions();
