/**
 * Detector `rr_vs_expected` — PURE. real RR = the reserve's configured Scope price (read
 * on-chain). expected RR = anchor.rr × (1 + apyRef × Δdays / 365), with the anchor a point in
 * the PAST (never the current price). Exit if real is ≥ rrDropPct below expected. No anchor
 * yet → warm-up (never triggers). The anchor checkpoint is the only persisted state.
 */
export interface RrAnchor {
  rr: number;
  ts: number; // unix sec
}

export interface ExpectedRrInput {
  realRr: number;
  anchor: RrAnchor | null;
  nowSec: number;
  apyRef: number; // decimal (0.1065 = 10.65%)
  rrDropPct: number; // e.g. 3
}

export interface ExpectedRrResult {
  status: "warmup" | "ok" | "breach";
  expectedRr: number | null;
  dropPct: number | null; // how far below expected, in %
}

export function evalExpectedRr(i: ExpectedRrInput): ExpectedRrResult {
  if (!i.anchor) return { status: "warmup", expectedRr: null, dropPct: null };
  const dtDays = (i.nowSec - i.anchor.ts) / 86400;
  const expectedRr = i.anchor.rr * (1 + (i.apyRef * dtDays) / 365);
  const dropPct = expectedRr > 0 ? ((expectedRr - i.realRr) / expectedRr) * 100 : 0;
  return { status: dropPct >= i.rrDropPct ? "breach" : "ok", expectedRr, dropPct };
}
