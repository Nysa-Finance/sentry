# Sentry events — single source of truth

Root input = one **vault address** (`SENTRY_VAULT`). Everything is derived on-chain from it
(reserves with non-zero weight → markets → collateral tokens with non-dust size + Scope feeds).
All detection is **Exit-or-nothing** (no Warn tier). Modes: `observe` (default) / `dry-run` /
`live`. Every Exit is confirmed with one immediate re-read from an independent 2nd RPC; a
failing/missing source never Exits (logs **DEGRADED** + agent-health).

**One read per cycle** (`cycle_sec`, 6s, `src/index.ts`): each monitor lists the accounts it needs
(`addresses()`), all of them are read in one `getMultipleAccounts` and handed to every monitor. RPC
providers bill per call, up to 100 accounts each: past 100 accounts a cycle costs two calls.

## 1 — MARKET UPDATES — `src/market-monitor.ts`
For each market the vault is allocated to, read the market + **ALL** its reserves (universe re-derived from the vault only on `reserve_refresh_sec`, so new markets appear without a restart). Any leading pause/restriction →
**Exit our USDC from that market** (withdrawals are still open in these states — act before
emergency lands). klend field mapping (SDK codegen, not guessed):

| Event | Trigger (field) |
|---|---|
| `reserve_paused` | any reserve `Reserve.config.emergencyMode != 0` |
| `reserve_obsolete` | any reserve `Reserve.config.status == 1` (Obsolete / reduce-only) |
| `borrow_paused` | `LendingMarket.borrowDisabled != 0` |
| `liquidations_disabled` | `LendingMarket.priceTriggeredLiquidationDisabled != 0` |
| `withdrawal_cap` | OUR reserve `depositWithdrawalCap`: residual (`capacity − currentTotal`) `< 1.5 × our position`. Once the window has ended (`lastIntervalStartTimestamp + configIntervalLengthSeconds`), `currentTotal` counts as 0: klend clears it only at the next move |
| `market_emergency` | `LendingMarket.emergencyMode != 0` → **alert only** (exit impossible — redeem reverts) |

### Limits set to 0 — `src/limits-monitor.ts` — **alert only**
| Event | Trigger (field) |
|---|---|
| `deposit_limit_zero` | `Reserve.config.depositLimit == 0` on our reserves, their collateral and the loop markets' reserves |
| `borrow_limit_zero` | `Reserve.config.borrowLimit == 0` on our reserves and the loop markets' debt reserves |

Closes a market without pausing it: withdrawals and repayments stay open, so it never exits. A collateral
reserve's borrow limit is always 0 and isn't watched. For the loop markets (`loop_markets` in
`config/sentry.yaml`) **only** the limits are watched, not pauses, prices or minting.

> **Pending (not implemented):** a `market_emergency` *not yet executed* (queued in the governing
> multisig) is detected by the **Squads pending-tx scanner** (`src/squads-monitor.ts`, kept as-is):
> it reads the multisig admin's queued proposals and, if a tx would threaten a monitored market,
> we withdraw. This is the only multisig tracker. It reads **every** proposal that can still execute:
> an Approved one never expires, not even when stale. What a proposal does never changes, so once
> read, one that is no threat is not read again.

## 2 — ORACLE / PRICING — `src/price-monitor.ts` — SCOPE-ONLY
Per collateral token, read the reserve's **configured Scope** price (Kamino's own feed; no
external APIs). Two detectors:
- **`kamino_breaker`**: raw Scope price `== 0` ⇒ Kamino's circuit breaker has tripped (Scope is
  never replaced by a market/historical price, so it reads 0) → **Exit** (confirmed on 2nd RPC).
- **`rr_vs_expected`**: real RR = the Scope price; expected = `anchor.rr × (1 + apy_ref × Δdays/365)`
  (anchor = a past point, never the current price). **Exit** if real is `≥ rr_drop_pct` (3%) below
  expected, on `min_consecutive` (2) readings + a 2nd-RPC confirm. No anchor → warm-up. Anchor
  (`data/anchors.json`) advances hourly only while healthy.

## 3 — COUNTERPARTY RISKS — `src/counterparty-monitor.ts`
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

## Status file (`src/status.ts`) — read by the public Sentry page
`SENTRY_STATUS_FILE` (default `data/status.json`), replaced after every cycle (temp file + rename):
```
{
  "checkedAt": { "market", "price", "counterparty", "squads" },   // unix sec, when the cycle started
  "markets": { "<market>": { "reservePaused", "borrowPaused", "liquidationsPaused", "paused" } },
  "squads":  { "<market>": { "pausePending", "noMultisig" } },
  "tokens":  { "<mint>": { "symbol", "locked", "minting" } },
  "feeds":   { "<mint>": { "symbol", "breaker", "deviates", "expected", "current" } }
}
```
`true` = alert (same conditions as the detectors, 2nd-RPC confirm included), `false` = verified and
fine, `null` = not verified: unread, warming up, or a first reading not confirmed yet. A monitor that
fails doesn't publish, so its `checkedAt` ages. `reserve_obsolete` and `withdrawal_cap` aren't in it.
- `pausePending`: an open proposal sets `emergency_mode` on the market. `false` only if the multisig
  that owns the market (its vault #0) is in `config/squads.yaml` and all its open proposals were read.
- `noMultisig`: the market's owner is a plain wallet (an on-curve address), so a pause is never proposed first.

## Telegram (`src/alerts.ts`)
Every event above, `market_emergency` included, sends one message when it starts, a reminder every 6
hours while it lasts (not for limits set to 0, which can last for months), and one when it is over: 10 minutes without a trigger, so a value hovering at
its threshold doesn't spam. Unverified readings never end an alert. Open alerts survive a restart
(`data/alerts.json`). "Over" means the detector no longer triggers, not that the value recovered:
`rr_vs_expected` and `suspected_minting` compare with the last 13 h and 6 h, so a lasting change ends there.

Pending governance threats, a limit going to 0 included, are sent once when proposed and once when approved (with the time they can
execute), and tried again every cycle until Telegram accepts them. A restart sends the open ones again.

## Watchdog (`src/watchdog.ts`)
A second process. `sentry_stopped`: a check in `checkedAt` older than 5 minutes, or no readable status
file → the same Telegram messages as above. It never touches the chain and has no RPC key.
