/**
 * Squads pending-transaction scanner. For each watched multisig: read it, check every proposal
 * that could still execute, decode each VaultTransaction's inner instructions, and flag any klend
 * instruction — critical if it's a hostile mode (emergency/status) touching one of your monitored
 * markets/reserves, with the timelock ETA, sent once to Telegram when proposed and once when
 * approved. A deposit or borrow limit going to 0 is announced the same way, but is no reason to exit.
 * Observe-only (dry-run early warning).
 *
 * An Approved proposal stays executable however old it is, even once stale (Squads v4,
 * vault_transaction_execute), so the first cycle reads all of them. What a proposal does never
 * changes, so after that only the ones that are a threat, or not understood yet, are read again,
 * together with everything else Sentry reads. A new proposal costs a few extra calls, once.
 */
import { address, isOffCurveAddress } from "@solana/kit";
import type { RawAccount, ResilientRpc } from "./rpc.js";
import type { Universe } from "./universe.js";
import { decodeMarket } from "./decode.js";
import { logger } from "./logger.js";
import type { Notifier } from "./notifier.js";
import type { SquadsStatus, StatusFile } from "./status.js";
import type { LimitTargets } from "./limits-monitor.js";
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
  type MultisigInfo,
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
  deposit_limit: "deposits closed (limit set to 0)",
  borrow_limit: "borrowing closed (limit set to 0)",
};

/** Inner instructions; or no program instruction at all; or something that can't be ruled out. */
type Content = InnerInstruction[] | "harmless" | "unreadable";

interface Target {
  w: SquadsWatch;
  ms: MultisigInfo;
  open: { index: bigint; pda: string }[];
}
interface Pending {
  index: bigint;
  status: number;
  ts: number;
  txPda: string;
}
interface Scan {
  vault: string; // the multisig's authority, i.e. the owner of the markets it governs
  pauses: Set<string>; // accounts of every pending market pause
  complete: boolean; // every open proposal was understood
  alerts: Map<string, string>; // proposal + status → message for the team
}

export class SquadsMonitor {
  private readonly closed = new Map<string, Set<bigint>>(); // multisig → proposals that can never execute, or do no harm if they do
  private openPdas: string[] = []; // proposals whose status the next cycle has to read
  private readonly contents = new Map<string, Content>(); // transaction PDA → what it does
  private readonly logged = new Set<string>(); // proposals already logged, per status
  private readonly alerted = new Set<string>(); // threats already delivered to Telegram, per status

  constructor(
    private readonly rpc: Pick<ResilientRpc, "read">,
    private readonly cfg: SquadsConfig,
    private readonly u: Universe,
    private readonly status: StatusFile,
    private readonly notifier: Notifier,
    private readonly limits: () => LimitTargets, // changes with the universe
  ) {}

  /** What the next cycle has to read. */
  addresses(): string[] {
    return [...this.u.markets, ...this.cfg.watch.map((w) => w.multisig), ...this.openPdas];
  }

  async runOnce(accts: Map<string, RawAccount | null>, nowSec: number): Promise<void> {
    const targets: Target[] = [];
    for (const w of this.cfg.watch) {
      const ms = decodeMultisig(accts.get(w.multisig) ?? null);
      if (ms) targets.push({ w, ms, open: await this.notClosed(w.multisig, ms) });
      else logger.warn({ multisig: w.multisig, label: w.label }, `squads: ${w.label} is not a decodable Squads v4 Multisig (owner/discriminator) — skipping`);
    }

    // The known proposals came with the cycle's read; the ones created since then are read here.
    const isNew = targets.flatMap((t) => t.open.map((p) => p.pda)).filter((pda) => !accts.has(pda));
    const proposals = new Map([...accts, ...(await this.rpc.read(isNew))]);
    const pending = await Promise.all(targets.map((t) => this.pendingOf(t, proposals)));
    const contents = await this.readContents(pending.flat().map((p) => p.txPda));
    const scans = await Promise.all(targets.map((t, i) => this.scan(t, pending[i]!, contents, nowSec)));

    this.openPdas = targets.flatMap((t) => t.open.filter((p) => !this.closed.get(t.w.multisig)!.has(p.index)).map((p) => p.pda));

    this.publish(accts, scans, nowSec);

    // Not delivered → tried again next cycle.
    // Together: a slow Telegram holds up the shared cycle for one timeout at most.
    const due = scans.flatMap((s) => [...s.alerts]).filter(([key]) => !this.alerted.has(key));
    await Promise.all(due.map(async ([key, message]) => (await this.notifier.alert(message)) && this.alerted.add(key)));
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

  private async notClosed(multisig: string, ms: MultisigInfo): Promise<{ index: bigint; pda: string }[]> {
    const closed = this.closed.get(multisig);
    const indices: bigint[] = [];
    for (let i = 1n; i <= ms.transactionIndex; i++) if (!closed?.has(i)) indices.push(i);
    return Promise.all(indices.map(async (index) => ({ index, pda: await deriveProposalPda(multisig, index) })));
  }

  /** The proposals that could still execute; the ones that never will are remembered as closed. */
  private async pendingOf({ w, ms, open }: Target, proposals: Map<string, RawAccount | null>): Promise<Pending[]> {
    const { Draft, Active, Approved, Executing } = PROPOSAL_STATUS;
    const closed = this.closed.get(w.multisig) ?? new Set<bigint>();
    this.closed.set(w.multisig, closed);
    const pending: Pending[] = [];
    for (const { index, pda } of open) {
      const p = decodeProposal(proposals.get(pda) ?? null);
      const stale = index <= ms.staleTransactionIndex;
      if (p && (p.statusTag === Approved || (p.statusTag === Active && !stale))) {
        pending.push({ index, status: p.statusTag, ts: p.timestamp, txPda: await deriveVaultTxPda(w.multisig, index) });
      }
      // Still open: a live draft, a batch being executed, or a live transaction with no proposal yet.
      else if (!(p?.statusTag === Executing || (!stale && (!p || p.statusTag === Draft)))) closed.add(index);
    }
    return pending;
  }

  /** What each transaction does. It never changes once created, so it is read only the first time. */
  private async readContents(txPdas: string[]): Promise<Map<string, Content>> {
    const out = new Map<string, Content>();
    const unread = txPdas.filter((pda) => {
      const known = this.contents.get(pda);
      if (known) out.set(pda, known);
      return !known;
    });
    const accts = await this.rpc.read(unread);
    const msgs = unread.map((pda) => decodeVaultTransaction(accts.get(pda) ?? null));
    // Resolve Address Lookup Tables so program ids referenced via an ALT become visible.
    const altAddrs = [...new Set(msgs.flatMap((m) => m?.lookups.map((l) => l.accountKey) ?? []))];
    const altAccts = await this.rpc.read(altAddrs);
    const altMap = new Map(altAddrs.map((a) => [a, decodeAltAddresses(altAccts.get(a) ?? null)]));

    unread.forEach((pda, i) => {
      const msg = msgs[i];
      const raw = accts.get(pda);
      // A closed account can't execute and a ConfigTransaction can't reach klend; a Batch could.
      const content: Content = msg ? resolveInstructions(msg, altMap) : !raw || isConfigTransaction(raw) ? "harmless" : "unreadable";
      out.set(pda, content);
      // Read again next cycle while something is missing: a lookup table can still be extended.
      const settled = Array.isArray(content) ? !content.some((ix) => [ix.programId, ...ix.accounts].some((a) => a.startsWith("UNRESOLVED"))) : raw != null;
      if (settled) this.contents.set(pda, content);
    });
    return out;
  }

  private async scan({ w, ms }: Target, pending: Pending[], contents: Map<string, Content>, nowSec: number): Promise<Scan> {
    const scan: Scan = { vault: await deriveVaultPda(w.multisig, 0), pauses: new Set(), complete: true, alerts: new Map() };
    for (const p of pending) {
      const statusName = p.status === PROPOSAL_STATUS.Approved ? "Approved" : "Active";
      const logKey = `${w.multisig}:${p.index}:${statusName}`;
      const first = !this.logged.has(logKey);
      this.logged.add(logKey);
      const base = { multisig: w.multisig, label: w.label, proposalIndex: p.index.toString(), status: statusName };

      const ixs = contents.get(p.txPda)!;
      // Fully understood and no threat to any Kamino market: its status doesn't matter any more.
      if (this.contents.has(p.txPda) && ixs !== "unreadable" && (ixs === "harmless" || !ixs.some((ix) => this.isThreat(ix)))) this.closed.get(w.multisig)!.add(p.index);
      if (!Array.isArray(ixs)) {
        if (ixs === "unreadable") scan.complete = false;
        if (first) logger.info(base, `squads ${w.label} #${p.index} ${statusName}: ${ixs === "harmless" ? "no program instructions" : "NOT READABLE (Batch?)"}`);
        continue;
      }
      // Visibility: show every inner instruction's program id.
      if (first) logger.info({ ...base, programs: ixs.map((i) => i.programId) }, `squads ${w.label} #${p.index} ${statusName}: ${ixs.length} instruction(s) → ${ixs.map((i) => i.programId.slice(0, 8)).join(", ")}`);
      const eta = p.status === PROPOSAL_STATUS.Approved ? p.ts + ms.timeLock : null;
      const threats = new Set(ixs.flatMap((ix) => this.checkInstruction(ix, scan, first, base, eta, nowSec) ?? []));
      if (threats.size > 0) {
        const when = eta == null ? "proposed, waiting for approvals" : eta <= nowSec ? "approved, executable NOW" : `approved, executable from ${new Date(eta * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
        scan.alerts.set(logKey, `⏳ ${w.label}: ${[...threats].map((t) => THREAT[t] ?? t).join(", ")} — ${when}. Proposal #${p.index} of multisig ${w.multisig}`);
      }
    }
    return scan;
  }

  private isThreat(ix: InnerInstruction): boolean {
    return classifyKlendInstruction(ix, this.cfg.klendProgramId).hostile || this.closesLimit(ix);
  }

  /** Sets to 0 a limit we watch. Other reserves have limits that are 0 by design. */
  private closesLimit(ix: InnerInstruction): boolean {
    const { closes } = classifyKlendInstruction(ix, this.cfg.klendProgramId);
    return closes !== null && ix.accounts.some((a) => this.limits()[closes].has(a));
  }

  /** Returns the action if it threatens a monitored market. */
  private checkInstruction(ix: InnerInstruction, scan: Scan, first: boolean, base: { label: string; proposalIndex: string; status: string }, eta: number | null, nowSec: number): string | null {
    const cls = classifyKlendInstruction(ix, this.cfg.klendProgramId);
    if (!cls.isKlend) return null;
    if (cls.hostile && cls.label === "emergency_mode") ix.accounts.forEach((a) => scan.pauses.add(a));

    const touchesOurs = ix.accounts.some((a) => this.u.marketReserves.has(a) || [...this.u.marketReserves.values()].some((r) => r.includes(a)));
    const critical = cls.hostile && touchesOurs;
    const closesLimit = this.closesLimit(ix);
    if (!critical && !first) return closesLimit ? cls.label : null; // a threat is repeated every cycle, the rest is logged once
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
    return critical || closesLimit ? cls.label : null;
  }
}
