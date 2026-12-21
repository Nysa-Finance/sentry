import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { StatusFile, worst } from "../src/status.js";
import { classifyKlendInstruction } from "../src/squads.js";
import { UpdateReserveEmergencyMode } from "@kamino-finance/klend-sdk/dist/@codegen/klend/types/UpdateConfigMode.js";
import { layout as reserveArgs, DISCRIMINATOR as RESERVE_DISC } from "@kamino-finance/klend-sdk/dist/@codegen/klend/instructions/updateReserveConfig.js";
import { DISCRIMINATOR as MARKET_DISC } from "@kamino-finance/klend-sdk/dist/@codegen/klend/instructions/updateLendingMarket.js";

describe("status file", () => {
  it("replaces one section per loop and stamps when it was read", () => {
    const dir = mkdtempSync(join(tmpdir(), "sentry-"));
    const file = new StatusFile(join(dir, "status.json"));
    file.publish("squads", { m: { pausePending: null, noMultisig: false } }, 10);
    file.publish("squads", { m: { pausePending: true, noMultisig: false } }, 14);
    file.publish("feeds", {}, 12);
    const out = JSON.parse(readFileSync(join(dir, "status.json"), "utf8"));
    expect(out).toEqual({ checkedAt: { squads: 14, price: 12 }, markets: {}, squads: { m: { pausePending: true, noMultisig: false } }, tokens: {}, feeds: {} });
    expect(readdirSync(dir)).toEqual(["status.json"]);
  });
  it("never throws when the path isn't writable", () => {
    expect(() => new StatusFile("/dev/null/status.json").publish("feeds", {}, 1)).not.toThrow();
  });
  it("an unverified reading never counts as passed", () => {
    expect([worst(false, null), worst(null, true), worst(false, false)]).toEqual([null, true, false]);
  });
});

describe("pending klend instructions (SDK encoding)", () => {
  const KLEND = "KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD";
  const classify = (disc: Buffer, args: Buffer) =>
    classifyKlendInstruction({ programId: KLEND, accounts: [], dataHex: Buffer.concat([disc, args]).toString("hex") }, KLEND);
  const market = (mode: number, on: number) => {
    const args = Buffer.alloc(80); // mode u64 + value [u8; 72]
    args[0] = mode;
    args[8] = on;
    return classify(MARKET_DISC, args);
  };
  const reserve = (on: number) => {
    const b = Buffer.alloc(100);
    const len = reserveArgs.encode({ mode: new UpdateReserveEmergencyMode().toEncodable(), value: Buffer.from([on]), skipConfigIntegrityValidation: false }, b);
    return classify(RESERVE_DISC, b.subarray(0, len));
  };

  it("flags a pause of the market or of a reserve", () => {
    expect(market(1, 1)).toMatchObject({ label: "emergency_mode", hostile: true });
    expect(reserve(1)).toMatchObject({ label: "reserve_emergency_mode", hostile: true });
  });
  it("doesn't flag the end of a pause", () => {
    expect(market(1, 0).hostile).toBe(false);
    expect(reserve(0).hostile).toBe(false);
  });
});
