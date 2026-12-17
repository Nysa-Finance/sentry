/**
 * Notifier — THIN. Routes Exit/health alerts to the log and (if configured) Telegram.
 * Best-effort: a failed send never throws into the detector path. Do not extend.
 */
import { logger } from "./logger.js";

export class Notifier {
  constructor(private readonly telegram: { botToken: string; chatId: string } | null) {}

  async alert(message: string): Promise<void> {
    await this.send(message);
  }

  async heartbeat(message: string): Promise<void> {
    logger.info({ event: "heartbeat" }, message);
    // Heartbeats stay in the log; only alerts go to Telegram to avoid noise.
  }

  private async send(message: string): Promise<void> {
    if (!this.telegram) return;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 5000);
      await fetch(`https://api.telegram.org/bot${this.telegram.botToken}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: this.telegram.chatId, text: `[Sentry] ${message}` }),
        signal: ctrl.signal,
      }).finally(() => clearTimeout(t));
    } catch (e) {
      logger.warn({ err: (e as Error).message }, "notifier: Telegram send failed (non-fatal)");
    }
  }
}
