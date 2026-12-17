# ADR 0001 — Language: TypeScript for layers 1 & 2

**Status:** accepted (2026-11-28)

## Context
Sentry must read Kamino kVault/lending/reserve + Scope oracle state and (later) sign Allocation-Admin reallocations.

## Decision
Use **TypeScript / Node (npm)** for the data layer and detectors.

## Why
- The only **official, actively-maintained** Kamino SDKs are TypeScript: `@kamino-finance/klend-sdk` v14.0.1 (2026-11-26), `scope-sdk` v14, `kliquidity-sdk`. No official Rust crate; no official Python SDK.
- TS easily meets the 0.2 s staleness target with Alchemy gRPC.
- Avoids reimplementing Kamino account decoders / scaled-fraction math in another language.

## Consequences
- Whole dependency tree pins to **`@solana/kit` (web3.js v2)** + `@solana-program/*` (forced by klend-sdk v14). Avoid web3.js v1 snippets/libs.
- If a hot path ever demands it, a Rust sidecar is possible later — not for v1.
