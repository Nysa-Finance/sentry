/**
 * RR history — the persisted state of the price track. A compact rolling series of {rr, ts}
 * per collateral mint (`data/anchors.json`). The expected-RR projection anchors to the sample
 * from ~`anchor_lookback_sec` ago (a PAST point, never the current price), so the detector
 * measures the rate over a real window, not block-to-block noise. Survives restarts.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { RrAnchor } from "./detectors/expected-rr.js";

export type RrHistoryStore = Record<string, RrAnchor[]>; // key = mint; ascending by ts

export function loadAnchors(path: string): RrHistoryStore {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as RrHistoryStore;
  } catch {
    return {};
  }
}

export function saveAnchors(path: string, store: RrHistoryStore): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(store));
}

/** Append a sample at most once per resolutionSec; keep the series ascending. */
export function appendSample(series: RrAnchor[], sample: RrAnchor, resolutionSec: number): RrAnchor[] {
  const last = series[series.length - 1];
  if (last && sample.ts - last.ts < resolutionSec) return series;
  return [...series, sample];
}

/** Drop samples older than maxAgeSec. */
export function pruneSeries(series: RrAnchor[], nowSec: number, maxAgeSec: number): RrAnchor[] {
  const cutoff = nowSec - maxAgeSec;
  return series.filter((s) => s.ts >= cutoff);
}

/**
 * The anchor = the most recent sample that is at least `lookbackSec` old. null until the
 * series spans the lookback window (→ warm-up). This is the "rate ~lookback ago" point.
 */
export function pickAnchor(series: RrAnchor[], nowSec: number, lookbackSec: number): RrAnchor | null {
  const target = nowSec - lookbackSec;
  let best: RrAnchor | null = null;
  for (const s of series) if (s.ts <= target && (!best || s.ts > best.ts)) best = s;
  return best;
}
