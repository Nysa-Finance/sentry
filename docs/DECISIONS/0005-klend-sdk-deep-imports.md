# ADR 0005 — Deep-import klend-sdk codegen decoders (avoid the root barrel)

**Status:** accepted (2026-12-03)

## Context
Importing from the package root `@kamino-finance/klend-sdk` transitively loads
`kliquidity-sdk` → its Orca utils → `require('@orca-so/whirlpools-client')`, which is
**not installed** (the `@solana/kit` v2 vs Orca v2.1 peer-dependency conflict flagged in
ADR 0001 / research). At runtime this throws `MODULE_NOT_FOUND`, even though we only need
to borsh-decode accounts.

## Decision
Import the codegen account decoders directly from the deep path, bypassing the barrel:
```ts
import { Reserve, LendingMarket } from "@kamino-finance/klend-sdk/dist/@codegen/klend/accounts/index.js";
```
Verified: these codegen modules import only borsh + `@solana/kit` — no kliquidity/Orca.

## Why
- We decode reserves/markets read-only; we do not need vault/Orca/APY machinery.
- Keeps the data layer's dependency surface minimal and avoids the broken transitive dep.
- The package has no `exports` map, so deep imports resolve fine.

## Consequences
- Prefer the codegen `Reserve`/`LendingMarket`/`Obligation` decoders over the high-level
  `KaminoMarket`/`KaminoReserve` classes (which pull the heavy graph) for read paths.
- If we later need a high-level class or kVault helpers that require Orca, install
  `@orca-so/whirlpools-client` explicitly and pin a consistent `@solana/kit` version first.
- Deep paths point at `dist/...`; revisit if a future klend-sdk adds an `exports` map.
