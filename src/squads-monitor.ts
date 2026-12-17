/**
 * Squads pending-transaction scanner. For each watched multisig: read it, enumerate the
 * open proposals (indices stale+1 … transaction_index, capped by max_lookback), keep
 * Active/Approved, decode each VaultTransaction's inner instructions, and flag any klend
 * instruction — critical if it's a hostile mode (emergency/status) touching one of your
 * monitored markets/reserves, with the timelock ETA. Observe-only (dry-run early warning).
 */
import type { Rpc } from "./rpc.js";
import { logger } from "./logger.js";
import {
  decodeMultisig,
  decodeProposal,
  decodeVaultTransaction,
  decodeAltAddresses,
  resolveInstructions,
  isPending,
  deriveProposalPda,
  deriveVaultTxPda,
  classifyKlendInstruction,
  PROPOSAL_STATUS,
} from "./squads.js";

export interface SquadsWatch {
  multisig: string;
  label: string;
}
export interface SquadsConfig {
  watch: SquadsWatch[];
  maxLookback: number;
  pollIntervalSec: number;
  klendProgramId: string;
}

export class SquadsMonitor {
  constructor(
    private readonly rpc: Rpc,
    private readonly cfg: SquadsConfig,
    private readonly ourPubkeys: Set<string>, // monitored markets + their reserves
  ) {}

  async runOnce(): Promise<void> {
    const nowSec = Math.floor(Date.now() / 1000);
    for (const w of this.cfg.watch) {
      try {
        await this.scanMultisig(w, nowSec);
      } catch (e) {
        logger.error({ multisig: w.multisig, err: (e as Error).message }, `squads: scan failed for ${w.label}`);
      }
    }
  }

  private async scanMultisig(w: SquadsWatch, nowSec: number): Promise<void> {
    const ms = decodeMultisig((await this.rpc.getMultiple([w.multisig])).get(w.multisig) ?? null);
    if (!ms) {
      logger.warn({ multisig: w.multisig, label: w.label }, `squads: ${w.label} is not a decodable Squads v4 Multisig (owner/discriminator) — skipping`);
      return;
    }

    const floor = ms.staleTransactionIndex + 1n;
    const start = ms.transactionIndex - BigInt(this.cfg.maxLookback) + 1n;
    const from = start > floor ? start : floor;
    const indices: bigint[] = [];
    for (let i = from; i <= ms.transactionIndex && i > 0n; i++) indices.push(i);
    if (indices.length === 0) {
      logger.info({ multisig: w.multisig, label: w.label, txIndex: ms.transactionIndex.toString() }, `squads ${w.label}: no indices to scan`);
      return;
    }

    const propPdas = await Promise.all(indices.map((i) => deriveProposalPda(w.multisig, i)));
    const propAccts = await this.rpc.getMultiple(propPdas);
    const pending: { index: bigint; status: number; ts: number }[] = [];
    indices.forEach((i, k) => {
      const p = decodeProposal(propAccts.get(propPdas[k]!) ?? null);
      if (p && isPending(p.statusTag)) pending.push({ index: i, status: p.statusTag, ts: p.timestamp });
    });

    logger.info(
      { multisig: w.multisig, label: w.label, scanned: indices.length, pending: pending.length, pendingIndices: pending.map((p) => p.index.toString()) },
      `squads ${w.label}: scanned ${indices.length} index(es), ${pending.length} pending`,
    );
    if (pending.length === 0) return;

    const vtPdas = await Promise.all(pending.map((p) => deriveVaultTxPda(w.multisig, p.index)));
    const vtAccts = await this.rpc.getMultiple(vtPdas);

    for (let k = 0; k < pending.length; k++) {
      const p = pending[k]!;
      const statusName = p.status === PROPOSAL_STATUS.Approved ? "Approved" : "Active";
      const msg = decodeVaultTransaction(vtAccts.get(vtPdas[k]!) ?? null);
      if (!msg) {
        logger.info({ multisig: w.multisig, label: w.label, proposalIndex: p.index.toString(), status: statusName }, `squads ${w.label} #${p.index} ${statusName}: not a VaultTransaction (ConfigTransaction/Batch)`);
        continue;
      }
      // Resolve Address Lookup Tables so program ids referenced via an ALT become visible.
      const altMap = new Map<string, string[]>();
      if (msg.lookups.length > 0) {
        const altAddrs = msg.lookups.map((l) => l.accountKey);
        const altAccts = await this.rpc.getMultiple(altAddrs);
        for (const a of altAddrs) altMap.set(a, decodeAltAddresses(altAccts.get(a) ?? null));
      }
      const ixs = resolveInstructions(msg, altMap);
      // Visibility: show every inner instruction's program id.
      logger.info(
        { multisig: w.multisig, label: w.label, proposalIndex: p.index.toString(), status: statusName, programs: ixs.map((i) => i.programId) },
        `squads ${w.label} #${p.index} ${statusName}: ${ixs.length} instruction(s) → ${ixs.map((i) => i.programId.slice(0, 8)).join(", ")}`,
      );

      for (const ix of ixs) {
        const cls = classifyKlendInstruction(ix, this.cfg.klendProgramId);
        if (!cls.isKlend) continue;
        const touchesOurs = ix.accounts.some((a) => this.ourPubkeys.has(a));
        const eta = p.status === PROPOSAL_STATUS.Approved ? p.ts + ms.timeLock : null;
        const etaInSec = eta != null ? eta - nowSec : null;
        const critical = cls.hostile && touchesOurs;

        const log = critical ? logger.warn.bind(logger) : logger.info.bind(logger);
        log(
          {
            event: "pending_governance",
            multisig: w.multisig,
            label: w.label,
            proposalIndex: p.index.toString(),
            status: statusName,
            klendInstruction: cls.instruction,
            mode: cls.mode,
            action: cls.label,
            hostile: cls.hostile,
            touchesMonitoredMarket: touchesOurs,
            accounts: ix.accounts,
            eta,
            etaInSec,
            dryRunExit: critical,
          },
          `PENDING GOVERNANCE [${w.label}] #${p.index} ${statusName}: klend ${cls.instruction} (${cls.label})` +
            `${touchesOurs ? " on YOUR market" : ""}${critical ? ` → DRY-RUN EXIT${etaInSec != null ? `, executable in ~${etaInSec}s` : ""}` : ""}`,
        );
      }
    }
  }
}
