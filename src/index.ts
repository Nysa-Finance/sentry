/**
 * Sentry entrypoint. Root input = a single vault address (SENTRY_VAULT). We derive the whole
 * universe on-chain, then every cycle_sec read all the accounts in one call and hand them to the
 * MARKET / PRICE / TOKEN monitors and to the Squads pending-tx scanner. Modes:
 * observe (default) / dry-run / live. Graceful shutdown, kill switch, heartbeat.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { loadConfig, loadSettings, loadSquadsConfig } from "./config.js";
import { Rpc, ResilientRpc, type RawAccount } from "./rpc.js";
import { buildUniverse } from "./universe.js";
import { MarketMonitor } from "./market-monitor.js";
import { PriceMonitor } from "./price-monitor.js";
import { CounterpartyMonitor } from "./counterparty-monitor.js";
import { SquadsMonitor } from "./squads-monitor.js";
import { LimitsMonitor, limitTargets } from "./limits-monitor.js";
import { Executor } from "./executor.js";
import { Alerts } from "./alerts.js";
import { describeChecks, serveCommands } from "./commands.js";
import { decodeMarket } from "./decode.js";
import { Notifier } from "./notifier.js";
import { StatusFile } from "./status.js";
import { logger } from "./logger.js";

const ANOMALIES = "./data/anomalies.json";
const ANCHORS = "./data/anchors.json";
const ALERTS = "./data/alerts.json";
const SUPPLY_WINDOW = "./data/supply-window.json";

async function main(): Promise<void> {
  const once = process.argv.includes("--once");
  try {
    process.loadEnvFile(".env");
  } catch {
    /* rely on ambient env */
  }
  const cfg = loadConfig();
  const s = loadSettings();

  const primary = new Rpc(cfg.rpcUrl, cfg.commitment);
  const secondary = cfg.confirmRpcUrl ? new Rpc(cfg.confirmRpcUrl, cfg.commitment) : null;
  const rpc = new ResilientRpc(primary, secondary);
  if (!secondary) logger.warn("SENTRY_RPC_URL_2 not set — Exit confirm re-reads + failover use the PRIMARY only.");

  logger.info({ vault: cfg.vault, mode: cfg.mode, commitment: cfg.commitment }, `Sentry starting — mode=${cfg.mode.toUpperCase()} (root vault ${cfg.vault.slice(0, 6)}…)`);

  const deriveUniverse = () =>
    buildUniverse(primary, cfg.klendProgramId, cfg.vault, {
      apyRef: s.apyRef,
      minCollateralUi: s.minCollateralUi,
      extraReserves: s.extraReserves,
      collateralAllowlist: s.collateralAllowlist,
    });
  const universe = await deriveUniverse();
  logger.info(
    { baseMint: universe.baseMint, markets: universe.markets, collateral: universe.collateral.map((c) => `${c.symbol}@${c.market.slice(0, 6)}…`), positions: [...universe.marketPosition].map(([m, p]) => `${m.slice(0, 6)}…:${p.reserve.slice(0, 6)}…`) },
    `Universe: ${universe.markets.length} market(s), ${universe.collateral.length} collateral token(s) [${universe.collateral.map((c) => c.symbol).join(", ")}]`,
  );

  const notifier = new Notifier(cfg.telegram);
  const alerts = new Alerts(notifier, ALERTS);
  const executor = new Executor(cfg, rpc, alerts);

  const status = new StatusFile(cfg.statusFile);
  const market = new MarketMonitor(universe, s, executor, ANOMALIES, status, alerts);
  const price = new PriceMonitor(universe, rpc, s, executor, ANOMALIES, ANCHORS, status, alerts);
  const counterparty = new CounterpartyMonitor(universe, rpc, s, executor, ANOMALIES, SUPPLY_WINDOW, status, alerts);

  const limits = new LimitsMonitor(universe, s.loopMarkets, alerts);

  const sq = loadSquadsConfig();
  const squads = sq.watch.length > 0 ? new SquadsMonitor(rpc, { ...sq, klendProgramId: cfg.klendProgramId }, universe, status, notifier, () => limitTargets(universe, s.loopMarkets)) : null;

  const monitors = Object.entries({ market, price, counterparty, limits, ...(squads && { squads }) });
  /** RPC providers bill per call, not per account: every check shares one read (up to 100 accounts per call). */
  let accts = new Map<string, RawAccount | null>();
  const cycle = async () => {
    const now = Math.floor(Date.now() / 1000);
    accts = await rpc.read([...new Set(monitors.flatMap(([, m]) => m.addresses()))]);
    await Promise.all(
      monitors.map(([name, m]) => m.runOnce(accts, now).catch((e: Error) => logger.error({ monitor: name, err: e.message }, `${name} checks failed`))),
    );
  };

  if (once) {
    await cycle();
    logger.flush?.();
    await sleep(300);
    return;
  }

  const stopping = new AbortController();
  /** Ends at once when Sentry is asked to stop: the slow re-derivation waits half an hour. */
  const wait = (sec: number) => sleep(sec * 1000, undefined, { signal: stopping.signal }).catch(() => {});
  const stop = (sig: string) => {
    logger.info({ sig }, "graceful shutdown — stopping loops");
    stopping.abort();
  };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));

  const loop = async (name: string, fn: () => Promise<void>, sec: number) => {
    while (!stopping.signal.aborted) {
      try {
        await fn();
      } catch (e) {
        logger.error({ loop: name, err: (e as Error).message }, `${name} loop cycle failed`);
      }
      await wait(sec);
    }
  };

  // Slow re-derivation: new markets, reserves and allocations are picked up without a restart. The
  // monitors share this object; if the derivation fails they keep the previous one.
  const refreshLoop = loop(
    "universe-refresh",
    async () => {
      await wait(s.freq.reserveRefreshSec); // just derived at startup
      if (!stopping.signal.aborted) Object.assign(universe, await deriveUniverse());
    },
    0,
  );
  const heartbeat = loop("heartbeat", async () => notifier.heartbeat(`alive — mode=${cfg.mode}, ${universe.markets.length} markets, ${universe.collateral.length} tokens`), s.freq.heartbeatSec);

  const marketName = (market: string) => {
    const raw = accts.get(market);
    return (raw && decodeMarket(raw.data).name) || `Market ${market.slice(0, 6)}…`;
  };
  const checks = () => describeChecks({ universe, settings: s, multisigs: sq.watch.map((w) => w.label), mode: cfg.mode, marketName });

  await Promise.all([
    loop("cycle", cycle, s.freq.cycleSec),
    refreshLoop,
    heartbeat,
    cfg.telegram && serveCommands(cfg.telegram, checks, stopping.signal),
  ]);
}

main().catch((e) => {
  logger.error({ err: (e as Error).message }, "fatal");
  process.exit(1);
});
