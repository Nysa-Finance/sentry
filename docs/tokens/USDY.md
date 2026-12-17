# Token capability map — USDY (Ondo US Dollar Yield)

Read directly from the Solana mint account over RPC on 2026-12-17. Solscan used only for
cross-checking.

| | |
|---|---|
| Mint | `A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6` |
| Token standard | **classic SPL Token** (`TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`), 82 bytes, 6 decimals |
| Reserve (Kamino) | `rpTGWR3JDjjPfXLCg5Fx1GpSdUxPt1pxW7fwXGUT6js` (market `F4uLsGZT4YnHDcemtoYDz2LBZKLmwTB1wzkwS6oqygvy`) |
| Issuer | Ondo (yield-accruing tokenized US Treasuries) |

> ⚠️ Correction: `docs/RESEARCH/2026-11-28-rwa-oracles.md` listed this mint as "Token-2022,
> InterestBearing." On-chain it is a **classic SPL** mint with **no extensions** (82 bytes,
> owner `Tokenkeg…`). The on-chain read is authoritative.

## Authorities (capabilities, NOT active states — never trigger on these)
| Role | Address | Owner |
|---|---|---|
| mint authority | `4n1tRQHKQyFw6sd7uw7iXrPsEiiB4xJr3UxVEaZoNxWp` | — |
| freeze authority | `51QVCuHfL1FeNjd8BDeffCKhCcAYoULnVB3yjNhShiuK` | — |

## Extensions
**None** (classic SPL). No Token-2022 Pausable, no DefaultAccountState.

## Mint-level lock/pause: none available
Like nOPAL, a classic SPL token has no global token-level pause — the only SPL lock primitive is
the freeze authority freezing *individual* token accounts. So the only deterministic on-chain lock
Sentry can detect for USDY is **the reserve's liquidity-supply vault token account being FROZEN**
(auto-derived from the reserve; `state == 2`). Any Ondo-side transfer restriction that isn't
reflected in the Solana mint/accounts is out of on-chain scope.

## Detector mapping (auto-configured by `src/universe.ts` — no per-token YAML)
- **Category 2 (price):** `kamino_breaker` (Scope price == 0) + `rr_vs_expected` (Scope RR vs
  APY-projected expected; USDY accrues ~stated yield, `apy_ref` in `config/sentry.yaml`).
- **Category 3 (counterparty):** `token_freeze_lock` → **vault-frozen only** (no mint pause);
  `suspected_minting` (supply +20% vs 6h MA). `isToken2022 = false` ⇒ Pausable/DefaultAccountState
  checks are skipped automatically.

References: [Ondo USDY](https://ondo.finance/usdy),
[USDY on Solana](https://ondo.finance/blog/ecosystem-partners-for-usdy-on-solana).
