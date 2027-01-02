/**
 * Telegram command `/checks` — lists what Sentry is watching right now, from the live universe and
 * settings. Read-only, and answered only in the configured group (and topic): anyone can write to a bot.
 */
import { setTimeout as sleep } from "node:timers/promises";
import type { RunMode, Settings, TelegramConfig } from "./config.js";
import { logger } from "./logger.js";
import type { Universe } from "./universe.js";

const POLL_SEC = 50; // Telegram holds the request open until a message arrives
const RETRY_SEC = 30;

export interface Watched {
  universe: Pick<Universe, "markets" | "collateral">;
  settings: Settings;
  multisigs: string[]; // labels
  mode: RunMode;
  marketName: (market: string) => string;
}

export function describeChecks({ universe, settings: s, multisigs, mode, marketName }: Watched): string {
  const list = (items: string[]) => [...new Set(items)].map((i) => `• ${i}`).join("\n");
  const tokens = [...new Set(universe.collateral.map((c) => c.symbol))].join(", ");
  const sections = [
    `🔎 What Sentry checks, about every ${s.freq.cycleSec} seconds (mode: ${mode})`,
    `MARKETS\n${list(universe.markets.map(marketName))}
– the whole market is paused
– borrowing or liquidations are paused
– a reserve is paused or obsolete
– the withdrawal cap leaves less than ${s.market.withdrawalCapResidualMult}× our position`,
    `TOKENS\n${tokens}
– frozen or locked
– supply up at least ${s.counterparty.supplyDeviationPct}% on its ${s.counterparty.supplyWindowSec / 3600}-hour average (suspected minting)`,
    `PRICE FEEDS (Kamino Scope)\n${tokens}
– Kamino's price breaker has tripped
– price at least ${s.price.rrDropPct}% below expected`,
    multisigs.length > 0 &&
      `MULTISIG PROPOSALS\n${list(multisigs)}
– a pending proposal that pauses a market or a reserve, disables borrowing, changes a reserve's status or sets a limit to 0`,
    `LIMITS\n${list([...universe.markets, ...s.loopMarkets.map((l) => l.market)].map(marketName))}
– deposits or borrowing closed (limit set to 0)`,
  ];
  return sections.filter(Boolean).join("\n\n");
}

interface Update {
  update_id: number;
  message?: { message_id: number; message_thread_id?: number | undefined; text?: string; chat: { id: number } };
}

type Call = (method: string, body: object) => Promise<unknown>;

/** Answers the commands in `updates`; returns the offset that tells Telegram they are done. */
export async function answer(updates: Update[], { chatId, topicId }: Omit<TelegramConfig, "botToken">, text: () => string, call: Call): Promise<number | undefined> {
  for (const { message: m } of updates) {
    if (!m || !/^\/checks(@\w+)?(\s|$)/.test(m.text ?? "")) continue;
    // The ids are how to find the settings of a new group or topic (see README).
    if (String(m.chat.id) !== chatId || (topicId && m.message_thread_id !== topicId))
      logger.info({ chatId: m.chat.id, topicId: m.message_thread_id }, "telegram: /checks from another chat or topic, ignored");
    else await call("sendMessage", { chat_id: chatId, message_thread_id: topicId, text: text(), reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true } });
  }
  const last = updates.at(-1);
  return last && last.update_id + 1;
}

/** Runs until `stop`. A Telegram error is logged and tried again: it never touches the checks. */
export async function serveCommands(telegram: TelegramConfig, text: () => string, stop: AbortSignal): Promise<void> {
  const { botToken, chatId } = telegram;
  const call: Call = async (method, body) => {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.any([stop, AbortSignal.timeout((POLL_SEC + 10) * 1000)]),
    });
    if (!res.ok) throw new Error(`${method}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
    return ((await res.json()) as { result: unknown }).result;
  };

  let offset: number | undefined;
  let listed = false; // in the group's "/" menu
  while (!stop.aborted) {
    try {
      if (!listed) await call("setMyCommands", { commands: [{ command: "checks", description: "What Sentry is checking" }], scope: { type: "chat", chat_id: chatId } });
      listed = true;
      const updates = (await call("getUpdates", { offset, timeout: POLL_SEC, allowed_updates: ["message"] })) as Update[];
      offset = (await answer(updates, telegram, text, call)) ?? offset;
    } catch (e) {
      if (stop.aborted) return;
      logger.warn({ err: (e as Error).message }, "telegram: commands unavailable (non-fatal)");
      await sleep(RETRY_SEC * 1000, undefined, { signal: stop }).catch(() => {});
    }
  }
}
