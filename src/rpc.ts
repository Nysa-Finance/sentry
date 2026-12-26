/**
 * Read-only Solana RPC (Alchemy) via @solana/kit. Poll-based: getMultipleAccounts,
 * getAccountInfo (owner lookups), and getProgramAccounts (reserve discovery).
 */
import { createSolanaRpc, address, getBase58Decoder, type Base58EncodedBytes } from "@solana/kit";
import { Reserve } from "@kamino-finance/klend-sdk/dist/@codegen/klend/accounts/index.js";
import type { Commitment } from "./types.js";

export interface RawAccount {
  address: string;
  owner: string;
  data: Buffer;
}

/** Reserve account size = layout.span (8616) + 8 discriminator. */
const RESERVE_ACCOUNT_SIZE = 8624n;
/** Byte offset of Reserve.lendingMarket (8 disc + 8 version + 16 lastUpdate). */
const RESERVE_LENDING_MARKET_OFFSET = 32n;

/** getMultipleAccounts limit. */
const MAX_ACCOUNTS_PER_CALL = 100;

export class Rpc {
  private readonly rpc: ReturnType<typeof createSolanaRpc>;
  private readonly commitment: Commitment;

  constructor(url: string, commitment: Commitment) {
    this.rpc = createSolanaRpc(url);
    this.commitment = commitment;
  }

  /** Fetch multiple accounts; missing → null. */
  async getMultiple(addresses: string[]): Promise<Map<string, RawAccount | null>> {
    const out = new Map<string, RawAccount | null>();
    for (let i = 0; i < addresses.length; i += MAX_ACCOUNTS_PER_CALL) {
      const chunk = addresses.slice(i, i + MAX_ACCOUNTS_PER_CALL);
      const res = await this.rpc
        .getMultipleAccounts(chunk.map((a) => address(a)), { encoding: "base64", commitment: this.commitment })
        .send();
      res.value.forEach((acc, k) => {
        const key = chunk[k]!;
        out.set(key, acc ? { address: key, owner: acc.owner, data: Buffer.from(acc.data[0], "base64") } : null);
      });
    }
    return out;
  }

  /** Program that owns an account (for authority classification). null if the account doesn't exist. */
  async getAccountOwner(addr: string): Promise<string | null> {
    const info = await this.rpc.getAccountInfo(address(addr), { encoding: "base64", commitment: this.commitment }).send();
    return info.value?.owner ?? null;
  }

  /** Discover all Reserve accounts for a market, server-side filtered by lendingMarket. */
  async getReservesForMarket(klendProgramId: string, market: string): Promise<RawAccount[]> {
    const discriminatorB58 = getBase58Decoder().decode(Reserve.discriminator) as Base58EncodedBytes;
    const res = await this.rpc
      .getProgramAccounts(address(klendProgramId), {
        encoding: "base64",
        commitment: this.commitment,
        filters: [
          { dataSize: RESERVE_ACCOUNT_SIZE },
          { memcmp: { offset: 0n, bytes: discriminatorB58, encoding: "base58" } },
          { memcmp: { offset: RESERVE_LENDING_MARKET_OFFSET, bytes: market as Base58EncodedBytes, encoding: "base58" } },
        ],
      })
      .send();
    return res.map((a) => ({ address: String(a.pubkey), owner: a.account.owner, data: Buffer.from(a.account.data[0], "base64") }));
  }
}

/**
 * Resilient reader over a primary + optional independent secondary RPC. `read` fails over to
 * the secondary when the primary throws; `confirm` reads from the secondary (independent
 * re-read before an Exit) and falls back to the primary if none is configured.
 */
export class ResilientRpc {
  constructor(
    readonly primary: Rpc,
    readonly secondary: Rpc | null,
  ) {}

  async read(addresses: string[]): Promise<Map<string, RawAccount | null>> {
    try {
      return await this.primary.getMultiple(addresses);
    } catch (e) {
      if (!this.secondary) throw e;
      return this.secondary.getMultiple(addresses);
    }
  }

  /** Independent confirmation read (second provider). Throws if neither is reachable. */
  async confirm(addresses: string[]): Promise<Map<string, RawAccount | null>> {
    return (this.secondary ?? this.primary).getMultiple(addresses);
  }

  get hasSecondary(): boolean {
    return this.secondary !== null;
  }
}
