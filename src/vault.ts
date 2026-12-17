/**
 * Decode a Kamino kVault (lending vault) account and derive the reserves it is allocated
 * to — the vault's on-chain positions. Deep-import of the kvault codegen (no Orca/root
 * barrel). Lets Sentry take a vault address and discover its markets/reserves itself.
 */
import { VaultState } from "@kamino-finance/klend-sdk/dist/@codegen/kvault/accounts/index.js";
import { PROGRAM_ID as KVAULT_PROGRAM_ID } from "@kamino-finance/klend-sdk/dist/@codegen/kvault/programId.js";
import type { RawAccount } from "./rpc.js";

const DEFAULT_PUBKEY = "11111111111111111111111111111111";

export interface VaultAllocationInfo {
  reserve: string;
  weight: bigint; // targetAllocationWeight — 0 ⇒ not allocated / winding down
  ctokenAllocation: bigint; // actual cToken amount held for this reserve
}

export interface VaultInfo {
  tokenMint: string;
  vaultAdmin: string;
  allocationAdmin: string;
  baseVaultAuthority: string;
  reserves: string[]; // reserves with a configured allocation slot
  allocations: VaultAllocationInfo[]; // per-reserve weight + actual position
}

export function decodeVault(acct: RawAccount | null): VaultInfo | null {
  if (!acct || acct.owner !== String(KVAULT_PROGRAM_ID)) return null;
  let v: VaultState;
  try {
    v = VaultState.decode(Buffer.from(acct.data));
  } catch {
    return null;
  }
  const allocations = v.vaultAllocationStrategy
    .filter((a) => String(a.reserve) !== DEFAULT_PUBKEY)
    .map((a) => ({ reserve: String(a.reserve), weight: BigInt(a.targetAllocationWeight.toString()), ctokenAllocation: BigInt(a.ctokenAllocation.toString()) }));
  return {
    tokenMint: String(v.tokenMint),
    vaultAdmin: String(v.vaultAdminAuthority),
    allocationAdmin: String(v.allocationAdmin),
    baseVaultAuthority: String(v.baseVaultAuthority),
    reserves: [...new Set(allocations.map((a) => a.reserve))],
    allocations,
  };
}
