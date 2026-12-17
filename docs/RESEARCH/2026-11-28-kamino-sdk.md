# Kamino SDKs, IDLs & account model — verified 2026-11-28

## SDKs / languages
- **TypeScript (official, current):** `@kamino-finance/klend-sdk` **v14.0.1** (published 2026-11-26, MIT). Repo: https://github.com/Kamino-Finance/klend-sdk
  - **Built on `@solana/kit` (web3.js v2)** + `@solana-program/*`; bundles `@coral-xyz/anchor ^0.28`. Keep our whole dep tree on v2 to avoid v1/v2 interop pain.
  - Companion official TS SDKs: `@kamino-finance/scope-sdk` v14, `kliquidity-sdk` v16, `farms-sdk` v5.
- **Rust:** No official crate on crates.io. Authoritative source = the Anchor program repo https://github.com/Kamino-Finance/klend (`libs/klend-interface` reusable via git). Community crates exist but are unvetted.
- **Python:** No official SDK. Only route is generic `anchorpy` + `solders`/`solana-py` fed the published IDL.
- **→ Sentry uses TypeScript** (only official, current SDK path; easily meets latency target).

## Program IDs
- Kamino Lend (mainnet): `KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD`
- Kamino Lend (staging, also mainnet): `SLendK7ySfcEzyaFqy93gDnD3RtrpXJcnRwb6zFHJSh`
- Scope (oracle aggregator): `HFn8GnPADiny6XqUoWE8uRPPxb29ikn4yTuPa9MF2fWJ`
- kVault program `kvault` (vault product; IDL `kvault.json` in klend-sdk). Repo: https://github.com/Kamino-Finance/kvault

## IDLs
- Ship in the SDK repo at `src/idl/`: `klend.json` (IDL name `kamino_lending`, v1.25.0), `kvault.json`, `switchboard_v2.json`, `pyth_rec.json`, `jupiter_perps.json`.
- Older Anchor 0.28 IDL format (no `metadata.address`) — matters for newer Anchor/Codama parsers.
- On-chain IDL also fetchable: `anchor idl fetch KLend2g3...`

## Account model (field refs; pin to the SDK version you build against)
- **LendingMarket** (`state/lending_market.rs`): `lending_market_owner`, `emergency_mode`, `borrow_disabled`, `autodeleverage_enabled`, `elevation_groups`, `name`, `emergency_council`, ...
- **Reserve** (`state/reserve.rs`): `last_update`, `lending_market`, `liquidity: ReserveLiquidity`, `collateral: ReserveCollateral`, `config: ReserveConfig`, `withdraw_queue`.
  - `ReserveLiquidity`: `mint_pubkey`, `supply_vault`, `total_available_amount`, `borrowed_amount_sf`, `market_price_sf`, `market_price_last_updated_ts`, `mint_decimals`, `deposit_limit_crossed_timestamp`, `borrow_limit_crossed_timestamp`, `cumulative_borrow_rate_bsf`, ...
  - `ReserveConfig`: `status` (0 Active/1 Obsolete/2 Hidden), `loan_to_value_pct`, `liquidation_threshold_pct`, `borrow_factor_pct`, `deposit_limit`, `borrow_limit`, `token_info: TokenInfo`, `deposit_withdrawal_cap`, `debt_withdrawal_cap`, `fees`, `borrow_rate_curve`.
  - `TokenInfo` carries all three oracle configs: `ScopeConfiguration { price_feed, price_chain[4], twap_chain[4] }`, `SwitchboardConfiguration`, `PythConfiguration { price }`, plus `max_age_price_seconds`, `max_age_twap_seconds`, `max_twap_divergence_bps`, `PriceHeuristic`. **Most reserves point at Scope.**
- **Obligation** (`state/obligation.rs`): per-user position; up to 8 `ObligationCollateral` + 5 `ObligationLiquidity`. (Nysa uses a kVault, not a user obligation — see below.)

## ⚠️ Scaled fractions
- `*_sf` / `bsf` fields are **u128 scaled-fraction fixed-point**, NOT raw token amounts. Always convert via the SDK's `Fraction`/`Decimal` helpers. Snapshots store converted decimal strings only.

## Nysa = kVault, not Obligation
- Nysa's **RWA Prime** is a Kamino **kVault** (`kvault` program). The vault's allocation across reserves lives in **kVault state**, distinct from a user `Obligation`.
- Read allocation via `klend-sdk` / `kliquidity-sdk` vault classes, not obligation APIs.
- **Exit = Allocation Admin reallocation** (set a reserve's allocation to zero and pull liquidity); Allocation Admin cannot add new markets.

## Reading freshness note
- On-chain `*_sf` value fields on reserves/obligations can be stale until a `refresh_*` ix runs. For read-only monitoring, prefer recomputing values client-side from the latest Scope price rather than trusting stale on-chain value fields.

## Sources
- npm `@kamino-finance/klend-sdk` (v14.0.1, 2026-11-26) · repo https://github.com/Kamino-Finance/klend-sdk
- klend program https://github.com/Kamino-Finance/klend · scope https://github.com/Kamino-Finance/scope · scope-sdk https://github.com/Kamino-Finance/scope-sdk
- Kamino oracle docs https://docs.kamino.com/build/developers/oracle/overview
