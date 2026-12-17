# Independent spot price sources per token — verified 2026-12-03

> Grounds the `price_deviation` cross-check (docs/EVENTS.md). Live snapshots via
> DexScreener, GeckoTerminal, Jupiter Price API v3, CoinGecko + protocol docs.
> **Key doctrine:** a source only counts toward the median quorum if it passes the
> per-token depth/volume check AND is genuinely independent (not tracing to the
> same pool/rate as another "source").

## Verdict table

| Token | 2-independent-source quorum TODAY | Best sources | Detector mode |
|---|---|---|---|
| **USDY** | **YES** | Orca USDY/USDC (DEX) + Gate & Bybit USDY/USDT (CEX) + Switchboard NAV | spot-quorum + NAV |
| **sUSDai** | **Marginal → YES** | Jup Lend AMM sUSDai/USDC (deep) + cross-chain DEX; NAV decomposition | spot (if ≥2 qualify) + oracle-vs-NAV fallback |
| **USDai (base)** | **NO on Solana** | PYUSD par anchor $1.00; optional Arbitrum spot | peg-band only |
| **nOPAL** | **NO** | none independent (all trace to 1 dead pool) | NAV-only; price_deviation = **not applicable** |

## 1. USDY — YES
- Live ≈ $1.151 (yield-accruing). Token-2022.
- **DEX (Solana):** only non-circular deep pool = **Orca Whirlpool USDY/USDC ≈ $2.92M TVL, ~$11K/24h** (USDC-quoted). All other Solana pools are dust or RWA-vs-RWA (circular — exclude).
- **CEX (the real depth):** not on Binance/Coinbase/OKX/Kraken. **Gate.io USDY/USDT ~$4.07M/24h** (deepest), **Bybit USDY/USDT ~$1.69M/24h**, LBank ~$412K. Independent of Solana liquidity.
- **NAV anchor:** Ondo publishes **two Switchboard Solana feeds** — primary-market (NAV/redemption) and secondary-market (traded). Orca route sits ~10.5 bps from redemption price.
- **Programmatic:** Jupiter `lite-api.jup.ag/price/v3?ids=<mint>` (no key); DexScreener `/latest/dex/tokens/<mint>`; GeckoTerminal pools; CoinGecko `ondo-us-dollar-yield` `/tickers` (Gate/Bybit/LBank); Gate `api.gateio.ws/api/v4/spot/tickers?currency_pair=USDY_USDT`; Bybit `api.bybit.com/v5/market/tickers?category=spot&symbol=USDYUSDT`; Switchboard program `SW1TCH7qEPTdLsDHRgPuMQjbQxKdH2aBStViMFnt64f`.
- **Qualified quorum:** {Orca USDY/USDC, Gate USDY/USDT, Bybit USDY/USDT} → median; Switchboard primary = NAV leg. CEX is the deep independent leg (Solana DEX is thin).

## 2. sUSDai — Marginal → YES
- Live ≈ $1.128 (NAV-appreciating, GPU-loan credit risk; NOT $1-pegged).
- **DEX (Solana):** one genuinely deep pool = **Jup Lend AMM sUSDai/USDC ≈ $12.0M TVL, ~$130K/24h, USDC-quoted**, pool `G41Dqz9A1v39TT2MryR5BkZU2a7UzfUkiRHyJGuRfeyF`. ⚠️ **DexScreener MISSES this pool** (shows only Orca dust) — use Jupiter/GeckoTerminal for sUSDai. Everything else dust/circular.
- **CEX:** none. (CHIP, the USD.AI governance token, IS on Binance/Bybit — DIFFERENT asset, do not use.)
- **NAV decomposition:** `price(sUSDai) = price(USDai) × convertToAssets(sUSDai→USDai)`, USDai ≈ $1.00 (PYUSD-backed), convertToAssets ≈ 1.13. Canonical rate lives on EVM; on Solana it's a bridged LayerZero OFT — read the rate cross-chain or via protocol NAV oracle.
- **Independence note:** NAV-decomposition is the **NAV leg**, not an independent spot source. True spot independence = Jup Lend AMM (Solana) + cross-chain DEX aggregate (Ethereum Fluid / Arbitrum Curve/Uniswap). If cross-chain doesn't qualify → <2 spot sources → spot-quorum "not applicable"; fall back to oracle(Scope)-vs-NAV(convertToAssets) deviation.
- **Programmatic:** Jupiter ($1.1281), GeckoTerminal pools, CoinGecko `staked-usdai`.

## 3. USDai (base) — NO on Solana
- Target ~$1.00; live ≈ $0.999. **Solana liquidity ≈ zero** (DexScreener 0 pairs, Jupiter no price). Real liquidity on **Arbitrum** (Uniswap V4 USDAI/USDC ~$3.13M/24h).
- **CEX:** none. **Anchor:** 100% PYUSD-backed, permissionless mint/redeem at $1 → **par-anchor $1.00 is a reliable reference/floor**.
- **Programmatic:** CoinGecko `usdai`; DexScreener/GeckoTerminal for the **Arbitrum** contract only; Solana mint empty.
- **Treatment:** par-anchored peg ($1.00), not market-priced on Solana. Only relevant if a reserve holds base USDai (ours likely holds sUSDai — confirm in resolver).

## 4. nOPAL — NO
- 6 decimals. Tokenized RWA vault receipt (Plume/Nest), underlying = FX-hedged Brazilian credit-card receivables (~11% APY), ~$100M+ AUM.
- **No functioning Solana market.** DexScreener null; GeckoTerminal shows two dead nOPAL/USDC pools (Meteora ~$11.7K TVL / **$0.06/24h**; Orca ~$668 / **$0**). ⚠️ Every aggregator "price" derives from the **same single near-empty Meteora pool** and they disagree wildly — **$0.89 → $1.078 → $1.097 → $1.12 (~21-26% spread)** at ~$0 volume. **NOT independent sources.**
- **CEX:** none. **Decomposition:** none (underlying receivables have no public market).
- **Treatment:** strictly **NAV-priced exchange-rate asset**. `price_deviation` cross-check is **NOT APPLICABLE** (log, never exit). **Do NOT feed DEX aggregator prices into the quorum.** Protection comes from `bad_debt_realized` (exchange-rate monotonicity) + `oracle_stale`. Read the on-chain vault exchange rate / Nest NAV oracle directly.

## Design implications
- **USDY:** full quorum (DEX + CEX) + Switchboard NAV. CEX is the deep leg.
- **sUSDai:** one deep Solana pool → pair with cross-chain DEX if it qualifies, else oracle-vs-NAV(convertToAssets) fallback. NAV is the independence source.
- **USDai base:** par-anchor $1.00; no Solana spot.
- **nOPAL:** no independent spot → price_deviation N/A; alert via bad_debt/stale instead.

## Sources
DexScreener `api.dexscreener.com/latest/dex/tokens/<mint>` · GeckoTerminal `api.geckoterminal.com/api/v2/networks/solana/tokens/<mint>/pools` · Jupiter `lite-api.jup.ag/price/v3?ids=<mint>` · CoinGecko (`ondo-us-dollar-yield`, `staked-usdai`, `usdai`) · Ondo USDY/Switchboard https://ondo.finance/blog/ecosystem-partners-for-usdy-on-solana · USD.AI docs https://docs.usd.ai/depositor/susdai , https://docs.usd.ai/depositor/usdai · Nest vaults https://docs.nest.credit/about/available-vaults · sUSDai pool https://www.geckoterminal.com/solana/pools/G41Dqz9A1v39TT2MryR5BkZU2a7UzfUkiRHyJGuRfeyF
