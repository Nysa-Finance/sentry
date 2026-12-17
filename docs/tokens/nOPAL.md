# Token capability map — nOPAL (Nest BlackOpal LiquidStone II Vault)

Read directly from the Solana mint account over RPC on 2026-12-16. Solscan used only for
cross-checking.

| | |
|---|---|
| Mint | `GArhnnDj3GYhmQeApKVXaRv4TQFwhPcs3SNF6FXsTeXq` |
| Token standard | **classic SPL Token** (`TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`), 82 bytes, 6 decimals |
| Reserve (Kamino) | `nusghtnbEsKDW9xKfj2sUwHRrkkot9k8khtsVncQHsH` (Plume Vaults Market `HMNm3ZrAvG4zKVv5zpMDA6DKduc612156RUsdAAZf4TC`) |
| Issuer | Nest / BlackOpal (Plume) — vault share wrapping Brazilian credit receivables |

## Authorities (capabilities, NOT active states)
| Role | Address | Owner |
|---|---|---|
| mint authority = freeze authority | `2Q755RWTf9Wbw3JSY3zwmpLv7k2pfezsTbVmrsMjKoSM` | SPL Token (multisig) = Nest "Teller"/Plume Direct minter |

## Extensions
**None.** Classic SPL mint — no Token-2022 extensions, so no Pausable and no DefaultAccountState.

## Mint-level lock/pause: UNDETERMINABLE on Solana
- A classic SPL token has **no global token-level pause/lock** — the only SPL lock primitive is
  the freeze authority freezing *individual token accounts*, not the token as a whole.
- Nest's protocol-level "pause" (deposits/redemptions via the Teller) lives in Nest's **Plume**
  contracts and is **not reflected in the Solana mint**. There is no published Solana issuer IDL.
- Per the research rules, mint-pause is reported **undeterminable** — we do **not** assume.

Alternatives in effect for nOPAL: **supply_anomaly** (Detector 1) + the market monitor's
reserve-freeze/emergency coverage + the Squads governance scanner. No Detector-2 check is
enabled.

## Detector mapping (`config/assets/nopal.yaml`)
- **supply_anomaly**: mint supply vs 6h MA, upper-side ≥ 20%.
- **token_lock_mint_state**: `checks: {}` → status **"na"**, never Exits.

References: [nOPAL risk profile (pharos.watch)](https://pharos.watch/stablecoin/nopal-nest/),
[CoinGecko](https://www.coingecko.com/en/coins/nest-blackopal-liquidstone-ii-vault),
[Kamino × Plume Vaults launch](https://cryptobriefing.com/kamino-nopal-plume-vaults-re7-labs-rwa/).
