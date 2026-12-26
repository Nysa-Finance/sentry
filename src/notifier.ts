/**
 * Notifier — THIN. Routes Exit/health alerts to the log and (if configured) Telegram.
 * Best-effort: a failed send never throws into the detector path; `alert` says if it was delivered.
 * Do not extend.
 */
import { logger } from "./logger.js";

export class Notifier {
  constructor(private readonly telegram: { botToken: string; chatId: string } | null) {}

  /** false = Telegram is configured but didn't take the message. */
  async alert(message: string): Promise<boolean> {
    return this.send(message);
  }

  async heartbeat(message: string): Promise<void> {
    logger.info({ event: "heartbeat" }, message);
    // Heartbeats stay in the log; only alerts go to Telegram to avoid noise.
  }

  private async send(message: string): Promise<boolean> {
    if (!this.telegram) return true;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 5000);
      const res = await fetch(`https://api.telegram.org/bot${this.telegram.botToken}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: this.telegram.chatId, text: `[Sentry] ${message}` }),
        signal: ctrl.signal,
      }).finally(() => clearTimeout(t));
      // e.g. 400 wrong chat id, 403 bot removed from the group, 429 too many messages
      if (!res.ok) logger.warn({ status: res.status, body: (await res.text()).slice(0, 300) }, "notifier: Telegram refused the message (non-fatal)");
      return res.ok;
    } catch (e) {
      logger.warn({ err: (e as Error).message }, "notifier: Telegram send failed (non-fatal)");
      return false;
    }
  }
}
