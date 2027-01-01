/**
 * Decode Kamino LendingMarket + Reserve accounts into the flag views Sentry needs.
 * Deep imports only (the root barrel pulls Orca and crashes — see docs/DECISIONS/0005).
 */
import { LendingMarket, Reserve } from "@kamino-finance/klend-sdk/dist/@codegen/klend/accounts/index.js";
import type { ReserveView } from "./types.js";

export interface MarketFlags {
  name: string; // empty if never set
  admin: string; // lendingMarketOwner
  emergency: string; // emergencyCouncil
  emergencyMode: boolean;
  borrowDisabled: boolean;
  liquidationsDisabled: boolean;
}

function bytesToString(bytes: number[]): string {
  return Buffer.from(bytes).toString("utf8").replace(/\0.*$/s, "").trim();
}

export function decodeMarket(data: Buffer): MarketFlags {
  const m = LendingMarket.decode(data);
  return {
    name: bytesToString(m.name),
    admin: String(m.lendingMarketOwner),
    emergency: String(m.emergencyCouncil),
    emergencyMode: m.emergencyMode !== 0,
    borrowDisabled: m.borrowDisabled !== 0,
    liquidationsDisabled: m.priceTriggeredLiquidationDisabled !== 0,
  };
}

/** Human-readable reserve symbol from TokenInfo.name, falling back to the short address. */
export function reserveSymbol(data: Buffer, addr: string): string {
  const name = bytesToString(Reserve.decode(data).config.tokenInfo.name);
  return name.length > 0 ? name : `${addr.slice(0, 6)}…`;
}

/** Rich reserve view for the universe derivation + market/counterparty monitors. */
export interface ReserveDetail {
  address: string;
  market: string;
  symbol: string;
  liquidityMint: string;
  liquiditySupplyVault: string; // token account holding the real underlying (freeze target)
  collateralSupplyVault: string;
  mintDecimals: number;
  availableAmount: bigint; // un-borrowed liquidity (size proxy)
  borrowedScaled: bigint; // borrowedAmountSf (0 ⇔ no borrows)
  status: number; // 0 Active / 1 Obsolete / 2 Hidden
  emergencyMode: boolean;
  depositLimitZero: boolean;
  borrowLimitZero: boolean;
  cap: { capacity: bigint; currentTotal: bigint; startedAt: bigint; intervalSec: bigint };
  scopeFeed: string;
  priceChain: number[];
  twapChain: number[];
}

const NULL_PK = "11111111111111111111111111111111";
const filterChain = (c: number[]) => c.filter((i) => i !== 65535 && Number.isFinite(i));

export function decodeReserveDetail(addr: string, data: Buffer): ReserveDetail {
  const r = Reserve.decode(data);
  const cfg = r.config;
  const cap = cfg.depositWithdrawalCap;
  const sc = cfg.tokenInfo.scopeConfiguration;
  const name = bytesToString(cfg.tokenInfo.name);
  return {
    address: addr,
    market: String(r.lendingMarket),
    symbol: name.length > 0 ? name : `${addr.slice(0, 6)}…`,
    liquidityMint: String(r.liquidity.mintPubkey),
    liquiditySupplyVault: String(r.liquidity.supplyVault),
    collateralSupplyVault: String(r.collateral.supplyVault),
    mintDecimals: Number(r.liquidity.mintDecimals.toString()),
    availableAmount: BigInt(r.liquidity.totalAvailableAmount.toString()),
    borrowedScaled: BigInt(r.liquidity.borrowedAmountSf.toString()),
    status: cfg.status,
    emergencyMode: cfg.emergencyMode !== 0,
    depositLimitZero: cfg.depositLimit.isZero(),
    borrowLimitZero: cfg.borrowLimit.isZero(),
    cap: {
      capacity: BigInt(cap.configCapacity.toString()),
      currentTotal: BigInt(cap.currentTotal.toString()),
      startedAt: BigInt(cap.lastIntervalStartTimestamp.toString()),
      intervalSec: BigInt(cap.configIntervalLengthSeconds.toString()),
    },
    scopeFeed: String(sc.priceFeed) === NULL_PK ? "" : String(sc.priceFeed),
    priceChain: filterChain(sc.priceChain as number[]),
    twapChain: filterChain(sc.twapChain as number[]),
  };
}

export function decodeReserve(addr: string, data: Buffer): ReserveView {
  const r = Reserve.decode(data);
  const cfg = r.config;
  const cap = cfg.depositWithdrawalCap;
  const name = bytesToString(cfg.tokenInfo.name);
  return {
    address: addr,
    market: String(r.lendingMarket),
    symbol: name.length > 0 ? name : `${addr.slice(0, 6)}…`,
    status: cfg.status,
    emergencyMode: cfg.emergencyMode !== 0,
    borrowLimitZero: cfg.borrowLimit.isZero(),
    // A withdrawal cap is "configured" when a rate-limit window is set (interval > 0).
    withdrawalCapConfigured: !cap.configIntervalLengthSeconds.isZero(),
    withdrawalCapCapacity: cap.configCapacity.toString(),
    withdrawalCapIntervalSec: cap.configIntervalLengthSeconds.toString(),
  };
}
