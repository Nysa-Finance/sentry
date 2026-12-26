import { getAddressDecoder, getAddressEncoder, address } from "@solana/kit";
import { describe, it, expect } from "vitest";
import { LendingMarket, Reserve } from "@kamino-finance/klend-sdk/dist/@codegen/klend/accounts/index.js";
import type { RawAccount } from "../src/rpc.js";
import type { Universe } from "../src/universe.js";
import { LimitsMonitor } from "../src/limits-monitor.js";
import { loadSettings } from "../src/config.js";

const key = (n: number) => String(getAddressDecoder().decode(new Uint8Array(32).fill(n)));
const [MARKET, OURS, COLLATERAL, LOOP_MARKET, LOOP_DEBT, LOOP_COLLATERAL] = [1, 2, 3, 4, 5, 6].map(key) as [string, string, string, string, string, string];

const market = (a: string): RawAccount => {
  const data = Buffer.alloc(8 + LendingMarket.layout.span);
  LendingMarket.discriminator.copy(data);
  return { address: a, owner: key(9), data };
};
/** A reserve with every field 0 except its market and the two limits. */
const reserve = (a: string, of: string, depositLimit: number, borrowLimit: number): RawAccount => {
  const blank = Buffer.alloc(8 + Reserve.layout.span);
  Reserve.discriminator.copy(blank);
  Buffer.from(getAddressEncoder().encode(address(of)) as Uint8Array).copy(blank, 32);
  const r = Reserve.decode(blank);
  const BN = r.config.depositLimit.constructor as new (n: number) => typeof r.config.depositLimit;
  Object.assign(r.config, { depositLimit: new BN(depositLimit), borrowLimit: new BN(borrowLimit) });
  const data = Buffer.from(blank);
  Reserve.layout.encode(r, data, 8);
  return { address: a, owner: key(9), data };
};

/** Reports of one cycle: key → closed. */
async function reports(accounts: RawAccount[]) {
  const universe = { markets: [MARKET], marketPosition: new Map([[MARKET, { reserve: OURS, ctokens: 1n }]]), collateral: [{ reserve: COLLATERAL }] } as unknown as Universe;
  const out: Record<string, unknown> = {};
  const alerts = { report: (k: string, state: unknown) => void (out[k] = state) };
  const monitor = new LimitsMonitor(universe, [{ market: LOOP_MARKET, collateral: LOOP_COLLATERAL, debt: LOOP_DEBT }], alerts);
  const all = new Map(accounts.map((a) => [a.address, a]));
  await monitor.runOnce(new Map(monitor.addresses().map((a) => [a, all.get(a) ?? null])));
  return out;
}

describe("limits set to 0", () => {
  it("alerts on our reserves, their collateral and the loop markets", async () => {
    expect(
      await reports([market(MARKET), market(LOOP_MARKET), reserve(OURS, MARKET, 5, 0), reserve(COLLATERAL, MARKET, 5, 0), reserve(LOOP_DEBT, LOOP_MARKET, 0, 5), reserve(LOOP_COLLATERAL, LOOP_MARKET, 0, 0)]),
    ).toEqual({
      [`deposit_limit_zero:${OURS}`]: false,
      [`borrow_limit_zero:${OURS}`]: true,
      [`deposit_limit_zero:${COLLATERAL}`]: false, // no borrow report: a collateral's borrow limit is always 0
      [`deposit_limit_zero:${LOOP_DEBT}`]: true,
      [`borrow_limit_zero:${LOOP_DEBT}`]: false,
      [`deposit_limit_zero:${LOOP_COLLATERAL}`]: true,
    });
  });
  it("says nothing about a reserve it couldn't read", async () => {
    expect(await reports([market(MARKET)])).toEqual({});
  });
  it("reads the loop markets from the config", () => {
    expect(loadSettings().loopMarkets).toEqual([{ market: expect.any(String), collateral: expect.any(String), debt: expect.any(String) }]);
  });
});
