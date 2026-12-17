# Token capability map — sUSDai (Staked USDai)

All facts below were read **directly from the Solana mint account over RPC** (getAccountInfo
jsonParsed + raw TLV scan) on 2026-12-16. Solscan was used only for cross-checking, never for
detection.

| | |
|---|---|
| Mint | `sUSDai6Y3GxysDEtA9BVcEFTaog6UZpYUVxJiMhAKYE` |
| Token standard | **Token-2022** (`TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`), 519 bytes, 6 decimals |
| Reserve (Kamino) | `5vq24eGz45YWt4x8ub4eiJHU952UgFKpCTyW7rLb8wF2` (sUSDai Market `BVJ1FvFfYuLbGX4qDNezqU6z2N3p8M2XNeGzabm86BzE`) |
| Issuer | USD.AI (sUSDai = staked/yield-bearing USDai) |

## Authorities (capabilities, NOT active states — never trigger on these)
| Role | Address | Owner |
|---|---|---|
| mint authority | `EFHsswyND6b1D6SDyp4xxQqUBWh7tZKQUr9ZNxudoRYe` | Token-2022 (multisig) |
| freeze authority | `5dnCPcdGKQ5CToUq4AbafWN2aP7aU9UQTENgzbNHjQw8` | wallet |
| permanent delegate | `5dnCPcdGKQ5CToUq4AbafWN2aP7aU9UQTENgzbNHjQw8` | wallet |
| pausable authority | `9baATD75Nxgeh96dSwJmyctJreYZNRNqFmrU7uXsSYRx` | wallet |

The existence of a freeze authority / permanent delegate is normal and is a **capability**, not
an active lock — we do not trigger on these.

## Token-2022 extensions (verified TLV types on the live mint)
| TLV type | Extension | Active-state field | Detector |
|---|---|---|---|
| 26 | **Pausable** | `paused` (u8 @ value+32; value = authority[32]+paused) — currently `false` | **token_lock_mint_state** → `true` ⇒ Exit |
| 12 | PermanentDelegate | — (capability) | ignore |
| 14 | TransferHook | `programId` currently **null** (no active hook) | ignore |
| 18 | MetadataPointer | — | ignore |
| 19 | TokenMetadata | — | ignore |
| — | DefaultAccountState | **not present** (would be TLV type 6, `account_state==2`=Frozen) | N/A |

## What shows a lock/pause as ACTIVE (deterministic, on-chain)
- **Pausable `paused == true`** → the token itself is halted (all transfers/mints/burns blocked
  in one action). This is the primary Detector-2 check. ([Token-2022 extensions](https://rareskills.io/post/token-2022),
  [regulated-issuer controls](https://solana.com/developers/docs/tokenization/design/choosing-controls))
- *(DefaultAccountState==Frozen would also qualify but the extension is absent here.)*

## Detector mapping (`config/assets/susdai.yaml`)
- **supply_anomaly**: mint supply (base mint u64 @ off 36) vs 6h MA, upper-side ≥ 20%.
- **token_lock_mint_state**: `checks: { pausable_paused: true }`.
- Reserve/vault freeze is intentionally **out of scope here** — the reserve-level freeze
  (Kamino `emergency_mode`/reserve pause) is already covered by the market monitor
  (`docs/EVENTS.md` → `reserve_paused` / `market_emergency`). This task targets the TOKEN itself.

Reference: [permanent delegate](https://solana.com/docs/tokens/extensions/permanent-delegate),
[Token-2022 extension risks (Neodyme)](https://neodyme.io/en/blog/token-2022/).
