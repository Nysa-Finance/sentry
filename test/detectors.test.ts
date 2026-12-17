import { describe, it, expect } from "vitest";
import { evalExpectedRr } from "../src/detectors/expected-rr.js";
import { evalSupply } from "../src/detectors/supply.js";
import { evalFreeze } from "../src/detectors/freeze.js";
import { readScopePrice } from "../src/scope.js";

describe("rr_vs_expected", () => {
  it("warms up with no anchor", () => {
    expect(evalExpectedRr({ realRr: 1, anchor: null, nowSec: 0, apyRef: 0, rrDropPct: 3 }).status).toBe("warmup");
  });
  it("breaches when real is ≥3% below expected", () => {
    const r = evalExpectedRr({ realRr: 0.96, anchor: { rr: 1, ts: 0 }, nowSec: 0, apyRef: 0, rrDropPct: 3 });
    expect(r.status).toBe("breach");
  });
  it("ok within tolerance", () => {
    expect(evalExpectedRr({ realRr: 0.99, anchor: { rr: 1, ts: 0 }, nowSec: 0, apyRef: 0, rrDropPct: 3 }).status).toBe("ok");
  });
});

describe("suspected_minting (supply, increase-only)", () => {
  const window = [
    { ts: 0, supply: 100 },
    { ts: 100, supply: 100 },
  ];
  it("breaches on a ≥20% increase", () => {
    expect(evalSupply({ supplyNow: 125, window, nowSec: 1000, windowSec: 200, deviationPct: 20, direction: "increase" }).status).toBe("breach");
  });
  it("never breaches on a decrease (upper-side only)", () => {
    expect(evalSupply({ supplyNow: 50, window, nowSec: 1000, windowSec: 200, deviationPct: 20, direction: "increase" }).status).toBe("ok");
  });
});

describe("token_freeze_lock", () => {
  it("active on a frozen vault", () => {
    expect(evalFreeze({ vaultFrozen: true, pausablePaused: false, defaultAccountStateFrozen: null }).status).toBe("active");
  });
  it("active on pausable paused", () => {
    expect(evalFreeze({ vaultFrozen: false, pausablePaused: true, defaultAccountStateFrozen: null }).status).toBe("active");
  });
  it("ok when nothing is locked", () => {
    expect(evalFreeze({ vaultFrozen: false, pausablePaused: false, defaultAccountStateFrozen: false }).status).toBe("ok");
  });
});

describe("scope breaker (price == 0)", () => {
  it("flags tripped when a chain entry value is 0", () => {
    const buf = Buffer.alloc(40 + 56); // header + 1 entry, value 0
    expect(readScopePrice(buf, [0]).tripped).toBe(true);
  });
});
