/**
 * Category 1 — MARKET UPDATES (every market_sec). For each market the vault is allocated to,
 * reads the market + ALL its reserves (one batched call; the universe is re-derived on a slow
 * cadence, not each cycle). Any leading pause/restriction → Exit our USDC
 * from that market. `market_emergency` is exit-impossible → alert only.
 */
import type { ResilientRpc } from "./rpc.js";
import type { Settings } from "./config.js";
import type { Universe } from "./universe.js";
import { decodeMarket, decodeReserveDetail, type ReserveDetail } from "./decode.js";
import { appendAnomaly } from "./anomaly-store.js";
import { catline } from "./catlog.js";
import type { Alerts } from "./alerts.js";
import { Executor } from "./executor.js";
import type { MarketStatus, StatusFile } from "./status.js";

export class MarketMonitor {
  constructor(
    private readonly u: Universe,
    private readonly rpc: ResilientRpc,
    private readonly s: Settings,
    private readonly exec: Executor,
    private readonly anomaliesPath: string,
    private readonly status: StatusFile,
    private readonly alerts: Alerts,
  ) {}

  async runOnce(): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    const entries: Record<string, MarketStatus> = {};
    const allReserves = [...new Set([...this.u.marketReserves.values()].flat())];
    const accts = await this.rpc.read([...this.u.markets, ...allReserves]);

    for (const market of this.u.markets) {
      const mraw = accts.get(market);
      const pos = this.u.marketPosition.get(market)!;
      if (!mraw) {
        catline({ category: "MARKET", event: "market account", subject: short(market), status: "DEGRADED" });
        continue;
      }
      const mf = decodeMarket(mraw.data);
      const reserves: ReserveDetail[] = [];
      const addrs = this.u.marketReserves.get(market) ?? [];
      for (const addr of addrs) {
        const raw = accts.get(addr);
        if (raw) reserves.push(decodeReserveDetail(addr, raw.data));
      }
      const paused = reserves.filter((r) => r.emergencyMode);
      const allRead = addrs.length > 0 && reserves.length === addrs.length;
      entries[market] = {
        reservePaused: paused.length > 0 ? true : allRead ? false : null,
        borrowPaused: mf.borrowDisabled,
        liquidationsPaused: mf.liquidationsDisabled,
        paused: mf.emergencyMode,
      };

      const name = mf.name || `Market ${short(market)}`;
      const alert = (event: string, state: boolean, title: string, detail?: string) => this.alerts.report(`${event}:${market}`, state, `${name}: ${title}`, detail);
      alert("market_emergency", mf.emergencyMode, "the whole market is PAUSED, withdrawals included");
      if (mf.emergencyMode) {
        catline({ category: "MARKET", event: "market_emergency", subject: short(market), detail: "FROZEN — exit impossible", status: "TRIGGERED" });
        this.anomaly(market, "market_emergency", { marketEmergency: true });
        continue;
      }

      alert("borrow_paused", mf.borrowDisabled, "borrowing is paused");
      alert("liquidations_disabled", mf.liquidationsDisabled, "liquidations are paused");
      for (const r of reserves) {
        this.alerts.report(`reserve_paused:${r.address}`, r.emergencyMode, `${name}: the ${r.symbol} reserve is paused`);
        this.alerts.report(`reserve_obsolete:${r.address}`, r.status === 1, `${name}: the ${r.symbol} reserve is obsolete (reduce-only)`);
      }

      const reasons: { event: string; detail: string }[] = [];
      if (paused.length) reasons.push({ event: "reserve_paused", detail: paused.map((r) => r.symbol).join(",") });
      const obsolete = reserves.filter((r) => r.status === 1);
      if (obsolete.length) reasons.push({ event: "reserve_obsolete", detail: obsolete.map((r) => r.symbol).join(",") });
      if (mf.borrowDisabled) reasons.push({ event: "borrow_paused", detail: "market-level" });
      if (mf.liquidationsDisabled) reasons.push({ event: "liquidations_disabled", detail: "market-level" });

      // Withdrawal cap on OUR reserve: residual < mult × our position ⇒ cap would impede exit.
      const our = reserves.find((r) => r.address === pos.reserve);
      if (our && our.cap.intervalSec > 0n && our.cap.capacity > 0n) {
        const residual = our.cap.capacity - our.cap.currentTotal;
        const mult = this.s.market.withdrawalCapResidualMult;
        // residual < mult × ctokens, in integers: residual·den < ctokens·(mult·den)
        const den = 1000n;
        if (residual * den < pos.ctokens * BigInt(Math.round(mult * 1000))) {
          reasons.push({ event: "withdrawal_cap", detail: `residual ${residual} < ${mult}×${pos.ctokens}` });
        }
      }

      const cap = reasons.find((r) => r.event === "withdrawal_cap");
      if (our) alert("withdrawal_cap", cap !== undefined, "the withdrawal cap is close to our position", cap?.detail);

      if (reasons.length === 0) {
        catline({ category: "MARKET", event: "all flags", subject: short(market), detail: `${reserves.length} reserves`, status: "OK" });
        continue;
      }
      for (const r of reasons) {
        catline({ category: "MARKET", event: r.event, subject: short(market), detail: r.detail, status: "TRIGGERED" });
        this.anomaly(market, r.event, { detail: r.detail });
        await this.exec.exit({ category: "MARKET", detector: r.event, subject: short(market), market, targetReserve: pos.reserve, reason: `${r.event}: ${r.detail}` });
      }
    }
    this.status.publish("markets", entries, now);
  }

  private anomaly(market: string, event: string, evidence: Record<string, unknown>): void {
    appendAnomaly(this.anomaliesPath, { ts: new Date().toISOString(), category: "MARKET", market, event, evidence });
  }
}

const short = (a: string) => `${a.slice(0, 6)}…`;
