/**
 * Notifier — THIN. Routes Exit/health alerts to the log and (if configured) Telegram.
 * Best-effort: a failed send never throws into the detector path; `alert` says if it was delivered.
 * Do not extend.
 */
import type { TelegramConfig } from "./config.js";
import { logger } from "./logger.js";

export class Notifier {
  constructor(private readonly telegram: TelegramConfig | null) {}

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
    const { topicId } = this.telegram;
    try {
      let res = await this.post(message, topicId);
      if (res.status === 400 && topicId) {
        // Topic deleted, closed or mistyped: an alert in the wrong place beats one nobody sees.
        logger.warn({ topicId, body: (await res.text()).slice(0, 300) }, "notifier: Telegram refused the topic, writing outside it");
        res = await this.post(message);
      }
      // e.g. 400 wrong chat id, 403 bot removed from the group, 429 too many messages
      if (!res.ok) logger.warn({ status: res.status, body: (await res.text()).slice(0, 300) }, "notifier: Telegram refused the message (non-fatal)");
      return res.ok;
    } catch (e) {
      logger.warn({ err: (e as Error).message }, "notifier: Telegram send failed (non-fatal)");
      return false;
    }
  }

  private post(message: string, topicId?: number): Promise<Response> {
    const { botToken, chatId } = this.telegram!;
    return fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, message_thread_id: topicId, text: `[Sentry] ${message}` }),
      signal: AbortSignal.timeout(5000),
    });
  }
}
