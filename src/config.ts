/**
 * Sentry config. The ROOT input is a single vault address (SENTRY_VAULT) — everything
 * monitorable is derived on-chain from it (see src/universe.ts). The rest is operational:
 * RPC endpoints, run mode, signer (live only), kill switch, and the settings YAML.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import type { Commitment } from "./types.js";

const KLEND_PROGRAM_ID_DEFAULT = "KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD";

export type RunMode = "observe" | "dry-run" | "live";

export interface SentryConfig {
  rpcUrl: string;
  confirmRpcUrl: string | null; // independent 2nd RPC for the pre-Exit confirm re-read + failover
  commitment: Commitment;
  vault: string; // the single root input — all markets/reserves/tokens derive from it
  mode: RunMode; // observe (default) | dry-run | live
  signerPath: string | null; // live only; keypair path, never in the repo
  killSwitchFile: string; // presence of this file halts all executions
  statusFile: string; // last reading of every check, for the public page (src/status.ts)
  klendProgramId: string;
  telegram: TelegramConfig | null;
}

export interface TelegramConfig {
  botToken: string;
  chatId: string;
  topicId?: number | undefined; // in a group with topics: the only one Sentry writes in and answers from
}

/** A market where Nysa runs a loop but the vault has no funds. */
export interface LoopMarket {
  market: string;
  collateral: string; // reserve
  debt: string; // reserve
}

export interface Settings {
  freq: { cycleSec: number; reserveRefreshSec: number; heartbeatSec: number };
  minCollateralUi: number;
  extraReserves: string[]; // OUR reserves to pre-watch even if the vault isn't allocated yet
  collateralAllowlist: Record<string, string[]>; // market → mints to monitor (others ignored)
  loopMarkets: LoopMarket[]; // only their limits are watched (src/limits-monitor.ts)
  market: { withdrawalCapResidualMult: number };
  price: { rrDropPct: number; minConsecutive: number; maxStalenessSec: number; anchorLookbackSec: number; anchorResolutionSec: number };
  counterparty: { supplyDeviationPct: number; supplyWindowSec: number; supplyMinConsecutive: number };
  apyRef: Record<string, number>; // mint → APY decimal
}

const num = (v: unknown, def: number): number => (typeof v === "number" && Number.isFinite(v) ? v : def);
function parseCommitment(v: string | undefined): Commitment {
  return v === "processed" || v === "confirmed" || v === "finalized" ? v : "finalized";
}
function parseMode(v: string | undefined): RunMode {
  return v === "dry-run" || v === "live" ? v : "observe";
}

/** Checked here, by name only: the error of a malformed URL quotes it whole, API key included, and ends in the logs. */
function requireUrl(name: string, url: string): void {
  if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) throw new Error(`${name} is not a valid http(s) URL. Check it in .env.`);
}

/** null = Telegram isn't configured. */
export function loadTelegram(env: NodeJS.ProcessEnv = process.env): TelegramConfig | null {
  const { TELEGRAM_BOT_TOKEN: botToken, TELEGRAM_CHAT_ID: chatId, TELEGRAM_TOPIC_ID: topic } = env;
  return botToken && chatId ? { botToken, chatId, topicId: Number(topic) || undefined } : null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): SentryConfig {
  const rpcUrl = env.ALCHEMY_RPC_URL ?? env.SENTRY_RPC_URL;
  if (!rpcUrl) throw new Error("No RPC URL set. Add ALCHEMY_RPC_URL to .env (see .env.example).");
  requireUrl("The primary RPC (ALCHEMY_RPC_URL)", rpcUrl);
  if (env.SENTRY_RPC_URL_2) requireUrl("SENTRY_RPC_URL_2", env.SENTRY_RPC_URL_2);
  const vault = env.SENTRY_VAULT?.trim();
  if (!vault) throw new Error("No vault set. Add SENTRY_VAULT=<vault address> to .env — the single root input.");

  return {
    rpcUrl,
    confirmRpcUrl: env.SENTRY_RPC_URL_2 ?? null,
    commitment: parseCommitment(env.SENTRY_COMMITMENT),
    vault,
    mode: parseMode(env.SENTRY_MODE),
    signerPath: env.SENTRY_SIGNER_PATH ?? null,
    killSwitchFile: env.SENTRY_KILL_SWITCH_FILE ?? "./data/KILL",
    statusFile: env.SENTRY_STATUS_FILE ?? "./data/status.json",
    klendProgramId: env.SENTRY_KLEND_PROGRAM_ID ?? KLEND_PROGRAM_ID_DEFAULT,
    telegram: loadTelegram(env),
  };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export function loadSettings(root = process.cwd()): Settings {
  const y: any = parseYaml(readFileSync(resolve(root, "config/sentry.yaml"), "utf8"));
  const f = y?.frequencies ?? {};
  return {
    freq: {
      cycleSec: num(f.cycle_sec, 6),
      reserveRefreshSec: num(f.reserve_refresh_sec, 1800),
      heartbeatSec: num(f.heartbeat_sec, 60),
    },
    minCollateralUi: num(y?.universe?.min_collateral_ui, 1000),
    extraReserves: Array.isArray(y?.universe?.extra_reserves) ? y.universe.extra_reserves.map(String) : [],
    collateralAllowlist: (y?.universe?.collateral_allowlist && typeof y.universe.collateral_allowlist === "object" ? y.universe.collateral_allowlist : {}) as Record<string, string[]>,
    loopMarkets: (Array.isArray(y?.loop_markets) ? y.loop_markets : []).map((l: any) => ({ market: String(l.market), collateral: String(l.collateral), debt: String(l.debt) })),
    market: { withdrawalCapResidualMult: num(y?.market?.withdrawal_cap_residual_mult, 1.5) },
    price: {
      rrDropPct: num(y?.price?.rr_drop_pct, 3),
      minConsecutive: num(y?.price?.min_consecutive, 2),
      maxStalenessSec: num(y?.price?.max_staleness_sec, 180),
      anchorLookbackSec: num(y?.price?.anchor_lookback_sec, 46800),
      anchorResolutionSec: num(y?.price?.anchor_resolution_sec, 300),
    },
    counterparty: {
      supplyDeviationPct: num(y?.counterparty?.supply_deviation_pct, 20),
      supplyWindowSec: num(y?.counterparty?.supply_window_sec, 21600),
      supplyMinConsecutive: num(y?.counterparty?.supply_min_consecutive, 2),
    },
    apyRef: (y?.apy_ref && typeof y.apy_ref === "object" ? y.apy_ref : {}) as Record<string, number>,
  };
}

export interface SquadsWatchConfig {
  pollIntervalSec: number;
  watch: { multisig: string; label: string }[];
}

/** The multisig watch list for the pending-tx scanner (config/squads.yaml). */
export function loadSquadsConfig(root = process.cwd()): SquadsWatchConfig {
  try {
    const y: any = parseYaml(readFileSync(resolve(root, "config/squads.yaml"), "utf8"));
    const watch = Array.isArray(y?.watch)
      ? y.watch.filter((w: any) => w?.multisig && w.multisig !== "TBD").map((w: any) => ({ multisig: String(w.multisig), label: String(w.label ?? w.multisig) }))
      : [];
    return { pollIntervalSec: num(y?.poll_interval_sec, 15), watch };
  } catch {
    return { pollIntervalSec: 15, watch: [] };
  }
}
