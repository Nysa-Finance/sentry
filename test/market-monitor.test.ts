import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAddressDecoder, getAddressEncoder, address } from "@solana/kit";
import { describe, it, expect } from "vitest";
import { LendingMarket, Reserve } from "@kamino-finance/klend-sdk/dist/@codegen/klend/accounts/index.js";
import type { RawAccount } from "../src/rpc.js";
import type { Universe } from "../src/universe.js";
import type { Executor } from "../src/executor.js";
import type { StatusFile } from "../src/status.js";
import type { Alerts } from "../src/alerts.js";
import { MarketMonitor } from "../src/market-monitor.js";
import { loadSettings } from "../src/config.js";

const key = (n: number) => String(getAddressDecoder().decode(new Uint8Array(32).fill(n)));
const [MARKET, OURS] = [key(1), key(2)];
// The Plume Vaults Market on 2026-12-31: another vault took 804,115 USDC out of a 1,000,000 USDC hourly cap.
const START = Date.parse("2026-12-31T07:57:02Z") / 1000;
const POSITION = 166_047_261_423n;

function accounts(currentTotal: string): Map<string, RawAccount> {
  const market = Buffer.alloc(8 + LendingMarket.layout.span);
  LendingMarket.discriminator.copy(market);
  const reserve = Buffer.alloc(8 + Reserve.layout.span);
  Reserve.discriminator.copy(reserve);
  Buffer.from(getAddressEncoder().encode(address(MARKET)) as Uint8Array).copy(reserve, 32);
  const r = Reserve.decode(reserve);
  const BN = r.config.depositLimit.constructor as new (n: string) => typeof r.config.depositLimit;
  Object.assign(r.liquidity, { mintDecimals: new BN("6") });
  Object.assign(r.config.tokenInfo, { name: [...Buffer.from("USDC".padEnd(32, "\0"))] });
  Object.assign(r.config.depositWithdrawalCap, {
    configCapacity: new BN("1000000000000"),
    currentTotal: new BN(currentTotal),
    lastIntervalStartTimestamp: new BN(String(START)),
    configIntervalLengthSeconds: new BN("3600"),
  });
  Reserve.layout.encode(r, reserve, 8);
  return new Map([[MARKET, { address: MARKET, owner: key(9), data: market }], [OURS, { address: OURS, owner: key(9), data: reserve }]]);
}

/** One cycle, `sec` after the window started: the cap alert and the exits asked for. */
async function cycle(currentTotal: string, sec: number, position = POSITION) {
  const universe = { markets: [MARKET], marketReserves: new Map([[MARKET, [OURS]]]), marketPosition: new Map([[MARKET, { reserve: OURS, ctokens: position }]]) } as unknown as Universe;
  const exits: string[] = [];
  let alert: { state: unknown; detail: string | undefined } | undefined;
  const monitor = new MarketMonitor(
    universe,
    loadSettings(),
    { exit: async (d: { detector: string }) => void exits.push(d.detector) } as unknown as Executor,
    join(mkdtempSync(join(tmpdir(), "sentry-")), "anomalies.jsonl"),
    { publish: () => {} } as unknown as StatusFile,
    { report: (k: string, state: unknown, _title: string, detail?: string) => void (k.startsWith("withdrawal_cap") && (alert = { state, detail })) } as unknown as Alerts,
  );
  await monitor.runOnce(accounts(currentTotal), START + sec);
  return { alert, exits };
}

describe("withdrawal cap", () => {
  it("alerts in plain figures while the window is open", async () => {
    expect(await cycle("804114944416", 3599)).toEqual({
      alert: { state: true, detail: "195,885 USDC can still be withdrawn until 08:57 UTC, our position is about 166,047 USDC" },
      exits: ["withdrawal_cap"],
    });
  });

  it("ignores the stale counter once the window has ended", async () => {
    expect(await cycle("804114944416", 3600)).toEqual({ alert: { state: false, detail: undefined }, exits: [] });
  });

  it("still alerts after the window when the whole cap is too small for our position", async () => {
    expect((await cycle("804114944416", 3600, 700_000_000_000n)).alert).toEqual({
      state: true,
      detail: "1,000,000 USDC can still be withdrawn, our position is about 700,000 USDC",
    });
  });

  it("stays quiet with room to spare, or with more deposits than withdrawals", async () => {
    expect((await cycle("65650064856", 60)).exits).toEqual([]);
    expect((await cycle("-5670747", 60)).exits).toEqual([]);
  });
});
