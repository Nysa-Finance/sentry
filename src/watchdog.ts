/**
 * Watchdog — a second, tiny process that tells the team when Sentry itself stops: crashed, stuck, or
 * unable to read the chain. It only reads the status file, whose `checkedAt` ages when a check stops.
 * It can't tell when the whole server is down: it is down too.
 */
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Alerts } from "./alerts.js";
import { loadSquadsConfig } from "./config.js";
import { logger } from "./logger.js";
import { Notifier } from "./notifier.js";
import { STATUS_LOOPS } from "./status.js";

const CHECK_EVERY_SEC = 60; // also the wait before the first check: Sentry starts together with this
const MAX_AGE_SEC = 300;

/** The checks that haven't completed a cycle for too long. An unreadable file means all of them. */
export function stoppedChecks(path: string, expected: readonly string[], nowSec: number): string[] {
  let checkedAt: Record<string, number> = {};
  try {
    checkedAt = JSON.parse(readFileSync(path, "utf8")).checkedAt ?? {};
  } catch {
    /* missing or damaged: nothing is known to be running */
  }
  return expected.filter((check) => !(nowSec - (checkedAt[check] ?? 0) <= MAX_AGE_SEC));
}

async function main(): Promise<void> {
  const { TELEGRAM_BOT_TOKEN: botToken, TELEGRAM_CHAT_ID: chatId, SENTRY_STATUS_FILE: path = "./data/status.json" } = process.env;
  if (!botToken || !chatId) logger.warn("watchdog: Telegram isn't configured, a stop is only logged");
  const alerts = new Alerts(new Notifier(botToken && chatId ? { botToken, chatId } : null), "/tmp/watchdog-alerts.json");
  const expected = STATUS_LOOPS.filter((check) => check !== "squads" || loadSquadsConfig().watch.length > 0);
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(0));

  for (;;) {
    await sleep(CHECK_EVERY_SEC * 1000);
    const stopped = stoppedChecks(path, expected, Math.floor(Date.now() / 1000));
    if (stopped.length > 0) logger.error({ stopped }, "watchdog: Sentry isn't checking");
    alerts.report("sentry_stopped", stopped.length > 0, "Sentry has STOPPED checking, no alert can arrive until it's back", stopped.join(", "));
  }
}

if (import.meta.main) await main();
