/**
 * Compact checkpoint of the supply moving-average window, so a restart doesn't blind the
 * supply_anomaly detector. One ascending array of `{ts, supply}` samples per token
 * (`data/supply-window.json`). Pruned to the window on every save; a short window after a
 * restart simply keeps the detector in warm-up until it re-fills.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { SupplySample } from "./detectors/supply.js";

export type SupplyWindowStore = Record<string, SupplySample[]>; // key = token symbol

export function loadSupplyWindows(path: string): SupplyWindowStore {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as SupplyWindowStore;
  } catch {
    return {};
  }
}

export function saveSupplyWindows(path: string, store: SupplyWindowStore): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(store));
}

/** Drop samples older than the window; keep ascending order. */
export function pruneWindow(window: SupplySample[], nowSec: number, windowSec: number): SupplySample[] {
  const cutoff = nowSec - windowSec;
  return window.filter((s) => s.ts >= cutoff);
}
