# ADR 0004 — Default commitment: `finalized`

**Status:** accepted (2026-11-28)

## Context
Under Alpenglow (live 2026-10-21), finality is ~150 ms and `confirmed` ≈ `finalized`; `confirmed` is slated for removal in a future release.

## Decision
Default commitment for reads/subscriptions = **`finalized`**.

## Why
- `finalized` is now both **fast (~150 ms)** and **safe (irreversible)** — it satisfies the 0.2 s staleness target without rollback risk.
- Avoids building rollback/reorg handling that `processed` would require.
- Avoids depending on `confirmed`, which is being removed.

## Consequences
- Per-source override to `processed` is allowed only where an extra few tens of ms matter and with explicit rollback handling. Documented in config if ever used.
