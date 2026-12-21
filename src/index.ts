/**
 * Sentry entrypoint. Root input = a single vault address (SENTRY_VAULT). We derive the whole
 * universe on-chain, then run three independent category loops (MARKET 4s / PRICE 8s /
 * TOKEN 5s) + the Squads pending-tx scanner, each reading only the data it needs. Modes:
 * observe (default) / dry-run / live. Graceful shutdown, kill switch, heartbeat.
 */
import { loadConfig, loadSettings, loadSquadsConfig } from "./config.js";
import { Rpc, ResilientRpc } from "./rpc.js";
import { buildUniverse } from "./universe.js";
import { MarketMonitor } from "./market-monitor.js";
import { PriceMonitor } from "./price-monitor.js";
import { CounterpartyMonitor } from "./counterparty-monitor.js";
import { SquadsMonitor } from "./squads-monitor.js";
import { Executor } from "./executor.js";
import { Alerts } from "./alerts.js";
import { Notifier } from "./notifier.js";
import { StatusFile } from "./status.js";
import { logger } from "./logger.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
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
  const market = new MarketMonitor(universe, rpc, s, executor, ANOMALIES, status, alerts);
  const price = new PriceMonitor(universe, rpc, s, executor, ANOMALIES, ANCHORS, status, alerts);
  const counterparty = new CounterpartyMonitor(universe, rpc, s, executor, ANOMALIES, SUPPLY_WINDOW, status, alerts);

  const sq = loadSquadsConfig();
  const squads = sq.watch.length > 0 ? new SquadsMonitor(primary, { ...sq, klendProgramId: cfg.klendProgramId }, universe, status, notifier) : null;

  if (once) {
    await market.runOnce();
    await price.runOnce();
    await counterparty.runOnce();
    if (squads) await squads.runOnce();
    logger.flush?.();
    await sleep(300);
    return;
  }

  let running = true;
  const stop = (sig: string) => {
    logger.info({ sig }, "graceful shutdown — stopping loops");
    running = false;
  };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));

  const loop = async (name: string, fn: () => Promise<void>, sec: number) => {
    while (running) {
      try {
        await fn();
      } catch (e) {
        logger.error({ loop: name, err: (e as Error).message }, `${name} loop cycle failed`);
      }
      await sleep(sec * 1000);
    }
  };

  // Slow re-derivation: new markets, reserves and allocations are picked up without a restart. The
  // monitors share this object; if the derivation fails they keep the previous one.
  const refreshLoop = loop(
    "universe-refresh",
    async () => {
      await sleep(s.freq.reserveRefreshSec * 1000); // just derived at startup
      if (running) Object.assign(universe, await deriveUniverse());
    },
    0,
  );
  const heartbeat = loop("heartbeat", async () => notifier.heartbeat(`alive — mode=${cfg.mode}, ${universe.markets.length} markets, ${universe.collateral.length} tokens`), s.freq.heartbeatSec);

  await Promise.all([
    loop("market", () => market.runOnce(), s.freq.marketSec),
    loop("price", () => price.runOnce(), s.freq.priceSec),
    loop("counterparty", () => counterparty.runOnce(), s.freq.counterpartySec),
    squads ? loop("squads", () => squads.runOnce(), s.freq.squadsSec) : Promise.resolve(),
    refreshLoop,
    heartbeat,
  ]);
}

main().catch((e) => {
  logger.error({ err: (e as Error).message }, "fatal");
  process.exit(1);
});
