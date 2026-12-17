# Solana timing & consensus — verified 2026-11-28

> Verify again before relying on these; Solana is changing fast. All facts below checked against primary/secondary sources on 2026-11-28.

## Slot time
- **~200 ms slots live on mainnet-beta** since **2026-10-09** (SIMD-0525, final step of a 400→350→300→250→200 ms rollout). ~**432,000 slots/day** (≈ double the old 400 ms rate). Epochs now ~24h.
- Per-block compute was cut proportionally, so **TPS did not double** — half the work, twice as often.
- **Do NOT hardcode slot duration.** Use wall-clock + `getBlockTime(slot)` for all staleness/timeout math.

## Alpenglow (new consensus)
- **Live on mainnet-beta** since **2026-10-21** (slot 459,653,000, epoch 1064). Retires TowerBFT + PoH; introduces Votor (finalization) + Rotor (propagation).
- **Target finality ~150 ms** median (~100 ms best case). This is a design target; no credible *measured* post-launch median was confirmable — treat 150 ms as target.

## Commitment levels (matters for our default)
- `processed` = node's latest block, may be on a fork. `confirmed` = supermajority voted. `finalized` = rooted/irreversible.
- **Under Alpenglow, `confirmed` and `finalized` now describe effectively the same state (~150 ms).** The old speed-vs-safety tradeoff collapses.
- **`confirmed` is slated for removal** in a future release (per Triton integrator guide).
- **→ Sentry default commitment = `finalized`** (now fast *and* safe; avoids rollback handling). Use `processed` only per-source if we ever need the absolute edge, with explicit rollback handling.

## Blockhash validity window (matters for executor retry)
- **Still 150 blocks** (unchanged protocol constant) — but at 200 ms that is **~30 s wall-clock** (~32.3 s measured 2026-11-21).
- Executor must compute expiry from wall-clock, assume ~30 s, and lean on durable nonces for any human-in-the-loop delay.

## Alpenglow gotchas for our ingestion
- **Validator votes are no longer transactions** (they were ~56% of txs) — TPS dashboards show an apparent drop; our tx-based logic must not assume votes appear.
- A slot can host **multiple candidate blocks** (`bank_id`, Agave 4.3+). **Snapshot builder must dedupe by blockhash** and buffer per `(slot, bank_id)`.

## Sources
- Anza Alpenglow: https://www.anza.xyz/alpenglow · The Block (2026-10-21): https://www.theblock.co/news/ecosystems/2026-10-21-anzas-alpenglow-goes-live-on-solana-cutting-finality-to-150-milliseconds-421508
- SIMD-0525 complete (epoch 1053): https://solanacompass.com/news/solanas-200ms-slot-time-is-live-on-mainnet-at-epoch-1053-completing-simd-0525
- Triton Alpenglow integrator guide: https://solanacompass.com/news/triton-one-publishes-alpenglow-integrator-guide-what-solana-rpc-grpc-and-indexing-users-must-change
- Blockhash ~30s: https://dev.to/sankettt/your-solana-blockhash-now-expires-in-about-30-seconds-and-how-i-found-out-p44
- Commitments: https://docs.solanalabs.com/consensus/commitments
