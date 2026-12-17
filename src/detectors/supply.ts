/**
 * Detector `supply_anomaly` — PURE. Reads the token's mint SUPPLY on-chain and compares the
 * current value to a trailing moving average over a window. `deviation = supply_now/MA − 1`.
 * `direction: "increase"` (default) exits only on an UPWARD spike (possible infinite-mint /
 * exploit); `"both"` exits on either side. Warm-up until the window spans a full `windowSec`
 * (and ≥2 samples) — so a restart with a short/empty window never triggers.
 *
 * The window itself (the rolling samples) lives in the monitor + a compact checkpoint; this
 * module is pure: samples in → status out.
 */
export interface SupplySample {
  ts: number; // unix sec
  supply: number; // UI amount (raw / 10^decimals)
}

export interface SupplyInput {
  supplyNow: number;
  window: SupplySample[]; // trailing samples (ascending ts), NOT including supplyNow
  nowSec: number;
  windowSec: number;
  deviationPct: number; // e.g. 20
  direction: "increase" | "both";
}

export interface SupplyResult {
  status: "warmup" | "ok" | "breach";
  ma: number | null;
  deviationPct: number | null; // signed: (supplyNow/ma − 1)·100
}

export function windowMean(window: SupplySample[]): number | null {
  if (window.length === 0) return null;
  return window.reduce((s, x) => s + x.supply, 0) / window.length;
}

export function windowCoverageSec(window: SupplySample[], nowSec: number): number {
  if (window.length === 0) return 0;
  return nowSec - window[0]!.ts; // window is kept ascending
}

// Arm once the window spans most of windowSec. It can't reach a FULL windowSec because the
// oldest sample is pruned at exactly now−windowSec, so we require a fraction of it.
const MIN_COVERAGE_FRACTION = 0.9;

export function evalSupply(i: SupplyInput): SupplyResult {
  const ma = windowMean(i.window);
  const armed = ma != null && ma > 0 && i.window.length >= 2 && windowCoverageSec(i.window, i.nowSec) >= i.windowSec * MIN_COVERAGE_FRACTION;
  if (!armed) return { status: "warmup", ma, deviationPct: null };
  const dev = (i.supplyNow / ma - 1) * 100;
  const breach = i.direction === "increase" ? dev >= i.deviationPct : Math.abs(dev) >= i.deviationPct;
  return { status: breach ? "breach" : "ok", ma, deviationPct: dev };
}
