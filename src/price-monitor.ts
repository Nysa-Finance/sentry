/**
 * Category 2 — ORACLE / PRICING. SCOPE-ONLY. Per collateral token, reads the
 * reserve's configured Scope price:
 *   - Kamino circuit breaker: raw Scope price == 0 ⇒ breaker tripped ⇒ Exit (confirmed on 2nd RPC).
 *   - RR vs expected: real (Scope) vs expected = anchor × (1 + apy·Δdays/365); Exit if ≥ rrDropPct
 *     below expected, on min_consecutive readings + a 2nd-RPC confirm.
 */
import type { RawAccount, ResilientRpc } from "./rpc.js";
import type { Settings } from "./config.js";
import type { Universe } from "./universe.js";
import { readScopePrice } from "./scope.js";
import { evalExpectedRr, type RrAnchor } from "./detectors/expected-rr.js";
import { loadAnchors, saveAnchors, appendSample, pruneSeries, pickAnchor, type RrHistoryStore } from "./anchors.js";
import { appendAnomaly } from "./anomaly-store.js";
import { catline } from "./catlog.js";
import type { Alerts } from "./alerts.js";
import { Executor } from "./executor.js";
import { worst, type FeedStatus, type StatusFile } from "./status.js";

export class PriceMonitor {
  private readonly history: RrHistoryStore;
  private readonly streak = new Map<string, number>();

  constructor(
    private readonly u: Universe,
    private readonly rpc: ResilientRpc,
    private readonly s: Settings,
    private readonly exec: Executor,
    private readonly anomaliesPath: string,
    private readonly anchorsPath: string,
    private readonly status: StatusFile,
    private readonly alerts: Alerts,
  ) {
    this.history = loadAnchors(anchorsPath);
  }

  /** What the next cycle has to read. */
  addresses(): string[] {
    return this.u.collateral.map((c) => c.scopeFeed);
  }

  async runOnce(accts: Map<string, RawAccount | null>, now: number): Promise<void> {
    const read: [string, FeedStatus][] = [];

    for (const c of this.u.collateral) {
      const target = this.u.marketPosition.get(c.market)!.reserve;
      const raw = accts.get(c.scopeFeed);
      // Unverified until a branch below says otherwise.
      const f: FeedStatus = { symbol: c.symbol, breaker: null, deviates: null, expected: null, current: null };
      read.push([c.mint, f]);
      const alertBreaker = () => this.alerts.report(`kamino_breaker:${c.reserve}`, f.breaker, `${c.symbol}: Kamino's price breaker has tripped`);
      const alertDeviation = (detail: string) => this.alerts.report(`rr_vs_expected:${c.reserve}`, f.deviates, `${c.symbol}: price at least ${this.s.price.rrDropPct}% below expected`, detail);
      if (!raw) {
        catline({ category: "PRICE FEEDS", event: "scope read", subject: c.symbol, status: "DEGRADED" });
        continue;
      }
      const sp = readScopePrice(raw.data, c.priceChain);

      // Kamino breaker — raw Scope price is 0 while the circuit breaker is tripped.
      if (sp.tripped) {
        if (await this.confirmTripped(c.scopeFeed, c.priceChain)) {
          f.breaker = true;
          alertBreaker();
          catline({ category: "PRICE FEEDS", event: "kamino_breaker", subject: c.symbol, detail: "Scope price = 0", status: "TRIGGERED" });
          this.anomaly(c.symbol, c.market, "kamino_breaker", { scopePrice: 0 });
          await this.exec.exit({ category: "PRICE", detector: "kamino_breaker", subject: c.symbol, market: c.market, targetReserve: target, reason: "Kamino Scope circuit breaker tripped (price=0)" });
        }
        continue;
      }
      if (sp.missing || sp.price == null) {
        catline({ category: "PRICE FEEDS", event: "scope chain", subject: c.symbol, status: "DEGRADED" });
        continue;
      }
      f.breaker = false;
      alertBreaker();
      const fresh = sp.tsSec != null && now - sp.tsSec <= this.s.price.maxStalenessSec;
      if (!fresh) {
        catline({ category: "PRICE FEEDS", event: "stale", subject: c.symbol, detail: `age ${sp.tsSec ? now - sp.tsSec : "?"}s`, status: "DEGRADED" });
        continue;
      }

      f.current = sp.price;

      // Anchor = the RR from ~anchor_lookback_sec ago (a past point, from the rolling history).
      const maxAge = this.s.price.anchorLookbackSec * 1.2;
      const hist = pruneSeries(this.history[c.mint] ?? [], now, maxAge);
      const anchor = pickAnchor(hist, now, this.s.price.anchorLookbackSec);
      // Record the current reading (resolution-gated) + persist, then evaluate.
      this.history[c.mint] = appendSample(hist, { rr: sp.price, ts: now }, this.s.price.anchorResolutionSec);
      saveAnchors(this.anchorsPath, this.history);

      if (!anchor) {
        const haveH = hist.length ? ((now - hist[0]!.ts) / 3600).toFixed(1) : "0";
        catline({ category: "PRICE FEEDS", event: "rr_vs_expected", subject: c.symbol, detail: `rr=${sp.price.toFixed(6)} (history ${haveH}h/${(this.s.price.anchorLookbackSec / 3600).toFixed(0)}h)`, status: "WARMUP" });
        continue;
      }
      const r = evalExpectedRr({ realRr: sp.price, anchor, nowSec: now, apyRef: c.apyRef, rrDropPct: this.s.price.rrDropPct });
      const breach = r.status === "breach";
      f.expected = r.expectedRr;
      if (!breach) f.deviates = false;
      const n = breach ? (this.streak.get(c.mint) ?? 0) + 1 : 0;
      this.streak.set(c.mint, n);
      const ageH = ((now - anchor.ts) / 3600).toFixed(1);
      const detail = `rr=${sp.price.toFixed(6)} vs exp=${r.expectedRr?.toFixed(6)} [${fmtPct(r.dropPct)}, anchor ${ageH}h ago]`;

      if (breach && n >= this.s.price.minConsecutive && (await this.confirmDrop(c, anchor, now))) {
        f.deviates = true;
        alertDeviation(detail);
        catline({ category: "PRICE FEEDS", event: "rr_vs_expected", subject: c.symbol, detail, status: "TRIGGERED" });
        this.anomaly(c.symbol, c.market, "rr_vs_expected", { real: sp.price, expected: r.expectedRr, dropPct: r.dropPct, anchorRr: anchor.rr, anchorAgeH: ageH });
        await this.exec.exit({ category: "PRICE", detector: "rr_vs_expected", subject: c.symbol, market: c.market, targetReserve: target, reason: `RR ${detail} ≥ ${this.s.price.rrDropPct}% below expected` });
      } else {
        alertDeviation(detail);
        catline({ category: "PRICE FEEDS", event: "rr_vs_expected", subject: c.symbol, detail, status: breach ? "WARMUP" : "OK" });
      }
    }

    const entries: Record<string, FeedStatus> = {};
    for (const [mint, f] of read) {
      const o = entries[mint];
      entries[mint] = o ? { ...f, breaker: worst(f.breaker, o.breaker), deviates: worst(f.deviates, o.deviates) } : f;
    }
    this.status.publish("feeds", entries, now);
  }

  private async confirmTripped(feed: string, chain: number[]): Promise<boolean> {
    try {
      const raw = (await this.rpc.confirm([feed])).get(feed);
      return raw ? readScopePrice(raw.data, chain).tripped : false;
    } catch {
      return false;
    }
  }

  private async confirmDrop(c: Universe["collateral"][number], anchor: RrAnchor, now: number): Promise<boolean> {
    try {
      const raw = (await this.rpc.confirm([c.scopeFeed])).get(c.scopeFeed);
      if (!raw) return false;
      const sp = readScopePrice(raw.data, c.priceChain);
      if (sp.price == null) return false;
      return evalExpectedRr({ realRr: sp.price, anchor, nowSec: now, apyRef: c.apyRef, rrDropPct: this.s.price.rrDropPct }).status === "breach";
    } catch {
      return false;
    }
  }

  private anomaly(subject: string, market: string, event: string, evidence: Record<string, unknown>): void {
    appendAnomaly(this.anomaliesPath, { ts: new Date().toISOString(), category: "PRICE", subject, market, event, evidence });
  }
}

/** Signed deviation vs expected: − = real is below expected (a drop), + = above. */
function fmtPct(dropPct: number | null): string {
  if (dropPct == null) return "n/a";
  return `${dropPct >= 0 ? "−" : "+"}${Math.abs(dropPct).toFixed(2)}%`;
}
