/**
 * Squads pending-transaction scanner. For each watched multisig: read it, check every proposal
 * that could still execute, decode each VaultTransaction's inner instructions, and flag any klend
 * instruction — critical if it's a hostile mode (emergency/status) touching one of your monitored
 * markets/reserves, with the timelock ETA, sent once to Telegram when proposed and once when
 * approved. Observe-only (dry-run early warning).
 *
 * An Approved proposal stays executable however old it is, even once stale (Squads v4,
 * vault_transaction_execute), so the first cycle reads all of them; closed ones are never re-read.
 */
import { address, isOffCurveAddress } from "@solana/kit";
import type { RawAccount, Rpc } from "./rpc.js";
import type { Universe } from "./universe.js";
import { decodeMarket } from "./decode.js";
import { logger } from "./logger.js";
import type { Notifier } from "./notifier.js";
import type { SquadsStatus, StatusFile } from "./status.js";
import {
  decodeMultisig,
  decodeProposal,
  decodeVaultTransaction,
  decodeAltAddresses,
  resolveInstructions,
  isConfigTransaction,
  deriveProposalPda,
  deriveVaultPda,
  deriveVaultTxPda,
  classifyKlendInstruction,
  PROPOSAL_STATUS,
  type InnerInstruction,
} from "./squads.js";

export interface SquadsWatch {
  multisig: string;
  label: string;
}
export interface SquadsConfig {
  watch: SquadsWatch[];
  klendProgramId: string;
}

/** How a threat is worded in the Telegram group. */
const THREAT: Record<string, string> = {
  emergency_mode: "pause of the whole market",
  reserve_emergency_mode: "pause of a reserve",
  borrowing_disabled: "borrowing disabled",
  reserve_status: "reserve status change (obsolete or hidden)",
};

interface Scan {
  vault: string; // the multisig's authority, i.e. the owner of the markets it governs
  pauses: Set<string>; // accounts of every pending market pause
  complete: boolean; // every open proposal was understood
  alerts: Map<string, string>; // proposal + status → message for the team
}

export class SquadsMonitor {
  private readonly closed = new Map<string, Set<bigint>>(); // multisig → proposals that can never execute
  private readonly logged = new Set<string>(); // proposals already logged, per status
  private readonly alerted = new Set<string>(); // threats already delivered to Telegram, per status

  constructor(
    private readonly rpc: Rpc,
    private readonly cfg: SquadsConfig,
    private readonly u: Universe,
    private readonly status: StatusFile,
    private readonly notifier: Notifier,
  ) {}

  async runOnce(): Promise<void> {
    const nowSec = Math.floor(Date.now() / 1000);
    const accts = await this.rpc.getMultiple([...this.u.markets, ...this.cfg.watch.map((w) => w.multisig)]);
    const scans: Scan[] = [];
    let failed = false;
    for (const w of this.cfg.watch) {
      try {
        const scan = await this.scanMultisig(w, accts.get(w.multisig) ?? null, nowSec);
        if (scan) scans.push(scan);
      } catch (e) {
        failed = true;
        logger.error({ multisig: w.multisig, err: (e as Error).message }, `squads: scan failed for ${w.label}`);
      }
    }

    // A failed read leaves the previous status to age, like the other loops — unless there is a pause to report.
    if (!failed || scans.some((s) => s.pauses.size > 0)) this.publish(accts, scans, nowSec);

    // Not delivered → tried again next cycle.
    for (const [key, message] of scans.flatMap((s) => [...s.alerts])) {
      if (!this.alerted.has(key) && (await this.notifier.alert(message))) this.alerted.add(key);
    }
  }

  private publish(accts: Map<string, RawAccount | null>, scans: Scan[], nowSec: number): void {
    const entries: Record<string, SquadsStatus> = {};
    for (const market of this.u.markets) {
      const raw = accts.get(market);
      if (!raw) continue;
      const owner = decodeMarket(raw.data).admin;
      const governing = scans.find((s) => s.vault === owner);
      // No pause pending only if the multisig that owns the market is watched and fully read.
      entries[market] = {
        pausePending: scans.some((s) => s.pauses.has(market)) ? true : governing?.complete ? false : null,
        noMultisig: !isOffCurveAddress(address(owner)), // a multisig's vault is a PDA, never on the curve
      };
    }
    this.status.publish("squads", entries, nowSec);
  }

  private async scanMultisig(w: SquadsWatch, acct: RawAccount | null, nowSec: number): Promise<Scan | null> {
    const ms = decodeMultisig(acct);
    if (!ms) {
      logger.warn({ multisig: w.multisig, label: w.label }, `squads: ${w.label} is not a decodable Squads v4 Multisig (owner/discriminator) — skipping`);
      return null;
    }
    const scan: Scan = { vault: await deriveVaultPda(w.multisig, 0), pauses: new Set(), complete: true, alerts: new Map() };

    const closed = this.closed.get(w.multisig) ?? new Set<bigint>();
    this.closed.set(w.multisig, closed);
    const indices: bigint[] = [];
    for (let i = 1n; i <= ms.transactionIndex; i++) if (!closed.has(i)) indices.push(i);

    const propPdas = await Promise.all(indices.map((i) => deriveProposalPda(w.multisig, i)));
    const propAccts = await this.rpc.getMultiple(propPdas);
    const pending: { index: bigint; status: number; ts: number }[] = [];
    indices.forEach((i, k) => {
      const p = decodeProposal(propAccts.get(propPdas[k]!) ?? null);
      const stale = i <= ms.staleTransactionIndex;
      const { Draft, Active, Approved, Executing } = PROPOSAL_STATUS;
      if (p && (p.statusTag === Approved || (p.statusTag === Active && !stale))) pending.push({ index: i, status: p.statusTag, ts: p.timestamp });
      // Still open: a live draft, a batch being executed, or a live transaction with no proposal yet.
      else if (!(p?.statusTag === Executing || (!stale && (!p || p.statusTag === Draft)))) closed.add(i);
    });
    if (pending.length === 0) return scan;

    const vtPdas = await Promise.all(pending.map((p) => deriveVaultTxPda(w.multisig, p.index)));
    const vtAccts = await this.rpc.getMultiple(vtPdas);
    const msgs = vtPdas.map((pda) => decodeVaultTransaction(vtAccts.get(pda) ?? null));
    // Resolve Address Lookup Tables so program ids referenced via an ALT become visible.
    const altAddrs = [...new Set(msgs.flatMap((m) => m?.lookups.map((l) => l.accountKey) ?? []))];
    const altAccts = await this.rpc.getMultiple(altAddrs);
    const altMap = new Map(altAddrs.map((a) => [a, decodeAltAddresses(altAccts.get(a) ?? null)]));

    pending.forEach((p, k) => {
      const statusName = p.status === PROPOSAL_STATUS.Approved ? "Approved" : "Active";
      const logKey = `${w.multisig}:${p.index}:${statusName}`;
      const first = !this.logged.has(logKey);
      this.logged.add(logKey);
      const base = { multisig: w.multisig, label: w.label, proposalIndex: p.index.toString(), status: statusName };

      const msg = msgs[k];
      if (!msg) {
        const raw = vtAccts.get(vtPdas[k]!);
        // A closed account can't execute and a ConfigTransaction can't reach klend; a Batch could.
        const harmless = !raw || isConfigTransaction(raw);
        if (!harmless) scan.complete = false;
        if (first) logger.info(base, `squads ${w.label} #${p.index} ${statusName}: ${harmless ? "no program instructions" : "NOT READABLE (Batch?)"}`);
        return;
      }
      const ixs = resolveInstructions(msg, altMap);
      // Visibility: show every inner instruction's program id.
      if (first) logger.info({ ...base, programs: ixs.map((i) => i.programId) }, `squads ${w.label} #${p.index} ${statusName}: ${ixs.length} instruction(s) → ${ixs.map((i) => i.programId.slice(0, 8)).join(", ")}`);
      const eta = p.status === PROPOSAL_STATUS.Approved ? p.ts + ms.timeLock : null;
      const threats = new Set(ixs.flatMap((ix) => this.checkInstruction(ix, scan, first, base, eta, nowSec) ?? []));
      if (threats.size > 0) {
        const when = eta == null ? "proposed, waiting for approvals" : eta <= nowSec ? "approved, executable NOW" : `approved, executable from ${new Date(eta * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
        scan.alerts.set(logKey, `⏳ ${w.label}: ${[...threats].map((t) => THREAT[t] ?? t).join(", ")} — ${when}. Proposal #${p.index} of multisig ${w.multisig}`);
      }
    });
    return scan;
  }

  /** Returns the action if it threatens a monitored market. */
  private checkInstruction(ix: InnerInstruction, scan: Scan, first: boolean, base: { label: string; proposalIndex: string; status: string }, eta: number | null, nowSec: number): string | null {
    const cls = classifyKlendInstruction(ix, this.cfg.klendProgramId);
    if (!cls.isKlend) return null;
    if (cls.hostile && cls.label === "emergency_mode") ix.accounts.forEach((a) => scan.pauses.add(a));

    const touchesOurs = ix.accounts.some((a) => this.u.marketReserves.has(a) || [...this.u.marketReserves.values()].some((r) => r.includes(a)));
    const critical = cls.hostile && touchesOurs;
    if (!critical && !first) return null; // a threat is repeated every cycle, the rest is logged once
    const etaInSec = eta != null ? eta - nowSec : null;
    const log = critical ? logger.warn.bind(logger) : logger.info.bind(logger);
    log(
      {
        event: "pending_governance",
        ...base,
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
      `PENDING GOVERNANCE [${base.label}] #${base.proposalIndex} ${base.status}: klend ${cls.instruction} (${cls.label})` +
        `${touchesOurs ? " on YOUR market" : ""}${critical ? ` → DRY-RUN EXIT${etaInSec != null ? `, executable in ~${etaInSec}s` : ""}` : ""}`,
    );
    return critical ? cls.label : null;
  }
}
