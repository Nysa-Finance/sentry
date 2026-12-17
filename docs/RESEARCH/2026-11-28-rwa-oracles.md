# RWA oracle pricing for RWA Prime assets — verified 2026-11-28

> Companion to `2026-11-28-oracles.md`. This is the most important input to the
> `price_deviation` / `oracle_stale` detectors. Values from Kamino's price service
> (`api.kamino.finance/prices`) and the Pyth feed registry, 2026-11-28.
> Where on-chain config wasn't confirmed, it's flagged — **read each reserve's
> oracle config on-chain in step 2 rather than trusting inference here.**

## The three assets

| Asset | Mint | Priced as | Independent cross-check? |
|---|---|---|---|
| **USDY** (Ondo) | `A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6` (Token-2022, InterestBearing) | Market feed **and** accrues (~$1.15) | **YES** — the only one |
| **sUSDai** (yield) | `sUSDai6Y3GxysDEtA9BVcEFTaog6UZpYUVxJiMhAKYE` | Exchange-rate / NAV (~$1.13) | **NO** |
| **USDai** (base) | `USDai5XCUzNebYzUk6EuRiFCvnyoyEdj7VSyijYcz2A` | PYUSD-backed peg (~$1.00) | peg band only |
| **nOPAL** (BlackOpal LiquidStone II) | `GArhnnDj3GYhmQeApKVXaRv4TQFwhPcs3SNF6FXsTeXq` | NAV / redemption-rate (~$1.12) | **NO** (only `.RR`) |

**Reserve → mint caveat:** the "USDai" reserve (`5vq24eGz45YWt4x8ub4eiJHU952UgFKpCTyW7rLb8wF2`) most likely collateralizes **sUSDai** (the yield-bearing, exchange-rate token), but this was **not confirmed on-chain** — verify the reserve's `liquidity.mint_pubkey` in step 2.

## Oracle coverage detail
- **USDY:** Pyth `Crypto.USDY/USD` market feed id `e393449f6aff8a4b6d3e1165a7c9ebec103685f3b41e60db4277b5b6d10e7326`; Pyth `Crypto.USDY/USD.RR` redemption-rate id `e3d1723999820435ebab53003a542ff26847720692af92523eea613a9a28d500`. Meaningful Raydium liquidity (mostly USDY-vs-other-RWA, so "market" is partly circular).
- **sUSDai:** **No** Pyth/Chainlink/Switchboard feed. ⚠️ `Crypto.CHIP/USD` is the USD.AI **governance token** — a DIFFERENT asset; **do not use it**. Kamino's sUSDai price comes from a Scope exchange-rate read of the issuer rate. DEX liquidity thin/young (~$372k/24h at launch).
- **nOPAL:** only Pyth `Crypto.NOPAL/USD.RR` (id `8858dfaa8998ff44681aa145a8aa5b7772979b1d044a1bbf3cf5d971168baa85`). A `.RR` feed **republishes the vault's own rate** — not an independent opinion. No usable Solana DEX liquidity.

## Kamino Scope mechanics relevant here
- Scope resolves a price via a chain of ≤4 feed indices. Entry types seen: **DiscountToMaturity** (PT-sUSDai-style), **MostRecentOf / CappedMostRecentOf** (multi-source + staleness/divergence), **CappedFloored** (peg bounds), **SplStake** ("reference price, not primary valuation"), and a **Reference Price Check** circuit breaker (halts/flags on divergence). Kamino treats exchange-rate assets as slow-moving and uses divergence checks instead of assuming a liquid market.

## Detector design implication (split by asset type)

**USDY — classic checks work:**
- Market-vs-NAV spread: Pyth `USDY/USD` vs `USDY/USD.RR` (and/or Raydium TWAP). Sustained market **discount to NAV** = the real risk signal for a tokenized treasury.
- Standard staleness + confidence-interval checks.

**sUSDai & nOPAL — redefine around rate behavior (no independent market exists):**
1. **Monotonicity / accrual-band:** should rise smoothly at ~stated APY (sUSDai ~its yield; nOPAL 8–12%). **Any decrease** ⇒ loss/default event (the genuine tail risk for credit RWA). Daily change far outside APY band ⇒ alert.
2. **Sudden-jump:** any single-update step > ~0.5–1% on a slow-accruing token ⇒ suspicious. Most important signal when there's no market to compare to.
3. **Source-vs-source divergence (plumbing check):** Kamino Scope price vs Pyth `.RR` vs issuer-published NAV should agree; divergence ⇒ stale/misconfigured (shares a root source, so catches staleness, not fundamental mispricing).
4. **Staleness / last-update age:** NAV feeds update infrequently; stale NAV during a credit event is the dangerous case.
5. **Peg band** for base USDai vs $1.00 / PYUSD.
6. **Watch Kamino's own circuit breaker / reserve halt** — itself a high-signal event.

**Honest limits:** on-chain data alone **cannot** detect "NAV is lying" for nOPAL/sUSDai — if the issuer reports a wrong rate, every on-chain feed inherits it. Monotonicity + jump + staleness are proxies; pair with off-chain monitoring of issuer attestations.

## Sources (accessed 2026-11-28)
- Kamino prices https://api.kamino.finance/prices · Scope oracle types https://docs.kamino.com/curators/markets/scope-oracle-types.md
- Pyth registry https://hermes.pyth.network/v2/price_feeds · USDY terminal https://app.pyth.com/explore/Crypto.USDY%2FUSD
- USDai/sUSDai on Solana https://solanacompass.com/news/usdais-gpu-backed-usdai-and-susdai-go-live-on-solana-with-kamino-and-jupiter-markets
- nOPAL / BlackOpal https://cryptobriefing.com/kamino-nopal-plume-vaults-re7-labs-rwa/
- Pyth redemption-rate feeds https://crypto.news/pyth-network-expands-defi-reach-with-crypto-redemption-rate-feeds/
