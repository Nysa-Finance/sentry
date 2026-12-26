import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { stoppedChecks } from "../src/watchdog.js";

describe("watchdog", () => {
  const path = join(mkdtempSync(join(tmpdir(), "sentry-")), "status.json");
  const stopped = (content: string) => {
    writeFileSync(path, content);
    return stoppedChecks(path, ["market", "price"], 1000);
  };
  it("finds the checks that stopped, or never started", () => {
    expect(stopped('{"checkedAt":{"market":995,"price":990}}')).toEqual([]);
    expect(stopped('{"checkedAt":{"market":995,"price":600}}')).toEqual(["price"]);
    expect(stopped('{"checkedAt":{"market":995}}')).toEqual(["price"]);
  });
  it("counts an unreadable file as stopped", () => {
    expect(stopped("{")).toEqual(["market", "price"]);
    expect(stoppedChecks("/nowhere/status.json", ["market"], 1000)).toEqual(["market"]);
  });
});
