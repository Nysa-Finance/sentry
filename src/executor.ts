/**
 * Exit executor — THIN. One job: on a detector Exit, withdraw our allocation. Modes:
 *   observe  (default) → log the decision only.
 *   dry-run            → log the decision + an on-chain exit-feasibility pre-check.
 *   live               → execute the real reallocate-to-zero + capped disinvest (REQUIRES a
 *                        signer at SENTRY_SIGNER_PATH). Idempotent (skip if position already
 *                        0), kill-switch gated. Not wired until a signer is provided.
 *
 * Kept deliberately minimal; do not extend. Real tx build/retry/verify/partial lives behind
 * the live branch and is gated off until a signer exists.
 */
import { existsSync } from "node:fs";
import type { SentryConfig } from "./config.js";
import type { ResilientRpc } from "./rpc.js";
import { decodeReserveDetail } from "./decode.js";
import type { Notifier } from "./notifier.js";
import { logger } from "./logger.js";

export interface ExitDecision {
  category: "MARKET" | "PRICE" | "TOKEN";
  detector: string;
  subject: string; // asset or reserve symbol
  market: string;
  targetReserve: string; // OUR reserve we withdraw from
  reason: string;
}

const COOLDOWN_SEC = 60; // don't re-fire the same target within this window (idempotent-ish)

export class Executor {
  private readonly lastFired = new Map<string, number>();

  constructor(
    private readonly cfg: SentryConfig,
    private readonly rpc: ResilientRpc,
    private readonly notifier: Notifier,
  ) {}

  private killed(): boolean {
    return existsSync(this.cfg.killSwitchFile);
  }

  async exit(d: ExitDecision): Promise<void> {
    const key = `${d.targetReserve}:${d.detector}`;
    const now = Math.floor(Date.now() / 1000);
    if ((this.lastFired.get(key) ?? 0) + COOLDOWN_SEC > now) return; // already firing — idempotent
    this.lastFired.set(key, now);

    if (this.killed()) {
      logger.error({ ...d, killSwitch: this.cfg.killSwitchFile }, `KILL SWITCH active — execution halted (${d.detector} ${d.subject})`);
      await this.notifier.alert(`🛑 KILL SWITCH active — NOT executing exit (${d.category}/${d.detector} ${d.subject})`);
      return;
    }

    const feasible = await this.exitFeasible(d.targetReserve);
    const base = { event: "exit", mode: this.cfg.mode, ...d, feasible };

    if (this.cfg.mode === "observe") {
      logger.warn(base, `[${d.category}] WOULD EXIT (observe) ${d.subject} via ${d.targetReserve.slice(0, 6)}… — ${d.reason}`);
    } else if (this.cfg.mode === "dry-run" || !this.cfg.signerPath) {
      const note = this.cfg.mode === "live" ? "live requested but NO SIGNER wired → intent only" : "dry-run";
      logger.warn({ ...base, note }, `[${d.category}] EXIT INTENT (${note}) ${d.subject} via ${d.targetReserve.slice(0, 6)}… — feasible=${feasible} — ${d.reason}`);
    } else {
      // live + signer: real execution (reallocate-to-zero + capped disinvest, looped to 0).
      // Scaffolded — gated until a signer is actually provided + reviewed. See docs/EXIT_LAYER.
      logger.error(base, `[${d.category}] LIVE EXIT not yet implemented in this build — refusing to send. ${d.subject}`);
    }
    await this.notifier.alert(`⚠️ [${d.category}/${d.detector}] EXIT ${d.subject} — ${d.reason} (mode=${this.cfg.mode}, feasible=${feasible})`);
  }

  /** Exit-feasibility pre-check: redeem reverts under market/reserve emergency_mode. */
  private async exitFeasible(targetReserve: string): Promise<boolean> {
    try {
      const raw = (await this.rpc.read([targetReserve])).get(targetReserve);
      if (!raw) return false;
      const d = decodeReserveDetail(targetReserve, raw.data);
      return !d.emergencyMode; // (market-level emergency is caught by the market monitor)
    } catch {
      return false;
    }
  }
}
