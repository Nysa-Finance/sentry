# What a Kamino market pause/emergency blocks (withdrawals?) — verified 2026-12-04

> Source-verified against `Kamino-Finance/klend` master + installed SDK codegen.
> **Decisive for the exit policy:** some "pause" states still allow the vault to
> redeem/exit; others (emergency) are a HARD FREEZE that blocks withdrawals too.

## Bottom line
**Under market `emergency_mode` (or a reserve's own `config.emergency_mode`), redeem/withdraw is BLOCKED — a full freeze. The vault CANNOT exit.** Other "pause" levers leave the exit open.

| Flag (how owner sets it) | Blocks redeem/withdraw? | Vault can exit? |
|---|---|---|
| **market `emergency_mode`** (`UpdateEmergencyMode`) | **YES — full freeze** (deposit/borrow/withdraw/redeem/repay all revert `GlobalEmergencyMode` 6042; even `refresh_reserve` reverts) | **NO** |
| **reserve `config.emergency_mode`** (`UpdateReserveEmergencyMode`) | **YES** for that reserve (`ReserveEmergencyMode`) | **NO** (that reserve) |
| **`deposit_withdrawal_cap` low/0** (`UpdateDepositWithdrawalCap`) | **YES, until the rolling window rolls** (`WithdrawalCapReached` 6064) | Partial / throttled |
| **`borrow_disabled`** (`UpdateBorrowingDisabled`) | NO — borrow-only gate | **YES** |
| **reserve status `Obsolete`** (`UpdateReserveStatus`) | NO — blocks new deposits only; redeem path does NOT check status | **YES** (wind-down) |
| **`price_triggered_liquidation_disabled`** | irrelevant to withdrawals | **YES** |
| `disable_usage_as_coll_outside_emode` | NO (affects using-as-collateral only) | YES |

## Kamino "reduce-only" = reserve `status = Obsolete`
"Reduce-only" is an operational term, not a dedicated flag. Kamino Risk's own definition (gov forum, Apr 2026, when USDS/LBTC/FBTC were set reduce-only): *"allowing withdrawals and repayments while disabling new deposits and borrows."*
- **Implemented by:** `UpdateConfigMode::UpdateReserveStatus (38)` → `ReserveStatus::Obsolete (1)`. Optionally assembled granularly: market `UpdateBorrowingDisabled (14)` or reserve `UpdateBorrowLimit=0 (9)` (borrows off), `UpdateDepositLimit=0 (8)` (deposits off).
- **Guard:** `check_reserve_status()` → `ReserveObsolete`, called ONLY by `deposit_*_checks` and `borrow_*_checks`.
- **Instruction effect:** BLOCKED = deposit, borrow. PERMITTED = repay, withdraw, **redeem_reserve_collateral**, liquidate.
- **→ Withdrawals OPEN. The kVault CAN exit under reduce-only/Obsolete.** This is the actionable case (vs emergency_mode = frozen). Our `market_reduce_only` detector already catches Obsolete (`status != Active`).
- Granularity: borrows can be disabled independently of deposits (and vice-versa) without touching `status`.

## Why (mechanism)
- Market emergency is an Anchor `#[access_control(emergency_mode_disabled(lending_market))]` guard (`utils/constraints.rs`) attached to ~every user instruction in `lib.rs`, **including `redeem_reserve_collateral` (lib.rs:155)** and `refresh_reserve` (129), `withdraw_obligation_collateral` (213), the withdraw-queue ixs (588–612), and repay (253). It runs before the handler → `GlobalEmergencyMode` (6042).
- Reserve emergency is checked inside `redeem_reserve_collateral_checks` → `check_reserve_emergency_mode` (`lending_checks.rs`).
- Reserve **status** is checked in `check_reserve_status` but **`redeem_reserve_collateral_checks` does NOT call it** — so Obsolete does not block redeem (only `deposit_reserve_liquidity` does). Hidden isn't enforced here.
- `borrow_disabled` → only `check_borrow_possible` (`lending_operations.rs` ~4101), borrow flow only.
- `deposit_withdrawal_cap` → `redeem_reserve_collateral` accumulates into the cap (`lending_operations.rs` ~609) → `WithdrawalCapReached` if exceeded.

## The decisive path for Sentry
kVault disinvest (`invest`/`investWithMaxAmount`, `Subtract`) CPIs klend **`redeem_reserve_collateral`**, which carries the `emergency_mode_disabled` access-control. So **an Allocation-Admin exit (reallocate-to-zero + investWithMaxAmount) reverts under market or reserve emergency mode.** It still works under `borrow_disabled`, `Obsolete`, and (subject to the cap window) normal states.

## Operational implication (→ exit policy)
There is **no flag that disables withdrawals while leaving deposits/borrows on** — withdrawal-blocking only comes bundled in the full `emergency_mode` freeze (or the withdrawal cap). Therefore:
- `emergency_mode` (market or reserve) is a **"too late to redeem"** state, NOT an actionable exit trigger. Sentry should alert "FROZEN — exit impossible, escalate to governance," not attempt a redeem it knows will revert.
- The **actionable** window is the *leading* signals that still leave redeem open: `borrow_disabled`, `Obsolete`, oracle stale/deviation, critical param changes, suspected minting — act BEFORE emergency lands.
- Encode an **exit-feasibility pre-check** in the executor/policy: feasible iff market & reserve `emergency_mode == 0` and `deposit_withdrawal_cap` has remaining capacity.

## Files to re-verify (klend master)
`programs/klend/src/lib.rs` (129–612 access-control attrs); `utils/constraints.rs` (`emergency_mode_disabled`); `lending_market/lending_checks.rs` (`redeem_reserve_collateral_checks`, `check_reserve_emergency_mode`, `check_reserve_status`); `lending_market/lending_operations.rs` (`redeem_reserve_collateral` 579–618, `check_borrow_possible` 4101). SDK enums: `@codegen/klend/types/UpdateLendingMarketMode.ts`, `UpdateConfigMode.ts`.
