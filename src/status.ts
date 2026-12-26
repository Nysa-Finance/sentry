/**
 * Status file — what every check last read, for the public Sentry page. Each monitor replaces its own
 * section after a successful cycle; one that fails doesn't publish, so its `checkedAt` ages and
 * the page shows its checks as unavailable. Temp file + rename: a reader never sees half a file.
 */
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { logger } from "./logger.js";

/** true = alert, false = verified and fine, null = not verified (unread, warming up, unconfirmed). */
export type Check = boolean | null;

/** Two readings of the same check (e.g. one token in two markets): the worse one counts. */
export const worst = (a: Check, b: Check): Check => (a === true || b === true ? true : a === null || b === null ? null : false);

export interface MarketStatus {
  reservePaused: Check;
  borrowPaused: Check;
  liquidationsPaused: Check;
  paused: Check;
}
export interface SquadsStatus {
  pausePending: Check;
  noMultisig: boolean; // the owner is a plain wallet: it can pause at once, with no proposal to see first
}
export interface TokenStatus {
  symbol: string;
  locked: Check;
  minting: Check;
}
export interface FeedStatus {
  symbol: string;
  breaker: Check;
  deviates: Check;
  expected: number | null;
  current: number | null;
}

interface Sections {
  markets: Record<string, MarketStatus>; // key = market
  squads: Record<string, SquadsStatus>; // key = market
  tokens: Record<string, TokenStatus>; // key = mint
  feeds: Record<string, FeedStatus>; // key = mint
}
const LOOP = { markets: "market", squads: "squads", tokens: "counterparty", feeds: "price" } as const;
/** The checks `checkedAt` has a time for. */
export const STATUS_LOOPS = Object.values(LOOP);

/** Temp file + rename. A failed write is logged, never thrown. */
export function writeJson(path: string, value: unknown): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(`${path}.tmp`, JSON.stringify(value), { mode: 0o644 });
    renameSync(`${path}.tmp`, path);
  } catch (e) {
    logger.warn({ path, err: (e as Error).message }, "file not written");
  }
}

export class StatusFile {
  private readonly checkedAt: Record<string, number> = {};
  private readonly sections: Sections = { markets: {}, squads: {}, tokens: {}, feeds: {} };

  constructor(private readonly path: string) {}

  /** `readAtSec` = when the cycle started reading. Never throws: the detectors don't depend on it. */
  publish<S extends keyof Sections>(section: S, entries: Sections[S], readAtSec: number): void {
    this.sections[section] = entries;
    this.checkedAt[LOOP[section]] = readAtSec;
    writeJson(this.path, { checkedAt: this.checkedAt, ...this.sections });
  }
}
