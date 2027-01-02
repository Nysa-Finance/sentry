import { afterEach, describe, it, expect, vi } from "vitest";
import { loadTelegram } from "../src/config.js";
import { Notifier } from "../src/notifier.js";

/** Sends one alert; returns the topic of each attempt and whether it was delivered. */
async function alert(topic: string | undefined, ...statuses: number[]) {
  const post = vi.fn(async (_url: string, _init: { body: string }) => new Response("{}", { status: statuses.shift()! }));
  vi.stubGlobal("fetch", post);
  const delivered = await new Notifier(loadTelegram({ TELEGRAM_BOT_TOKEN: "T", TELEGRAM_CHAT_ID: "-100", TELEGRAM_TOPIC_ID: topic })).alert("test");
  return { topics: post.mock.calls.map(([, init]) => JSON.parse(init.body).message_thread_id), delivered };
}
afterEach(() => vi.unstubAllGlobals());

describe("Telegram topic", () => {
  it("is used when set, and left out when it isn't", async () => {
    expect(await alert("5", 200)).toEqual({ topics: [5], delivered: true });
    for (const none of [undefined, ""]) expect(await alert(none, 200)).toEqual({ topics: [undefined], delivered: true });
  });

  it("falls back to the group when Telegram refuses the topic", async () => {
    expect(await alert("5", 400, 200)).toEqual({ topics: [5, undefined], delivered: true });
  });

  it("isn't retried elsewhere for other errors", async () => {
    expect(await alert("5", 429)).toEqual({ topics: [5], delivered: false });
    expect(await alert(undefined, 400)).toEqual({ topics: [undefined], delivered: false });
  });
});
