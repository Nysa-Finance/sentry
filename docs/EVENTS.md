# Sentry events — single source of truth

Root input = one **vault address** (`SENTRY_VAULT`). Everything is derived on-chain from it
(reserves with non-zero weight → markets → collateral tokens with non-dust size + Scope feeds).
All detection is **Exit-or-nothing** (no Warn tier). Modes: `observe` (default) / `dry-run` /
`live`. Every Exit is confirmed with one immediate re-read from an independent 2nd RPC; a
failing/missing source never Exits (logs **DEGRADED** + agent-health). Three independent loops.

## 1 — MARKET UPDATES (`market_sec`, 4s) — `src/market-monitor.ts`
For each market the vault is allocated to, read the market + **ALL** its reserves (one batched
call; reserve set re-enumerated only on `reserve_refresh_sec`). Any leading pause/restriction →
**Exit our USDC from that market** (withdrawals are still open in these states — act before
emergency lands). klend field mapping (SDK codegen, not guessed):

| Event | Trigger (field) |
|---|---|
| `reserve_paused` | any reserve `Reserve.config.emergencyMode != 0` |
| `reserve_obsolete` | any reserve `Reserve.config.status == 1` (Obsolete / reduce-only) |
| `borrow_paused` | `LendingMarket.borrowDisabled != 0` |
| `liquidations_disabled` | `LendingMarket.priceTriggeredLiquidationDisabled != 0` |
| `withdrawal_cap` | OUR reserve `depositWithdrawalCap`: residual (`capacity − currentTotal`) `< 1.5 × our position` |
| `market_emergency` | `LendingMarket.emergencyMode != 0` → **alert only** (exit impossible — redeem reverts) |

> **Pending (not implemented):** a `market_emergency` *not yet executed* (queued in the governing
> multisig) is detected by the **Squads pending-tx scanner** (`src/squads-monitor.ts`, kept as-is):
> it reads the multisig admin's queued proposals and, if a tx would threaten a monitored market,
> we withdraw. This is the only multisig tracker.

## 2 — ORACLE / PRICING (`price_sec`, 8s) — `src/price-monitor.ts` — SCOPE-ONLY
Per collateral token, read the reserve's **configured Scope** price (Kamino's own feed; no
external APIs). Two detectors:
- **`kamino_breaker`**: raw Scope price `== 0` ⇒ Kamino's circuit breaker has tripped (Scope is
  never replaced by a market/historical price, so it reads 0) → **Exit** (confirmed on 2nd RPC).
- **`rr_vs_expected`**: real RR = the Scope price; expected = `anchor.rr × (1 + apy_ref × Δdays/365)`
  (anchor = a past point, never the current price). **Exit** if real is `≥ rr_drop_pct` (3%) below
  expected, on `min_consecutive` (2) readings + a 2nd-RPC confirm. No anchor → warm-up. Anchor
  (`data/anchors.json`) advances hourly only while healthy.

## 3 — COUNTERPARTY RISKS (`counterparty_sec`, 5s) — `src/counterparty-monitor.ts`
Per collateral token, on-chain state only:
- **`token_freeze_lock`**: the reserve's liquidity-supply vault token account is **FROZEN**, or
  Token-2022 **Pausable** `paused == true` / **DefaultAccountState == Frozen** → **Exit** (confirmed
  on 2nd RPC). Capabilities (freeze authority, permanent delegate) are never a trigger.
- **`suspected_minting`**: mint supply vs 6h MA, **increase only**, `≥ supply_deviation_pct` (20%) →
  **Exit**, on `supply_min_consecutive` (2) + a 2nd-RPC confirm. See
  `docs/suspected-minting-methodology.md`.

## Exit executor (`src/executor.ts`) — thin
- **observe** → log the decision. **dry-run** → log intent + exit-feasibility pre-check (redeem
  reverts under market/reserve `emergency_mode`). **live** → real reallocate-to-zero + capped
  disinvest, idempotent (skip if position 0), kill-switch gated — **requires a signer**
  (`SENTRY_SIGNER_PATH`); not wired until provided. Kill switch = presence of `SENTRY_KILL_SWITCH_FILE`.

## Logging & storage
- Console: one line per event grouped by category (MARKET / PRICE FEEDS / TOKEN CONTROLS) —
  time, event, subject, value vs threshold, status (OK / TRIGGERED / DEGRADED / WARMUP); colors on
  a TTY only.
- Disk: **only anomalies** → `data/anomalies.json` (pretty JSON, indent 2) + the anchor checkpoint
  (`data/anchors.json`) + the supply-window checkpoint. Normal cycles are not stored.
