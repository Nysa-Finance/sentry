import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAddressEncoder, getAddressDecoder, address } from "@solana/kit";
import { afterEach, describe, it, expect, vi } from "vitest";
import { LendingMarket } from "@kamino-finance/klend-sdk/dist/@codegen/klend/accounts/index.js";
import { DISCRIMINATOR as UPDATE_MARKET } from "@kamino-finance/klend-sdk/dist/@codegen/klend/instructions/updateLendingMarket.js";
import { DISCRIMINATOR as UPDATE_RESERVE } from "@kamino-finance/klend-sdk/dist/@codegen/klend/instructions/updateReserveConfig.js";
import type { RawAccount, ResilientRpc } from "../src/rpc.js";
import type { Universe } from "../src/universe.js";
import { SquadsMonitor } from "../src/squads-monitor.js";
import { StatusFile } from "../src/status.js";
import { Notifier } from "../src/notifier.js";
import { SQUADS_PROGRAM, PROPOSAL_STATUS, deriveProposalPda, deriveVaultPda, deriveVaultTxPda } from "../src/squads.js";

const KLEND = "KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD";
const key = (n: number) => String(getAddressDecoder().decode(new Uint8Array(32).fill(n)));
const bytes = (a: string) => Buffer.from(getAddressEncoder().encode(address(a)) as Uint8Array);
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };

const MULTISIG = key(1);
const GOVERNED = key(2);
const OTHER = key(3); // owned by a wallet

/** One multisig with one proposal (#1) that sets emergency_mode on GOVERNED (or a limit of it, taken as a reserve); returns what the page gets. */
async function pausePending(o: { status: number; stale: boolean; value: number; readable?: boolean; telegram?: boolean; limit?: { mode: number; watched: boolean } }) {
  const accounts = new Map<string, RawAccount>();
  const put = (a: string, owner: string, data: Buffer) => accounts.set(a, { address: a, owner, data });

  put(MULTISIG, SQUADS_PROGRAM, Buffer.concat([Buffer.from([224, 116, 121, 186, 68, 161, 79, 236]), Buffer.alloc(66), u32(0), u64(1), u64(o.stale ? 1 : 0)]));
  put(await deriveProposalPda(MULTISIG, 1n), SQUADS_PROGRAM, Buffer.concat([Buffer.from([26, 94, 189, 187, 116, 136, 53, 33]), Buffer.alloc(40), Buffer.from([o.status]), u64(1)]));

  const args = o.limit
    ? Buffer.concat([UPDATE_RESERVE, Buffer.from([o.limit.mode]), u32(8), u64(o.value), Buffer.from([0])])
    : Buffer.concat([UPDATE_MARKET, u64(1), Buffer.from([o.value]), Buffer.alloc(71)]);
  const message = Buffer.concat([
    Buffer.alloc(3), u32(2), bytes(KLEND), bytes(GOVERNED), // header + static keys
    u32(1), Buffer.from([0]), u32(1), Buffer.from([1]), u32(args.length), args, // one instruction
    u32(0), // no lookup tables
  ]);
  const disc = o.readable === false ? Buffer.alloc(8, 9) : Buffer.from([168, 250, 162, 100, 81, 14, 162, 207]);
  put(await deriveVaultTxPda(MULTISIG, 1n), SQUADS_PROGRAM, Buffer.concat([disc, Buffer.alloc(75), u32(0), message]));

  for (const [m, owner] of [[GOVERNED, await deriveVaultPda(MULTISIG, 0)], [OTHER, key(9)]] as const) {
    const data = Buffer.alloc(8 + LendingMarket.layout.span);
    LendingMarket.discriminator.copy(data);
    bytes(owner).copy(data, 24);
    put(m, KLEND, data);
  }

  const path = join(mkdtempSync(join(tmpdir(), "sentry-")), "status.json");
  const reads: string[][] = [];
  const rpc = {
    read: async (as: string[]) => {
      if (as.length > 0) reads.push(as);
      return new Map(as.map((a) => [a, accounts.get(a) ?? null]));
    },
  } as unknown as ResilientRpc;
  const universe = { markets: [GOVERNED, OTHER], marketReserves: new Map([[GOVERNED, []], [OTHER, []]]) } as unknown as Universe;
  const monitor = new SquadsMonitor(rpc, { watch: [{ multisig: MULTISIG, label: "test" }], klendProgramId: KLEND }, universe, new StatusFile(path), new Notifier(o.telegram ? { botToken: "T", chatId: "-100" } : null), () => {
    const watched = new Set(o.limit?.watched ? [GOVERNED] : []);
    return { deposit: watched, borrow: watched };
  });
  const cycle = async () => monitor.runOnce(await rpc.read(monitor.addresses()), 100);
  await cycle();
  const firstCycle = reads.length;
  await cycle(); // the second cycle must not forget an open proposal, nor read again what it does…
  expect(reads.length - firstCycle).toBe(1); // …so the read shared by every monitor is the only call
  const { Executed } = PROPOSAL_STATUS;
  const dead = o.status === Executed || (o.stale && o.status === PROPOSAL_STATUS.Active);
  const threat = !dead && (o.limit ? o.limit.watched && o.value === 0 : o.value !== 0 || o.readable === false);
  expect(reads.at(-1)!.includes(await deriveProposalPda(MULTISIG, 1n))).toBe(threat); // no threat → no longer read
  const { squads } = JSON.parse(readFileSync(path, "utf8"));
  expect([squads[GOVERNED].noMultisig, squads[OTHER].noMultisig]).toEqual([false, true]);
  return [squads[GOVERNED].pausePending, squads[OTHER].pausePending];
}

describe("pending market pause", () => {
  const { Active, Approved, Executed } = PROPOSAL_STATUS;
  it("alerts on a proposed or approved pause", async () => {
    expect(await pausePending({ status: Active, stale: false, value: 1 })).toEqual([true, null]);
    expect(await pausePending({ status: Approved, stale: false, value: 1 })).toEqual([true, null]);
  });
  it("still alerts when an approved pause is stale, but not an unapproved one", async () => {
    expect(await pausePending({ status: Approved, stale: true, value: 1 })).toEqual([true, null]);
    expect(await pausePending({ status: Active, stale: true, value: 1 })).toEqual([false, null]);
  });
  it("passes when it's executed or ends a pause", async () => {
    expect(await pausePending({ status: Executed, stale: false, value: 1 })).toEqual([false, null]);
    expect(await pausePending({ status: Active, stale: false, value: 0 })).toEqual([false, null]);
  });
  it("is unverified when a proposal can't be read", async () => {
    expect(await pausePending({ status: Active, stale: false, value: 1, readable: false })).toEqual([null, null]);
  });
});

describe("Telegram alert for a pending pause", () => {
  const { Active, Approved } = PROPOSAL_STATUS;
  afterEach(() => vi.unstubAllGlobals());
  /** The two cycles of pausePending against a fake Telegram; returns the texts it was asked to deliver. */
  const sent = async (status: number, value: number, answers: number[], limit?: { mode: number; watched: boolean }) => {
    const texts: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      expect(body.chat_id).toBe("-100");
      texts.push(body.text);
      return new Response("{}", { status: answers[texts.length - 1] ?? 200 });
    });
    await pausePending({ status, stale: false, value, telegram: true, ...(limit && { limit }) });
    return texts;
  };
  it("is sent once, and says if it can execute", async () => {
    expect(await sent(Active, 1, [])).toEqual([expect.stringContaining("pause of the whole market — proposed, waiting for approvals. Proposal #1")]);
    expect(await sent(Approved, 1, [])).toEqual([expect.stringContaining("approved, executable NOW")]);
  });
  it("is tried again when Telegram refuses it", async () => {
    expect(await sent(Active, 1, [429, 200])).toHaveLength(2);
  });
  it("isn't sent for the end of a pause", async () => {
    expect(await sent(Active, 0, [])).toEqual([]);
  });
  it("is sent for a watched limit going to 0, and only then", async () => {
    const [DEPOSIT, BORROW] = [8, 9];
    expect(await sent(Active, 0, [], { mode: DEPOSIT, watched: true })).toEqual([expect.stringContaining("deposits closed (limit set to 0) — proposed")]);
    expect(await sent(Approved, 0, [], { mode: BORROW, watched: true })).toEqual([expect.stringContaining("borrowing closed (limit set to 0) — approved")]);
    expect(await sent(Active, 256, [], { mode: DEPOSIT, watched: true })).toEqual([]); // its first byte is 0, the limit isn't
    expect(await sent(Active, 0, [], { mode: BORROW, watched: false })).toEqual([]);
  });
});
