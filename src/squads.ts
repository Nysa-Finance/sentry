/**
 * Squads v4 — decode + verify pending (proposed-but-not-executed) transactions on-chain,
 * and flag inner instructions that target the Kamino klend program. Manual borsh decode
 * (SDK is web3.js-v1) + @solana/kit PDA derivation. Layout verified 2026-12-13 against the
 * Squads-Protocol/v4 program source.
 *
 * Accounts are owned by SQDS4…; `multisig` pubkey sits at offset 8 in Proposal + VaultTx.
 * PDAs: VaultTx ["multisig", ms, "transaction", u64le(i)]; Proposal = that + "proposal".
 */
import { address, getAddressEncoder, getAddressDecoder, getProgramDerivedAddress, type Address } from "@solana/kit";
import { createHash } from "node:crypto";
import type { RawAccount } from "./rpc.js";

export const SQUADS_PROGRAM = "SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf";

const DISC_MULTISIG = Buffer.from([224, 116, 121, 186, 68, 161, 79, 236]);
const DISC_PROPOSAL = Buffer.from([26, 94, 189, 187, 116, 136, 53, 33]);
const DISC_VAULT_TX = Buffer.from([168, 250, 162, 100, 81, 14, 162, 207]);
const DISC_CONFIG_TX = createHash("sha256").update("account:ConfigTransaction").digest().subarray(0, 8);

// Pending-but-not-executed statuses (u8 tag): 1=Active, 3=Approved.
export const PROPOSAL_STATUS = { Draft: 0, Active: 1, Rejected: 2, Approved: 3, Executing: 4, Executed: 5, Cancelled: 6 } as const;

const addrEnc = getAddressEncoder();
const addrDec = getAddressDecoder();
const utf8 = (s: string) => new TextEncoder().encode(s);
const u64le = (n: bigint): Uint8Array => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return new Uint8Array(b);
};

/** Derivations are slow and the scanner asks for the same open proposals every cycle. */
const derived = new Map<string, string>();
async function pda(seeds: Uint8Array[]): Promise<string> {
  const key = Buffer.concat(seeds).toString("hex");
  const known = derived.get(key);
  if (known) return known;
  const [p] = await getProgramDerivedAddress({ programAddress: address(SQUADS_PROGRAM), seeds });
  derived.set(key, String(p));
  return String(p);
}
const msBytes = (ms: string) => addrEnc.encode(address(ms)) as Uint8Array;

export const deriveVaultTxPda = (ms: string, index: bigint) => pda([utf8("multisig"), msBytes(ms), utf8("transaction"), u64le(index)]);
export const deriveProposalPda = (ms: string, index: bigint) => pda([utf8("multisig"), msBytes(ms), utf8("transaction"), u64le(index), utf8("proposal")]);
export const deriveVaultPda = (ms: string, index: number) => pda([utf8("multisig"), msBytes(ms), utf8("vault"), new Uint8Array([index])]);

function check(acct: RawAccount | null, disc: Buffer): Buffer | null {
  if (!acct || acct.owner !== SQUADS_PROGRAM) return null;
  if (acct.data.length < 8 || !acct.data.subarray(0, 8).equals(disc)) return null;
  return acct.data;
}

export interface MultisigInfo {
  timeLock: number;
  transactionIndex: bigint;
  staleTransactionIndex: bigint;
}
export function decodeMultisig(acct: RawAccount | null): MultisigInfo | null {
  const d = check(acct, DISC_MULTISIG);
  if (!d || d.length < 94) return null;
  return {
    timeLock: d.readUInt32LE(74),
    transactionIndex: d.readBigUInt64LE(78),
    staleTransactionIndex: d.readBigUInt64LE(86),
  };
}

export interface ProposalInfo {
  statusTag: number;
  timestamp: number; // seconds (0 for the Executing variant which has no payload)
}
export function decodeProposal(acct: RawAccount | null): ProposalInfo | null {
  const d = check(acct, DISC_PROPOSAL);
  if (!d || d.length < 49) return null;
  const statusTag = d[48]!;
  const timestamp = statusTag === PROPOSAL_STATUS.Executing ? 0 : Number(d.readBigInt64LE(49));
  return { statusTag, timestamp };
}

export interface InnerInstruction {
  programId: string;
  accounts: string[];
  dataHex: string;
}

export interface RawInstruction {
  programIdIndex: number;
  accountIndexes: number[];
  dataHex: string;
}
export interface AddressTableLookup {
  accountKey: string; // the ALT account address
  writableIndexes: number[];
  readonlyIndexes: number[];
}
export interface DecodedMessage {
  staticKeys: string[];
  instructions: RawInstruction[];
  lookups: AddressTableLookup[];
}

/** Settings of the multisig itself (members, threshold…): no program instructions inside. */
export const isConfigTransaction = (acct: RawAccount) => check(acct, DISC_CONFIG_TX) !== null;

/** Decode a VaultTransaction's message (static keys + raw instructions + ALT lookups). */
export function decodeVaultTransaction(acct: RawAccount | null): DecodedMessage | null {
  const d = check(acct, DISC_VAULT_TX);
  if (!d) return null;
  try {
    let o = 8 + 32 + 32 + 8 + 1 + 1 + 1; // disc, multisig, creator, index, bump, vault_index, vault_bump
    o += 4 + d.readUInt32LE(o); // ephemeral_signer_bumps: Vec<u8>
    o += 3; // message header: num_signers, num_writable_signers, num_writable_non_signers

    const keyCount = d.readUInt32LE(o);
    o += 4;
    const staticKeys: string[] = [];
    for (let i = 0; i < keyCount; i++) {
      staticKeys.push(String(addrDec.decode(d.subarray(o, o + 32)) as Address));
      o += 32;
    }

    const ixCount = d.readUInt32LE(o);
    o += 4;
    const instructions: RawInstruction[] = [];
    for (let i = 0; i < ixCount; i++) {
      const programIdIndex = d[o]!;
      o += 1;
      const accLen = d.readUInt32LE(o);
      o += 4;
      const accountIndexes = Array.from(d.subarray(o, o + accLen));
      o += accLen;
      const dataLen = d.readUInt32LE(o);
      o += 4;
      instructions.push({ programIdIndex, accountIndexes, dataHex: Buffer.from(d.subarray(o, o + dataLen)).toString("hex") });
      o += dataLen;
    }

    const lookupCount = d.readUInt32LE(o);
    o += 4;
    const lookups: AddressTableLookup[] = [];
    for (let i = 0; i < lookupCount; i++) {
      const accountKey = String(addrDec.decode(d.subarray(o, o + 32)) as Address);
      o += 32;
      const wLen = d.readUInt32LE(o);
      o += 4;
      const writableIndexes = Array.from(d.subarray(o, o + wLen));
      o += wLen;
      const rLen = d.readUInt32LE(o);
      o += 4;
      const readonlyIndexes = Array.from(d.subarray(o, o + rLen));
      o += rLen;
      lookups.push({ accountKey, writableIndexes, readonlyIndexes });
    }
    return { staticKeys, instructions, lookups };
  } catch {
    return null;
  }
}

/** Decode an Address Lookup Table account into its ordered address list (meta is 56 bytes). */
export function decodeAltAddresses(acct: RawAccount | null): string[] {
  if (!acct || acct.data.length < 56) return [];
  const out: string[] = [];
  for (let o = 56; o + 32 <= acct.data.length; o += 32) out.push(String(addrDec.decode(acct.data.subarray(o, o + 32)) as Address));
  return out;
}

/**
 * Resolve each instruction's program id + accounts against the full key list. Full keys =
 * static ++ (all ALTs' writable loaded) ++ (all ALTs' readonly loaded), per Solana v0.
 */
export function resolveInstructions(msg: DecodedMessage, altMap: Map<string, string[]>): InnerInstruction[] {
  const writable: string[] = [];
  const readonly: string[] = [];
  for (const lk of msg.lookups) {
    const a = altMap.get(lk.accountKey) ?? [];
    for (const i of lk.writableIndexes) writable.push(a[i] ?? "UNRESOLVED(alt-idx)");
  }
  for (const lk of msg.lookups) {
    const a = altMap.get(lk.accountKey) ?? [];
    for (const i of lk.readonlyIndexes) readonly.push(a[i] ?? "UNRESOLVED(alt-idx)");
  }
  const full = [...msg.staticKeys, ...writable, ...readonly];
  return msg.instructions.map((ix) => ({
    programId: full[ix.programIdIndex] ?? "UNRESOLVED(alt)",
    accounts: ix.accountIndexes.map((k) => full[k] ?? "UNRESOLVED(alt)"),
    dataHex: ix.dataHex,
  }));
}

// --- Kamino klend instruction classification ---------------------------------
const anchorDisc = (name: string) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8).toString("hex");
const DISC_UPDATE_LENDING_MARKET = anchorDisc("update_lending_market");
const DISC_UPDATE_RESERVE_CONFIG = anchorDisc("update_reserve_config");

// Hostile = freeze/halt-type changes that could trap the vault.
const LENDING_MARKET_MODE: Record<number, { label: string; hostile: boolean }> = {
  1: { label: "emergency_mode", hostile: true },
  14: { label: "borrowing_disabled", hostile: true },
};
const RESERVE_CONFIG_MODE: Record<number, { label: string; hostile: boolean }> = {
  38: { label: "reserve_status", hostile: true },
  56: { label: "reserve_emergency_mode", hostile: true },
  9: { label: "borrow_limit", hostile: false },
  8: { label: "deposit_limit", hostile: false },
};

export interface KlendClassification {
  isKlend: boolean;
  instruction: string; // update_lending_market | update_reserve_config | other
  mode: number | null;
  label: string;
  hostile: boolean;
  closes: "deposit" | "borrow" | null; // sets that limit of the reserve to 0: worth an alert, never an exit
}
export function classifyKlendInstruction(ix: InnerInstruction, klendProgramId: string): KlendClassification {
  if (ix.programId !== klendProgramId) return { isKlend: false, instruction: "", mode: null, label: "", hostile: false, closes: null };
  const data = Buffer.from(ix.dataHex, "hex");
  const disc = ix.dataHex.slice(0, 16);

  // Args after the 8-byte discriminator. A zero value switches the flag OFF: not hostile.
  if (disc === DISC_UPDATE_LENDING_MARKET && data.length >= 17) {
    return classified("update_lending_market", LENDING_MARKET_MODE, Number(data.readBigUInt64LE(8)), data[16]!); // mode u64, value [u8; 72]
  }
  if (disc === DISC_UPDATE_RESERVE_CONFIG && data.length >= 14) {
    const mode = data[8]!; // u8 (borsh enum), then value: Vec<u8> (u32 length)
    const limit = mode === 8 ? "deposit" : mode === 9 ? "borrow" : null;
    const closes = limit && data.length >= 21 && data.readBigUInt64LE(13) === 0n ? limit : null;
    return { ...classified("update_reserve_config", RESERVE_CONFIG_MODE, mode, data[13]!), closes };
  }
  return { isKlend: true, instruction: "other", mode: null, label: "klend_other", hostile: false, closes: null };
}

function classified(instruction: string, modes: Record<number, { label: string; hostile: boolean }>, mode: number, value: number): KlendClassification {
  const m = modes[mode];
  return { isKlend: true, instruction, mode, label: m?.label ?? `mode_${mode}`, hostile: (m?.hostile ?? false) && value !== 0, closes: null };
}
