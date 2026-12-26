/**
 * Telegram alerts — one message when a condition starts, a reminder while it lasts, one when it is
 * over. Every detector reports its condition each cycle; `null` (not verified) never ends an alert.
 * Open alerts are kept on disk, so a restart neither repeats them nor forgets to close them.
 */
import { readFileSync } from "node:fs";
import type { Notifier } from "./notifier.js";
import { writeJson, type Check } from "./status.js";

const REMIND_SEC = 6 * 3600;
const SETTLE_SEC = 600; // over only after this long without a trigger: a value hovering at its threshold must not spam
const RETRY_SEC = 30;

interface OpenAlert {
  title: string;
  detail: string;
  since: number;
  sentAt: number; // last message delivered; 0 = none yet
  okSince: number | null; // first good reading after the last trigger
}

export class Alerts {
  private readonly open: Record<string, OpenAlert>;
  private readonly sending = new Set<string>();
  private readonly retryAt = new Map<string, number>();

  constructor(
    private readonly notifier: Notifier,
    private readonly path: string,
  ) {
    this.open = load(path);
  }

  /**
   * `key` identifies the condition. Returns at once: detectors never wait for Telegram.
   * `remind: false` for what can last for months and needs no action: one message at the start, one at the end.
   */
  report(key: string, state: Check, title: string, detail = "", { remind = true } = {}): void {
    const now = nowSec();
    if (state === true) {
      const a = (this.open[key] ??= { title, detail, since: now, sentAt: 0, okSince: null });
      a.detail = detail;
      a.okSince = null;
    }
    const a = this.open[key];
    if (!a) return;
    if (state === false) a.okSince ??= now;
    void this.send(key, a, state === true && remind, now);
  }

  private async send(key: string, a: OpenAlert, mayRemind: boolean, now: number): Promise<void> {
    const over = a.okSince !== null && now - a.okSince >= SETTLE_SEC;
    const first = a.sentAt === 0;
    const remind = mayRemind && now - a.sentAt >= REMIND_SEC;
    if (!(over || first || remind) || this.sending.has(key) || now < (this.retryAt.get(key) ?? 0)) return;

    const what = a.detail ? `${a.title} (${a.detail})` : a.title;
    const text = over ? `✅ Alert over after ${duration(a.okSince! - a.since)}: ${a.title}` : first ? `🔴 ${what}` : `🔴 Still active after ${duration(now - a.since)}: ${what}`;
    this.sending.add(key);
    this.save(); // not lost if Sentry stops before Telegram answers
    const delivered = await this.notifier.alert(text);
    this.sending.delete(key);

    if (!delivered) this.retryAt.set(key, nowSec() + RETRY_SEC);
    else if (!over) a.sentAt = now;
    else if (a.okSince !== null) delete this.open[key];
    else Object.assign(a, { since: nowSec(), sentAt: 0 }); // triggered again meanwhile: a new alert
    this.save();
  }

  private save(): void {
    writeJson(this.path, this.open);
  }
}

const nowSec = () => Math.floor(Date.now() / 1000);

function duration(sec: number): string {
  const min = Math.round(sec / 60);
  return min < 120 ? `${min} min` : `${Math.round(min / 60)} h`;
}

function load(path: string): Record<string, OpenAlert> {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, OpenAlert>;
  } catch {
    return {};
  }
}
