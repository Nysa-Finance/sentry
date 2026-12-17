/** Sentry — shared types. Deliberately small. */

export type Commitment = "processed" | "confirmed" | "finalized";

/** Multisig confidence for an authority. null = could not determine (e.g. a vault PDA). */
export type MultisigState = boolean | null;

export type AuthorityKind = "squads-multisig" | "spl-governance" | "wallet" | "unknown";

export interface DiscoveredAuthority {
  address: string;
  ownerProgram: string | null;
  kind: AuthorityKind;
  isMultisig: MultisigState;
}

/** Market-level flags the event evaluator reads (pure). */
export interface MarketView {
  address: string;
  emergencyMode: boolean;
  borrowDisabled: boolean;
  liquidationsDisabled: boolean;
}

/** Reserve-level flags the event evaluator reads (pure). */
export interface ReserveView {
  address: string;
  market: string;
  symbol: string;
  status: number; // 0=Active, 1=Obsolete(reduce-only), 2=Hidden
  emergencyMode: boolean; // reserve config.emergency_mode != 0 → the individual reserve is PAUSED/frozen
  borrowLimitZero: boolean; // reserve config.borrow_limit == 0
  withdrawalCapConfigured: boolean;
  withdrawalCapCapacity: string;
  withdrawalCapIntervalSec: string;
}

export interface ReserveRef {
  address: string;
  symbol: string;
}

/** Static discovery result for one market. */
export interface DiscoveredMarket {
  address: string;
  admin: DiscoveredAuthority;
  emergency: DiscoveredAuthority;
  reserves: ReserveRef[];
  issues: string[];
}

export type SentryEventType =
  | "reserve_paused" // an individual reserve is paused (frozen) → withdraw OUR allocation from the market
  | "market_reduce_only" // market-level reduce-only (a reserve Obsolete, or borrowing disabled)
  | "borrow_paused"
  | "liquidations_disabled"
  | "deposit_withdrawal_cap"
  | "market_emergency"; // whole market frozen (emergency_mode) — exit impossible

export interface SentryEvent {
  type: SentryEventType;
  market: string;
  reserve: string | null;
  severity: "info" | "critical";
  /** reserve_paused: whether withdrawing our allocation is actually feasible (not frozen). */
  actionable: boolean;
  /** reserve_paused: the reserve(s) we would withdraw (our held allocation). */
  withdrawTargets?: string[];
  summary: string;
  evidence: Record<string, unknown>;
}
