/**
 * Deposit and borrow limits set to 0: how a curator closes a market without pausing it. It traps
 * nobody (withdrawals and repayments stay open), so it alerts the team and never exits.
 *
 * A limit that is normally 0 isn't watched: collateral can't be borrowed, so its borrow limit is
 * always 0. Watched are the deposits of our reserves and of their collateral, the borrows of our
 * reserves, and the same for the loop markets the vault isn't in (config/sentry.yaml).
 */
import type { RawAccount } from "./rpc.js";
import type { Universe } from "./universe.js";
import type { LoopMarket } from "./config.js";
import type { Alerts } from "./alerts.js";
import { decodeMarket, decodeReserveDetail } from "./decode.js";
import { logger } from "./logger.js";

/** The reserves whose limits matter. */
export interface LimitTargets {
  deposit: Set<string>;
  borrow: Set<string>;
}

export function limitTargets(u: Pick<Universe, "marketPosition" | "collateral">, loops: LoopMarket[]): LimitTargets {
  const lent = [...[...u.marketPosition.values()].map((p) => p.reserve), ...loops.map((l) => l.debt)];
  const collateral = [...u.collateral.map((c) => c.reserve), ...loops.map((l) => l.collateral)];
  return { deposit: new Set([...lent, ...collateral]), borrow: new Set(lent) };
}

export class LimitsMonitor {
  private readonly closed = new Set<string>(); // logged once, not every cycle: a closed market can stay closed for months

  constructor(
    private readonly u: Universe,
    private readonly loops: LoopMarket[],
    private readonly alerts: Pick<Alerts, "report">,
  ) {}

  /** What the next cycle has to read. */
  addresses(): string[] {
    return [...this.u.markets, ...this.loops.map((l) => l.market), ...limitTargets(this.u, this.loops).deposit];
  }

  async runOnce(accts: Map<string, RawAccount | null>): Promise<void> {
    const { deposit, borrow } = limitTargets(this.u, this.loops);
    for (const address of deposit) {
      const raw = accts.get(address);
      if (!raw) continue; // unread: neither starts nor ends an alert
      const r = decodeReserveDetail(address, raw.data);
      const market = accts.get(r.market);
      const name = (market && decodeMarket(market.data).name) || `Market ${r.market.slice(0, 6)}…`;
      this.report(`deposit_limit_zero:${address}`, r.depositLimitZero, `${name}: ${r.symbol} deposits are closed (limit set to 0)`);
      if (borrow.has(address)) this.report(`borrow_limit_zero:${address}`, r.borrowLimitZero, `${name}: ${r.symbol} borrowing is closed (limit set to 0)`);
    }
  }

  private report(key: string, closed: boolean, title: string): void {
    if (closed && !this.closed.has(key)) logger.warn({ event: key }, title);
    if (closed) this.closed.add(key);
    else this.closed.delete(key);
    this.alerts.report(key, closed, title, "", { remind: false });
  }
}
