# kVault reallocation / exit mechanics on insufficient liquidity — verified 2026-11-30

> Defines the executor logic for the full-exit action. Sources: on-chain program
> `github.com/Kamino-Finance/kvault` and the installed SDK `@kamino-finance/klend-sdk`
> (`src/idl/kvault.json` → IDL name `kamino_vault`; `src/classes/vault.ts`).

## Authorization (confirms the Allocation Admin model)
`handler_update_reserve_allocation.rs`: `is_allocation_admin = signer == vault.allocation_admin`.
- Existing reserve → allocation admin **or** vault admin may change weight/cap (incl. to 0).
- **New** reserve (idx None) → **vault admin only**. So Sentry's Allocation Admin can zero an existing reserve but cannot add markets. ✓
- `invest` / `investWithMaxAmount` have **no admin gate** — a permissionless crank (needs only a payer). Sentry can run the disinvest itself.

## Exit is TWO steps
1. **`updateReserveAllocation(weight=0, cap=0)`** (or `updateReserveAllocationV2(…, ctokenAllocationCap=0)`) — sets the *target* to zero. **Moves no money.**
2. **`invest` / `investWithMaxAmount`** — reconciles actual→target; when `actual > target` it picks `InvestingDirection::Subtract` and CPIs klend `redeem_reserve_liquidity_from_invest`, pulling underlying out of the reserve's `reserve_liquidity_supply`. **This depends on the reserve having enough un-borrowed (available) liquidity.**

## ⚠️ CRITICAL: revert vs partial
The on-chain program does **NOT** auto-clamp a full evacuation to available liquidity.
- **Bare `invest()` full evacuation** (`weight==0`, uncapped) sets `collateral_amount = entire cToken allocation` and redeems **all** of it — there is no `.min(available)`. If the reserve can't cover it, the klend `redeem_reserve_collateral` CPI fails (`InsufficientLiquidity`) and the **whole tx reverts atomically** (no partial state).
- **`investWithMaxAmount(maxAmount)`** with `maxAmount ≤ freely-available liquidity` → `is_capped_by_max_amount=true` → not a full evacuation → moves only `maxAmount` → **succeeds as a partial exit**. Capped moves do **not** advance `last_invest_slot`, so they can be repeated with no delay gate.

**→ Executor rule:** never emit a bare full-evacuation `invest` against a possibly-illiquid reserve. Always cap to available liquidity (or use the SDK helper) and **loop on a crank until the cToken position reaches 0.**

## SDK helpers (`KaminoVaultClient`, `src/classes/vault.ts`)
- **`withdrawEverythingAndBlockInvestReserve(vault, reserve, …)`** → `{ updateReserveAllocationIxs, investIxs }`: zeroes weight + cToken cap for that one reserve and builds the **capped** disinvest ixs. **This is Sentry's single-reserve full-exit-and-block.**
- `disinvestAllReservesIxs(...)`, `withdrawEverythingFromAllReservesAndBlockInvest(...)` — all-reserve variants.
- **`getReserveAllocationAvailableLiquidityToWithdraw(...)`** = `min(vault allocation there, reserve.getFreelyAvailableLiquidityAmount)` — off-chain, no-send preview of how much exits *now*.
- **`getShareExitLiquidityPlan(...)`** — pure, **no-RPC** planner splitting an exit across reserves by available liquidity (has a penalty-understatement caveat for multi-reserve splits).

## Caps that can block / partial the exit
- **`min_invest_amount`** (vault): a *capped* move with remaining available ≤ min reverts (`InvestAmountBelowMinimum`). An uncapped full-weight-zero evacuation bypasses it — but that's the one that reverts on illiquidity. Net: the final dust below `min_invest_amount` can stall until more liquidity frees up.
- **`min_invest_delay_slots`** (vault): `InvestTooSoon` between *uncapped* invests only; capped partials skip it.
- **Reserve `deposit_withdrawal_cap`** (klend `WithdrawalCaps`): a rolling withdrawal cap that can `WithdrawalCapReached`-revert a move the SDK thought was fine — `getReserveAllocationAvailableLiquidityToWithdraw` does **not** subtract it. Check `reserve.getDepositWithdrawalCapCurrent()` separately.
- `ctoken_allocation_cap` / `token_allocation_cap`: cap the *target*; we drive to 0 (blocks re-investment — desired).

## Simulation / dry-run
No dedicated simulate method; the client builds `@solana/kit` ixs → feed into standard `simulateTransaction`. For a no-send preview of *how much* exits, use the off-chain `getReserveAllocationAvailableLiquidityToWithdraw` / `getShareExitLiquidityPlan` (read-only) — ideal for observe-only + dry-run.

## Executor takeaways (→ docs/EXIT_LAYER.md, step 2.4)
1. Full exit = `updateReserveAllocation(weight=0, cap=0)` **then** disinvest via `investWithMaxAmount` (capped).
2. Prefer `withdrawEverythingAndBlockInvestReserve`; **re-run on a crank** until cToken position = 0. Tolerate partials — one tx is not "done".
3. A high-utilization reserve exits only partially per pass; `min_invest_amount`, `deposit_withdrawal_cap`, and `min_invest_delay_slots` can each stall the final dust.

## Files to re-verify
`programs/kvault/src/operations/vault_operations.rs` (`invest_with_holdings_snapshot` ~586–665), `operations/klend_operations.rs` (`cpi_redeem_reserve_liquidity_from_invest`), `handlers/handler_{invest,update_reserve_allocation,remove_allocation}.rs`; SDK `classes/vault.ts` (~1446–1654, 4393–4561, 6045–6085), `classes/reserve.ts` (~930). klend errors `InsufficientLiquidity`, `WithdrawalCapReached`.
