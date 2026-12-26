# CLAUDE.md — Sentry project context

> Read first. Durable memory (agents have no memory between sessions). Lives at
> `/Users/giacomomaraglino/sentry`. Verified Kamino research in `docs/RESEARCH/`.

## What Sentry is (lean rebuild, 2026-12-17)
Autonomous risk monitor for a **Kamino lending vault** on Solana. **Root input = one vault
address** (`SENTRY_VAULT` in `.env`); everything is **derived on-chain** from it. Three
independent categories of checks on one shared read per cycle, raising one **Exit** signal on a
threat. **Scope-only** pricing (Kamino's own feed; no external APIs/keys). `docs/EVENTS.md` is the
SoT for the detectors.

## Derivation (`src/universe.ts`)
Vault → `VaultState.vaultAllocationStrategy[]`: reserves with **`targetWeight > 0`** = our
positions (exit targets = the base-token reserve in each market). Each reserve → its `lendingMarket`.
Per market → **all reserves** (`getProgramAccounts`, startup + `reserve_refresh_sec` only — the whole universe is re-derived then, so new markets need no restart; every
cycle is a single batched `getMultipleAccounts`). Collateral tokens = each market's non-base
reserves with **size ≥ `min_collateral_ui`** (drops dust/zero-exposure) and a Scope feed.
- **Live universe (vault `2Qxsj1…`, base USDC):** 3 markets — USDY (`F4uLsGZT…`, our reserve
  `GQr5hX…`), Plume/nOPAL (`HMNm3Zr…`, `9dAj2A…`), sUSDai (`BVJ1FvFf…`, `EfMKdL…`). Collateral =
  **USDY, nOPAL, sUSDai**. Dropped: oTFY/Obligate market (weight 0) and nBASIS + others (dust).
  Vault admin `AnGb7abiec…`, allocationAdmin `zq5JVS1nd…`.

## The three categories (all Exit-or-nothing; confirm re-read on 2nd RPC; 2 consecutive for price/supply)
1. **MARKET** (`src/market-monitor.ts`): per market, all reserves → `reserve_paused`
   (`Reserve.config.emergencyMode`), `reserve_obsolete` (`config.status==1`), `borrow_paused`
   (`LendingMarket.borrowDisabled`), `liquidations_disabled` (`priceTriggeredLiquidationDisabled`),
   `withdrawal_cap` (OUR reserve: residual `capacity−currentTotal` < **1.5×** our position).
   `market_emergency` (`LendingMarket.emergencyMode`) = **alert only** (exit impossible). These
   leading signals still allow redeem (see pause-gating research) → exit early.
2. **PRICE** (`src/price-monitor.ts`, SCOPE-ONLY): `kamino_breaker` = raw Scope price **== 0**
   (breaker tripped; Scope zeroes it, never substitutes) → Exit. `rr_vs_expected` = Scope price vs
   `anchor.rr×(1+apy_ref·Δdays/365)`; Exit if ≥ `rr_drop_pct`(3%) below. Anchor `data/anchors.json`
   (seed, advance hourly while healthy).
3. **COUNTERPARTY** (`src/counterparty-monitor.ts`): `token_freeze_lock` = reserve
   liquidity-supply vault token-account frozen (`state@108==2`) OR Token-2022 Pausable paused
   (TLV 26) / DefaultAccountState frozen (TLV 6) → Exit. `suspected_minting` = mint supply
   (`u64@36`) vs 6h MA, **increase only**, ≥20% → Exit. (`docs/suspected-minting-methodology.md`.)

## Squads scanner (the only multisig tracker)
`src/squads.ts` + `src/squads-monitor.ts` + `config/squads.yaml`. Scans a watched multisig's queued
`Proposal`/`VaultTransaction` accounts and flags a hostile klend instruction (e.g.
`update_lending_market`/emergency_mode) touching a monitored market **before** it executes. This
IS the "market emergency not yet submitted via multisig" detection. Decode facts: owner
`SQDS4ep65T869…`; discriminators Multisig `[224,116,121,186,68,161,79,236]` / Proposal
`[26,94,189,187,116,136,53,33]` / VaultTransaction `[168,250,162,100,81,14,162,207]`; `multisig`
@8; Proposal `status`@48 (1 Active / 3 Approved); PDAs `["multisig",ms,"transaction",u64le(i)]`
(+`"proposal"`); vault PDA `["multisig",ms,"vault",u8(i)]` → config takes the **multisig account**.
**ALT resolution required** (real proposals reference klend via Address Lookup Tables).
Every proposal that can still execute is read (Approved ones never expire, even stale); closed ones
are remembered in memory, and so are the ones that are no threat (a proposal's content never changes). klend args: `update_lending_market` mode = u64, `update_reserve_config`
mode = **u8** + `Vec<u8>` value; value 0 = switching off, not hostile. Plume Market's owner is a single
wallet (no multisig, checked 2026-12-21): a pause there can't be seen in advance.
**Needed input for production:** the governing multisig per monitored market (not derivable — the
market admin is a vault PDA; the 162k-multisig reverse index is too heavy).

## Executor (`src/executor.ts`) + infra — THIN
Modes `observe|dry-run|live`. observe→log; dry-run→log intent + exit-feasibility precheck
(`emergencyMode` ⇒ redeem reverts); live→reallocate-to-zero + capped disinvest, **idempotent**
(skip if ctoken 0), **kill-switch** gated (`SENTRY_KILL_SWITCH_FILE` presence) — **requires a
signer** (`SENTRY_SIGNER_PATH`), scaffolded until provided (live branch refuses to send). Exit
mechanics to implement for live (verified, `docs/RESEARCH/2026-11-30-kvault-withdraw.md`): SDK
`withdrawEverythingAndBlockInvestReserve` (capped, loop-to-0; never bare full-evacuation →
reverts on illiquidity). Notifier (`src/notifier.ts`): log + optional Telegram (`TELEGRAM_*`).
`src/rpc.ts ResilientRpc`: primary + independent secondary, `read` fails over, `confirm` uses the
secondary. Loops in `index.ts`: graceful shutdown (SIGINT/SIGTERM), heartbeat, reserve-refresh.
**Still thin/TODO:** live tx send+retry+verify+partial loop, RPC rate-limiting. Logs go to stdout and
Docker rotates them (`docker-compose.yml`).

## Config & storage
- `.env`: `SENTRY_VAULT`, `ALCHEMY_RPC_URL`, `SENTRY_RPC_URL_2` (= `solana.publicnode.com`; ISP
  blocks the `-rpc` variant), `SENTRY_MODE`, `SENTRY_SIGNER_PATH`, `SENTRY_KILL_SWITCH_FILE`,
  `TELEGRAM_*`, `SENTRY_COMMITMENT` (finalized), `SENTRY_STATUS_FILE` (`data/status.json`).
- `config/sentry.yaml`: frequencies, thresholds, `min_collateral_ui`, per-mint `apy_ref`.
  `config/squads.yaml`: multisig watch list.
- Disk: **anomalies only** → `data/anomalies.json` (pretty JSON indent 2) + `data/anchors.json` +
  `data/supply-window.json` + `data/alerts.json` (open Telegram alerts). Console = category lines (MARKET/PRICE FEEDS/TOKEN CONTROLS), TTY colors.

## Architecture (lean)
```
src/config.ts     .env → SentryConfig + loadSettings(config/sentry.yaml) + loadSquadsConfig
src/rpc.ts        Rpc (getMultiple/getAccountOwner/getProgramAccounts) + ResilientRpc (primary+secondary)
src/vault.ts      decode kVault → allocations (reserve, weight, ctokenAllocation)
src/decode.ts     decodeMarket + decodeReserveDetail (mint, vaults, size, cap, scope config)
src/universe.ts   vault → positions/markets/collateral (the single derivation)
src/scope.ts      readScopePrice (raw; value 0 ⇒ breaker tripped)
src/token.ts      mint supply@36, Token-2022 Pausable(26)/DefaultAccountState(6), tokenAccountFrozen@108
src/detectors/    expected-rr.ts, freeze.ts, supply.ts  (PURE; unit-tested)
src/market-monitor.ts | price-monitor.ts | counterparty-monitor.ts   (the three loops)
src/limits-monitor.ts   deposit/borrow limits set to 0, loop markets included (alert only, never exits)
src/watchdog.ts   separate process: Telegram alert when status.json stops being updated
src/executor.ts   thin exit (modes, idempotent, kill switch) ; src/notifier.ts (Telegram transport) ; src/alerts.ts (start / 6h reminder / over, data/alerts.json)
src/catlog.ts     3-category console lines ; src/anomaly-store.ts (pretty JSON) ; src/anchors.ts ; src/supply-store.ts
src/squads.ts + squads-monitor.ts   pending-tx scanner (kept)
src/status.ts     status.json for the public page (format in docs/EVENTS.md)
src/index.ts      derive universe → market/price/counterparty/squads loops + shutdown/heartbeat/refresh
```
Run: `npm start` / `npm start -- --once` / `npm test`. Deps: `@kamino-finance/klend-sdk`,
`@solana/kit`, `pino`, `yaml` (pino-roll/CoinGecko/Chainlink/Pyth/scope-sdk all removed).

## Key verified Kamino facts (`docs/RESEARCH/`)
- **Emergency mode (market or reserve) = full freeze → redeem reverts** ("too late"). Leading
  signals (`borrow_disabled`, `Obsolete`, oracle deviation, cap, minting) leave redeem OPEN → act
  on those. (`2026-12-04-pause-withdraw-gating.md`.)
- **Lender withdrawal needs no valid price** — only `emergency_mode` freezes it. The Scope breaker
  (TWAP deviation) withholds `TWAP_CHECKED` → blocks borrows/liquidations, NOT lender redeem. So
  Scope-price==0 is a *decision* signal, not a withdrawal race.
- Scope `OraclePrices`: 8 disc + 32 + prices[512] of DatedPrice(56B): value u64@+0, exp@+8,
  slot@+16, unix_ts@+24; entry i @ `40+i*56`; price = ∏(value/10^exp) over the reserve's priceChain.
- klend deep-import `@kamino-finance/klend-sdk/dist/@codegen/klend|kvault/...` (root barrel pulls
  Orca → crashes, ADR 0005). Commitment `finalized` (ADR 0004). kVault program
  `KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd`, klend `KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD`.
- Per-token capability maps: `docs/tokens/sUSDai.md`, `docs/tokens/nOPAL.md` (USDY still TODO).

## Status (2026-12-17)
Lean three-category rebuild validated live against vault `2Qxsj1…` in observe mode (universe →
{USDY, nOPAL, sUSDai}/3 markets; all loops OK; typecheck + 9 unit tests pass). Live execution,
Telegram, RPC rate-limit, and in-app log rotation are thin/scaffolded (see Executor TODO).
