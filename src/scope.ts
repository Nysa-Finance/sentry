/**
 * Kamino SCOPE reader — the ONLY price source (Kamino's own on-chain oracle; no external
 * APIs, no keys). We read the reserve's configured Scope `OraclePrices` account + its price
 * chain. Crucially, when Scope's circuit breaker trips, the raw price value is **0** (it is
 * never replaced by a market/historical price) — so a zeroed entry IS the breaker signal.
 *
 * OraclePrices layout: 8 disc + 32 oracle_mappings + prices[512] of DatedPrice(56B):
 *   value u64 LE @+0, exp u64 LE @+8, slot u64 @+16, unix_ts u64 @+24, generic_data[24];
 *   entry i @ 40 + i*56.
 */
const HEADER = 40;
const STRIDE = 56;

export interface ScopeRaw {
  value: bigint; // may be 0 (breaker tripped)
  exp: bigint;
  tsSec: number;
}

/** Read a raw entry. null ONLY if the index is out of range (missing), never for value 0. */
export function readScopeRawIndex(data: Buffer, i: number): ScopeRaw | null {
  const off = HEADER + i * STRIDE;
  if (off + STRIDE > data.length) return null;
  return { value: data.readBigUInt64LE(off), exp: data.readBigUInt64LE(off + 8), tsSec: Number(data.readBigUInt64LE(off + 24)) };
}

export interface ScopePrice {
  price: number | null; // product of the chain; null if tripped or missing
  tsSec: number | null; // oldest entry in the chain
  tripped: boolean; // any chain entry value == 0 → Scope circuit breaker tripped
  missing: boolean; // any chain index out of range → degraded
}

/** Compute the reserve's Scope price from its priceChain (klend multiplies the entries). */
export function readScopePrice(data: Buffer, chain: number[]): ScopePrice {
  if (chain.length === 0) return { price: null, tsSec: null, tripped: false, missing: true };
  let price = 1;
  let tsSec = Number.POSITIVE_INFINITY;
  for (const i of chain) {
    const e = readScopeRawIndex(data, i);
    if (!e) return { price: null, tsSec: null, tripped: false, missing: true };
    if (e.value === 0n) return { price: null, tsSec: null, tripped: true, missing: false };
    price *= Number(e.value) / 10 ** Number(e.exp);
    if (e.tsSec > 0 && e.tsSec < tsSec) tsSec = e.tsSec;
  }
  return { price, tsSec: Number.isFinite(tsSec) ? tsSec : null, tripped: false, missing: false };
}
