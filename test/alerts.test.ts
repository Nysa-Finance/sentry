import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { Alerts } from "../src/alerts.js";
import type { Notifier } from "../src/notifier.js";
import type { Check } from "../src/status.js";

describe("Telegram alerts", () => {
  beforeEach(() => void vi.useFakeTimers({ now: 1_800_000_000_000 }));
  afterEach(() => void vi.useRealTimers());

  const setup = () => {
    const path = join(mkdtempSync(join(tmpdir(), "sentry-")), "alerts.json");
    const texts: string[] = [];
    let up = true;
    const notifier = { alert: async (t: string) => (up && texts.push(t), up) } as unknown as Notifier;
    let alerts = new Alerts(notifier, path);
    return {
      texts,
      telegram: (on: boolean) => (up = on),
      restart: () => (alerts = new Alerts(notifier, path)),
      /** Reports the same state every minute. */
      run: async (state: Check | ((minute: number) => Check), minutes: number) => {
        for (let i = 0; i < minutes; i++) {
          alerts.report("k", typeof state === "function" ? state(i) : state, "Plume: PAUSED", "detail");
          await vi.advanceTimersByTimeAsync(60_000);
        }
      },
    };
  };

  it("sends start, a reminder every 6 hours, and the end — nothing else", async () => {
    const t = setup();
    await t.run(false, 5);
    await t.run(true, 13 * 60);
    await t.run(false, 60);
    expect(t.texts).toEqual([
      "🔴 Plume: PAUSED (detail)",
      "🔴 Still active after 6 h: Plume: PAUSED (detail)",
      "🔴 Still active after 12 h: Plume: PAUSED (detail)",
      "✅ Alert over after 13 h: Plume: PAUSED",
    ]);
  });
  it("sends no reminder when asked not to", async () => {
    const texts: string[] = [];
    const alerts = new Alerts({ alert: async (t: string) => (texts.push(t), true) } as unknown as Notifier, join(mkdtempSync(join(tmpdir(), "sentry-")), "alerts.json"));
    for (let h = 0; h < 48; h++) {
      alerts.report("k", true, "closed", "", { remind: false });
      await vi.advanceTimersByTimeAsync(3_600_000);
    }
    expect(texts).toEqual(["🔴 closed"]);
  });
  it("stays one alert while the value hovers at its threshold", async () => {
    const t = setup();
    await t.run((i) => i % 5 === 0, 120);
    expect(t.texts).toHaveLength(1);
  });
  it("isn't ended by readings that couldn't be verified", async () => {
    const t = setup();
    await t.run(true, 1);
    await t.run(null, 120);
    expect(t.texts).toHaveLength(1);
  });
  it("neither repeats nor forgets an alert after a restart", async () => {
    const t = setup();
    await t.run(true, 5);
    t.restart();
    await t.run(true, 5);
    expect(t.texts).toHaveLength(1);
    await t.run(false, 15);
    expect(t.texts.at(-1)).toContain("✅ Alert over after 10 min");
  });
  it("retries until Telegram takes the message", async () => {
    const t = setup();
    t.telegram(false);
    await t.run(true, 5);
    expect(t.texts).toEqual([]);
    t.telegram(true);
    await t.run(true, 5);
    expect(t.texts).toEqual(["🔴 Plume: PAUSED (detail)"]);
  });
});
