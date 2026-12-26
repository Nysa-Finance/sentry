/**
 * Category 3 — COUNTERPARTY RISKS. Per collateral token, on-chain
 * state only:
 *   - token_freeze_lock: reserve liquidity-supply vault FROZEN, or Token-2022 Pausable paused /
 *     DefaultAccountState frozen ⇒ Exit (confirmed on 2nd RPC).
 *   - suspected_minting: mint supply ≥ MA × (1 + deviation_pct/100), INCREASE only ⇒ Exit, on
 *     min_consecutive readings + a 2nd-RPC confirm.
 */
import type { RawAccount, ResilientRpc } from "./rpc.js";
import type { Settings } from "./config.js";
import type { Universe } from "./universe.js";
import { decodeMintSupplyUi, decodeMintLockState, decodeTokenAccountFrozen } from "./token.js";
import { evalFreeze } from "./detectors/freeze.js";
import { evalSupply, type SupplySample } from "./detectors/supply.js";
import { loadSupplyWindows, saveSupplyWindows, pruneWindow, type SupplyWindowStore } from "./supply-store.js";
import { appendAnomaly } from "./anomaly-store.js";
import { catline } from "./catlog.js";
import type { Alerts } from "./alerts.js";
import { Executor } from "./executor.js";
import { worst, type Check, type StatusFile, type TokenStatus } from "./status.js";

export class CounterpartyMonitor {
  private readonly windows: SupplyWindowStore;
  private readonly supplyStreak = new Map<string, number>();

  constructor(
    private readonly u: Universe,
    private readonly rpc: ResilientRpc,
    private readonly s: Settings,
    private readonly exec: Executor,
    private readonly anomaliesPath: string,
    private readonly supplyWindowPath: string,
    private readonly status: StatusFile,
    private readonly alerts: Alerts,
  ) {
    this.windows = loadSupplyWindows(supplyWindowPath);
  }

  /** What the next cycle has to read. */
  addresses(): string[] {
    return this.u.collateral.flatMap((c) => [c.mint, c.liquiditySupplyVault]);
  }

  async runOnce(accts: Map<string, RawAccount | null>, now: number): Promise<void> {
    const entries: Record<string, TokenStatus> = {};
    const report = (c: Universe["collateral"][number], locked: Check, minting: Check, supply = "") => {
      this.alerts.report(`suspected_minting:${c.reserve}`, minting, `${c.symbol}: supply up at least ${this.s.counterparty.supplyDeviationPct}%, suspected minting`, supply);
      const o = entries[c.mint]; // the same token can be collateral in two markets
      entries[c.mint] = { symbol: c.symbol, locked: o ? worst(o.locked, locked) : locked, minting: o ? worst(o.minting, minting) : minting };
    };

    for (const c of this.u.collateral) {
      const target = this.u.marketPosition.get(c.market)!.reserve;
      const mraw = accts.get(c.mint);
      const vraw = accts.get(c.liquiditySupplyVault);

      // ── token_freeze_lock ──
      const lock = mraw ? decodeMintLockState(mraw.data, mraw.owner) : { pausablePaused: null, defaultAccountStateFrozen: null };
      const fr = evalFreeze({
        vaultFrozen: vraw ? decodeTokenAccountFrozen(vraw.data) : null,
        pausablePaused: lock.pausablePaused,
        defaultAccountStateFrozen: lock.defaultAccountStateFrozen,
      });
      let locked: Check = mraw && fr.status === "ok" ? false : null;
      if (fr.status === "active" && (await this.confirmFreeze(c))) {
        locked = true;
        catline({ category: "TOKEN CONTROLS", event: "token_freeze_lock", subject: c.symbol, detail: fr.activeFlags.join(","), status: "TRIGGERED" });
        this.anomaly(c.symbol, c.market, "token_freeze_lock", { activeFlags: fr.activeFlags });
        await this.exec.exit({ category: "TOKEN", detector: "token_freeze_lock", subject: c.symbol, market: c.market, targetReserve: target, reason: `token lock active [${fr.activeFlags.join(", ")}]` });
      } else if (fr.status === "degraded") {
        catline({ category: "TOKEN CONTROLS", event: "token_freeze_lock", subject: c.symbol, status: "DEGRADED" });
      }

      this.alerts.report(`token_freeze_lock:${c.reserve}`, locked, `${c.symbol}: token frozen or locked in its market`, fr.activeFlags.join(", "));

      // ── suspected_minting (supply +deviation_pct, INCREASE only) ──
      if (!mraw) {
        catline({ category: "TOKEN CONTROLS", event: "suspected_minting", subject: c.symbol, status: "DEGRADED" });
        report(c, locked, null);
        continue;
      }
      const supplyUi = decodeMintSupplyUi(mraw.data);
      const prior = pruneWindow(this.windows[c.mint] ?? [], now, this.s.counterparty.supplyWindowSec);
      const sup = evalSupply({ supplyNow: supplyUi, window: prior, nowSec: now, windowSec: this.s.counterparty.supplyWindowSec, deviationPct: this.s.counterparty.supplyDeviationPct, direction: "increase" });
      const breach = sup.status === "breach";
      const n = breach ? (this.supplyStreak.get(c.mint) ?? 0) + 1 : 0;
      this.supplyStreak.set(c.mint, n);
      this.windows[c.mint] = pruneWindow([...prior, { ts: now, supply: supplyUi } as SupplySample], now, this.s.counterparty.supplyWindowSec);
      saveSupplyWindows(this.supplyWindowPath, this.windows);

      const detail = `supply=${supplyUi.toFixed(2)}${sup.ma != null && sup.deviationPct != null ? ` MA=${sup.ma.toFixed(2)} (${sup.deviationPct.toFixed(2)}%)` : ""}`;
      if (breach && n >= this.s.counterparty.supplyMinConsecutive && (await this.confirmSupply(c, prior, now))) {
        report(c, locked, true, detail);
        catline({ category: "TOKEN CONTROLS", event: "suspected_minting", subject: c.symbol, detail, status: "TRIGGERED" });
        this.anomaly(c.symbol, c.market, "suspected_minting", { supply: supplyUi, ma: sup.ma, deviationPct: sup.deviationPct });
        await this.exec.exit({ category: "TOKEN", detector: "suspected_minting", subject: c.symbol, market: c.market, targetReserve: target, reason: `${detail} ≥ ${this.s.counterparty.supplyDeviationPct}% increase` });
      } else {
        report(c, locked, sup.status === "ok" ? false : null);
        catline({ category: "TOKEN CONTROLS", event: "suspected_minting", subject: c.symbol, detail, status: sup.status === "warmup" ? "WARMUP" : "OK" });
      }
    }
    this.status.publish("tokens", entries, now);
  }

  private async confirmFreeze(c: Universe["collateral"][number]): Promise<boolean> {
    try {
      const accts = await this.rpc.confirm([c.mint, c.liquiditySupplyVault]);
      const mraw = accts.get(c.mint);
      const vraw = accts.get(c.liquiditySupplyVault);
      const lock = mraw ? decodeMintLockState(mraw.data, mraw.owner) : { pausablePaused: null, defaultAccountStateFrozen: null };
      return evalFreeze({ vaultFrozen: vraw ? decodeTokenAccountFrozen(vraw.data) : null, pausablePaused: lock.pausablePaused, defaultAccountStateFrozen: lock.defaultAccountStateFrozen }).status === "active";
    } catch {
      return false;
    }
  }

  private async confirmSupply(c: Universe["collateral"][number], prior: SupplySample[], now: number): Promise<boolean> {
    try {
      const raw = (await this.rpc.confirm([c.mint])).get(c.mint);
      if (!raw) return false;
      return evalSupply({ supplyNow: decodeMintSupplyUi(raw.data), window: prior, nowSec: now, windowSec: this.s.counterparty.supplyWindowSec, deviationPct: this.s.counterparty.supplyDeviationPct, direction: "increase" }).status === "breach";
    } catch {
      return false;
    }
  }

  private anomaly(subject: string, market: string, event: string, evidence: Record<string, unknown>): void {
    appendAnomaly(this.anomaliesPath, { ts: new Date().toISOString(), category: "TOKEN", subject, market, event, evidence });
  }
}
