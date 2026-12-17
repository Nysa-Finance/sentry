# Suspected-minting detection — methodology

> Category 3 (counterparty) signal. Decision: **total mint supply vs a trailing moving
> average, INCREASE direction, 20% threshold.** Everything else below was considered and
> rejected for v1.

## Chosen method — supply-vs-MA (increase only)
- **Signal:** read the collateral token's **mint supply** on-chain (base-mint `u64 @ offset 36`,
  identical for SPL & Token-2022) each `counterparty_sec`; keep a trailing moving average over
  `supply_window_sec` (6h). `deviation = supply_now / MA − 1`.
- **Trigger:** `deviation ≥ supply_deviation_pct` (20%), **upper side only** — a supply *drop*
  (redemptions/burns) never triggers.
- **Gating:** `supply_min_consecutive` (2) consecutive readings + an independent 2nd-RPC confirm.
- **State:** compact window checkpoint (`data/supply-window.json`); warm-up until the window
  spans ~`supply_window_sec`, so a restart never triggers on a short window.
- **Why:** a sudden large, unexplained increase in a collateral token's supply is the on-chain
  fingerprint of an uncapped/exploited mint — the counterparty risk to our USDC backed by it.
  It's cheap (one account read), deterministic, and needs no issuer cooperation.

## Candidates considered and rejected (for v1)
| Candidate | Why rejected |
|---|---|
| **Mint/freeze authority change** | A capability/governance change, not an active exploit; high false-positive (routine key rotations). Removed per decision. |
| **cToken ↔ liquidity invariant drift** | Detects reserve accounting issues, not issuer over-mint; overlaps the RR/price detectors. |
| **Per-holder concentration / large transfer** | Needs indexer-scale data; out of the "mint account only" budget; noisy. |
| **Issuer attestation / off-chain NAV cross-check** | Requires trusting + polling an off-chain source; out of scope (on-chain only). |

## Known limits
- A *capped, legitimate* mint inside 20% over 6h won't trigger (by design — size, not existence).
- The MA is supply-only; it cannot tell a benign expansion from a malicious one — it flags the
  *shape* (sudden large increase). Pair with the RR/breaker detectors (a mint that dilutes value
  will also move the Scope price) for corroboration.
- Threshold/window are calibration knobs (`config/sentry.yaml`), tune in observe mode.
