/**
 * SPL-Token / Token-2022 mint decoders (manual, consistent with our Pyth/Scope/Squads
 * decoders — no web3.js-v1 dependency). We read only the few fields the token detectors need:
 *   - mint supply (base mint, identical layout for SPL & Token-2022),
 *   - Token-2022 mint-level LOCK states: Pausable (`paused`) and DefaultAccountState (frozen).
 *
 * Base Mint (82 bytes): mint_authority COption<Pubkey>@0 (4+32), supply u64 LE @36,
 * decimals u8 @44, is_initialized @45, freeze_authority COption<Pubkey>@46.
 * Token-2022 extensions: base padded to 165, account_type u8 @165 (1=Mint), then TLV from
 * 166: each entry = type u16 LE, length u16 LE, value[length]. Extension type numbers and the
 * Pausable value layout (authority[32] + paused u8) were VERIFIED on the live sUSDai mint.
 */
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

const ACCOUNT_TYPE_OFFSET = 165;
const TLV_START = 166;
const EXT_DEFAULT_ACCOUNT_STATE = 6; // value: account_state u8 (2 = Frozen)
const EXT_PAUSABLE = 26; // value: authority[32] + paused u8  (verified on sUSDai)

/** Raw on-chain supply (base units). */
export function decodeMintSupplyRaw(data: Buffer): bigint {
  return data.readBigUInt64LE(36);
}

export function decodeMintDecimals(data: Buffer): number {
  return data.readUInt8(44);
}

/** UI supply = raw / 10^decimals. Safe in a JS number for realistic supplies. */
export function decodeMintSupplyUi(data: Buffer): number {
  return Number(decodeMintSupplyRaw(data)) / 10 ** decodeMintDecimals(data);
}

/** SPL / Token-2022 token-account `state` byte @ offset 108: 0 uninit, 1 init, 2 FROZEN. */
export function decodeTokenAccountFrozen(data: Buffer): boolean {
  return data.length > 108 && data.readUInt8(108) === 2;
}

export interface MintLockState {
  isToken2022: boolean;
  /** Token-2022 Pausable extension `paused` flag. null = extension absent / not Token-2022. */
  pausablePaused: boolean | null;
  /** Token-2022 DefaultAccountState == Frozen. null = extension absent / not Token-2022. */
  defaultAccountStateFrozen: boolean | null;
}

/**
 * Decode the mint-level LOCK states. For classic SPL (or a Token-2022 mint without these
 * extensions) the respective fields are null — meaning "no such lock capability exists",
 * which the detector treats as a non-trigger (never an Exit on absence).
 */
export function decodeMintLockState(data: Buffer, owner: string): MintLockState {
  if (owner !== TOKEN_2022_PROGRAM || data.length <= ACCOUNT_TYPE_OFFSET) {
    return { isToken2022: owner === TOKEN_2022_PROGRAM, pausablePaused: null, defaultAccountStateFrozen: null };
  }
  let pausablePaused: boolean | null = null;
  let defaultAccountStateFrozen: boolean | null = null;
  let off = TLV_START;
  while (off + 4 <= data.length) {
    const type = data.readUInt16LE(off);
    const len = data.readUInt16LE(off + 2);
    const vStart = off + 4;
    if (vStart + len > data.length) break;
    if (type === EXT_PAUSABLE && len >= 33) {
      pausablePaused = data.readUInt8(vStart + 32) !== 0;
    } else if (type === EXT_DEFAULT_ACCOUNT_STATE && len >= 1) {
      defaultAccountStateFrozen = data.readUInt8(vStart) === 2; // AccountState::Frozen
    }
    off = vStart + len;
  }
  return { isToken2022: true, pausablePaused, defaultAccountStateFrozen };
}
