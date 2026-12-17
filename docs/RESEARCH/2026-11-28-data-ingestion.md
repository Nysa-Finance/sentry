# Data ingestion options — verified 2026-11-28

Goal: ~0.2 s data staleness for a small fixed set (~tens) of known accounts:
collateral mints/token accounts, Kamino market + reserve accounts, oracle accounts, kVault state.

## Decision: Alchemy Yellowstone-compatible gRPC (primary) + getMultipleAccounts (reconcile)

**Alchemy now offers Yellowstone-compatible gRPC** (launched 2026-05-04), on **all tiers**, usage-based **$75/TB**, no monthly minimum, with **6,000-slot replay-on-reconnect** and regional endpoints. This is on the user's existing Alchemy plan — **no third-party provider needed.**

### Primary: Alchemy gRPC `accounts` subscription
- Sub-100 ms (often tens of ms) push, server-side filtering by account/owner, backpressure, replay/backfill on reconnect.
- Subscribe to our exact pubkey set. Read at `finalized` (now ~150 ms under Alpenglow) by default; `processed` only if we need the edge.
- Dedupe by blockhash / buffer per `(slot, bank_id)` (Alpenglow allows multiple candidate blocks per slot).

### Reconciliation / fallback: `getMultipleAccounts`
- **Max 100 accounts/call**; our set fits in ONE call. Cost **20 CU/call** on Alchemy.
- Steady reconcile every ~1–2 s to detect/repair any gaps + seed startup state.
- If the stream drops, temporarily poll ~200 ms to hold the staleness target until the stream recovers.
- Budget: 200 ms polling = 5 calls/s = 100 CU/s — fits inside even Alchemy's Free 300 CU/s; trivial on PAYG.

### Not recommended as sole method: raw WebSocket `accountSubscribe`
- Works and delivers latest state, but has the known "connected-but-silent, no replay" failure mode. gRPC gives us replay natively, so WS is only a secondary fallback with silence-detection + resubscribe + re-read.

## Cadence per source (all threat-relevant sources on the gRPC push stream)
| Source | Method | Cadence |
|---|---|---|
| Oracles (reserve-referenced + independent) | gRPC push | sub-second (tightest target) |
| Kamino reserves (liquidity/caps/status/config) | gRPC push | on-change |
| Lending market account (emergency_mode, borrow_disabled, owner) | gRPC push | on-change (rare but high-severity) |
| kVault allocation state | gRPC push | on-change |
| Token mints (freeze/mint authority, supply) | gRPC push + reconcile poll | on-change + ~2 s poll |
| Reconciliation (all accounts) | getMultipleAccounts | ~1–2 s (→ ~200 ms if stream down) |
| Full safety re-sync | getMultipleAccounts | ~10 s |

## Storage sizing note
~432,000 slots/day now (≈ double). We do NOT store per-block; we store per-cadence snapshots + signals. Plan retention/rotation around snapshot cadence, not block count. Snapshot log is append-heavy time-series → keep it out of SQLite's hot path (append-only JSONL/Parquet), SQLite for per-market state + signals.

## Alchemy specifics
- gRPC: Yellowstone-compatible, all tiers, $75/TB, 6,000-slot replay, regions: global/ewr/slc/fra/tyo.
- WS `accountSubscribe`/`programSubscribe` supported; default commitment `finalized` (request `processed`/`confirmed` explicitly); scope `programSubscribe` with dataSize/memcmp.
- `getMultipleAccounts` 20 CU/call, max 100 accounts.
- Throughput: Free 300 CU/s; PAYG 10,000→30,000 CU/s; ~$0.525/1M CU; token bucket over 10 s window.
- ~1,000 subs/connection is community-reported, not an official doc — confirm with Alchemy for our plan.

## Sources
- https://www.alchemy.com/solana-grpc · https://www.alchemy.com/blog/introducing-alchemy-solana-grpc · https://www.alchemy.com/docs/reference/yellowstone-grpc-overview
- CU costs https://www.alchemy.com/docs/reference/compute-unit-costs · throughput https://www.alchemy.com/docs/reference/throughput
- WS miss-updates caveat https://dev.to/sulimanmukhtar/solana-websockets-that-stay-connected-but-miss-updates-21f7
