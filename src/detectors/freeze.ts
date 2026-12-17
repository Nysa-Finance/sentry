/**
 * Detector `token_freeze_lock` — PURE. Exits when a collateral token is in an observable
 * on-chain LOCK state (never on the mere existence of an authority):
 *   - the reserve's liquidity-supply vault token account is FROZEN, or
 *   - Token-2022 Pausable `paused == true`, or DefaultAccountState == Frozen.
 * A classic SPL token with an un-frozen vault → "ok". Missing reads → "degraded".
 */
export interface FreezeObserved {
  vaultFrozen: boolean | null; // reserve liquidity-supply vault token account state == frozen
  pausablePaused: boolean | null; // Token-2022 Pausable ext
  defaultAccountStateFrozen: boolean | null; // Token-2022 DefaultAccountState == Frozen
}

export interface FreezeResult {
  status: "ok" | "active" | "degraded";
  activeFlags: string[];
}

export function evalFreeze(o: FreezeObserved): FreezeResult {
  const active: string[] = [];
  if (o.vaultFrozen === true) active.push("vault_frozen");
  if (o.pausablePaused === true) active.push("pausable_paused");
  if (o.defaultAccountStateFrozen === true) active.push("default_account_state_frozen");
  if (active.length > 0) return { status: "active", activeFlags: active };
  // Degraded only if we couldn't read the vault state at all (the primary, always-present check).
  if (o.vaultFrozen === null) return { status: "degraded", activeFlags: [] };
  return { status: "ok", activeFlags: [] };
}
