import { describe, it, expect, vi } from "vitest";
import { answer, describeChecks } from "../src/commands.js";
import { loadSettings, loadSquadsConfig } from "../src/config.js";

const GROUP = "-100123";
const message = (text: string, chat = Number(GROUP), update_id = 7) => ({ update_id, message: { message_id: 1, text, chat: { id: chat } } });

async function sent(...updates: Parameters<typeof answer>[0]) {
  const call = vi.fn(async () => ({}));
  const offset = await answer(updates, GROUP, () => "the list", call);
  return { calls: call.mock.calls as unknown as [string, { chat_id: string; text: string }][], offset };
}

describe("/checks", () => {
  it("answers in the configured group, with or without the bot's name", async () => {
    for (const text of ["/checks", "/checks@nysa_bot", "/checks now"]) {
      const { calls } = await sent(message(text));
      expect(calls).toEqual([["sendMessage", expect.objectContaining({ chat_id: GROUP, text: "the list" })]]);
    }
  });

  it("ignores other chats, other commands and plain messages, but marks them as read", async () => {
    const { calls, offset } = await sent(message("/checks", 42), message("/checksum"), message("run /checks"), { update_id: 9 });
    expect(calls).toEqual([]);
    expect(offset).toBe(10);
  });

  it("keeps the offset when nothing arrived", async () => {
    expect((await sent()).offset).toBeUndefined();
  });

  it("lists markets, tokens, multisigs and thresholds, within Telegram's 4096 characters", () => {
    const text = describeChecks({
      universe: { markets: ["A", "B"], collateral: [{ symbol: "USDY" }, { symbol: "nOPAL" }, { symbol: "USDY" }] as never },
      settings: loadSettings(),
      multisigs: loadSquadsConfig().watch.map((w) => w.label),
      mode: "observe",
      marketName: (m) => `Market ${m}`,
    });
    for (const part of ["mode: observe", "• Market A\n• Market B", "USDY, nOPAL\n", "at least 20%", "6-hour average", "3% below", "1.5×", "Maple Market"]) expect(text).toContain(part);
    expect(text.length).toBeLessThan(4096);
  });
});
