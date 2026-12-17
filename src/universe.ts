/**
 * Universe derivation — the single root input is the vault address. From it we derive, on
 * chain, EVERYTHING monitorable:
 *   - our positions = the reserves the vault is actually allocated to (targetWeight > 0),
 *     their lending markets, and the base mint (our exit targets);
 *   - per market, the FULL reserve set (getProgramAccounts — startup + slow refresh only);
 *   - the collateral tokens = each market's non-base reserves with non-zero size + a Scope
 *     feed (these are the Category-2/3 targets). Zero-exposure reserves are dropped.
 */
import type { Rpc } from "./rpc.js";
import { decodeVault } from "./vault.js";
import { decodeReserveDetail, type ReserveDetail } from "./decode.js";
import { TOKEN_2022_PROGRAM } from "./token.js";

export interface CollateralToken {
  symbol: string;
  mint: string;
  reserve: string;
  market: string;
  scopeFeed: string;
  priceChain: number[];
  twapChain: number[];
  liquiditySupplyVault: string;
  isToken2022: boolean;
  apyRef: number;
}

export interface OurPosition {
  reserve: string; // OUR reserve in the market (exit target)
  ctokens: bigint; // our cToken allocation (≈ underlying position, for the cap-residual check)
}

export interface Universe {
  vault: string;
  baseMint: string;
  allocationAdmin: string;
  markets: string[];
  marketPosition: Map<string, OurPosition>; // market → our reserve + size
  marketReserves: Map<string, string[]>; // market → all reserve addresses (slow-refreshed)
  collateral: CollateralToken[];
}

/** Re-enumerate each market's full reserve set (slow cadence — catches newly-added reserves). */
export async function refreshMarketReserves(rpc: Rpc, klendProgramId: string, markets: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const m of markets) {
    const accts = await rpc.getReservesForMarket(klendProgramId, m);
    out.set(m, accts.map((a) => a.address));
  }
  return out;
}

export interface UniverseOptions {
  apyRef: Record<string, number>;
  minCollateralUi: number;
  extraReserves: string[]; // our reserves to pre-watch even if the vault isn't allocated yet
  collateralAllowlist: Record<string, string[]>; // market → mints to monitor (others ignored)
}

export async function buildUniverse(rpc: Rpc, klendProgramId: string, vault: string, opts: UniverseOptions): Promise<Universe> {
  const { apyRef, minCollateralUi, extraReserves, collateralAllowlist } = opts;
  const vAcct = (await rpc.getMultiple([vault])).get(vault) ?? null;
  const v = decodeVault(vAcct);
  if (!v) throw new Error(`${vault} is not a decodable Kamino vault`);

  // Our positions = reserves with non-zero target weight (drops dust/wind-down allocations),
  // plus any explicitly pre-watched extra reserves (monitored with a 0 position until allocated).
  const ourReserveAddrs = [...new Set([...v.allocations.filter((a) => a.weight > 0n).map((a) => a.reserve), ...extraReserves])];
  if (ourReserveAddrs.length === 0) throw new Error("vault has no non-zero allocations");

  const ctokensByReserve = new Map(v.allocations.map((a) => [a.reserve, a.ctokenAllocation]));
  const ourAccts = await rpc.getMultiple(ourReserveAddrs);
  const marketPosition = new Map<string, OurPosition>();
  for (const addr of ourReserveAddrs) {
    const raw = ourAccts.get(addr);
    if (!raw) continue;
    const d = decodeReserveDetail(addr, raw.data);
    marketPosition.set(d.market, { reserve: addr, ctokens: ctokensByReserve.get(addr) ?? 0n });
  }
  const baseMint = v.tokenMint;
  const markets = [...marketPosition.keys()];

  // Full reserve set per market, then the collateral tokens (non-base, non-zero, Scope-priced).
  const marketReserves = await refreshMarketReserves(rpc, klendProgramId, markets);
  const allReserveAddrs = [...new Set([...marketReserves.values()].flat())];
  const allAccts = await rpc.getMultiple(allReserveAddrs);
  const collateralReserves: ReserveDetail[] = [];
  for (const addr of allReserveAddrs) {
    const raw = allAccts.get(addr);
    if (!raw) continue;
    const d = decodeReserveDetail(addr, raw.data);
    // Size = deposited (available + borrowed-underlying). borrowedAmountSf is scaled by 2^60.
    const sizeUi = Number(d.availableAmount + (d.borrowedScaled >> 60n)) / 10 ** d.mintDecimals;
    const allow = collateralAllowlist[d.market];
    const allowed = !allow || allow.includes(d.liquidityMint);
    if (d.liquidityMint !== baseMint && sizeUi >= minCollateralUi && d.scopeFeed !== "" && allowed) collateralReserves.push(d);
  }

  // Classify each collateral mint's token program (Token-2022 → has lock-state extensions).
  const mints = [...new Set(collateralReserves.map((r) => r.liquidityMint))];
  const mintAccts = await rpc.getMultiple(mints);
  const isT22 = new Map<string, boolean>();
  for (const m of mints) isT22.set(m, (mintAccts.get(m)?.owner ?? "") === TOKEN_2022_PROGRAM);

  const collateral: CollateralToken[] = collateralReserves.map((r) => ({
    symbol: r.symbol,
    mint: r.liquidityMint,
    reserve: r.address,
    market: r.market,
    scopeFeed: r.scopeFeed,
    priceChain: r.priceChain,
    twapChain: r.twapChain,
    liquiditySupplyVault: r.liquiditySupplyVault,
    isToken2022: isT22.get(r.liquidityMint) ?? false,
    apyRef: apyRef[r.liquidityMint] ?? 0,
  }));

  return { vault, baseMint, allocationAdmin: v.allocationAdmin, markets, marketPosition, marketReserves, collateral };
}
