import { describe, it, expect } from "vitest";
import { loadConfig } from "../src/config.js";

describe("RPC URLs", () => {
  const good = "https://rpc.example/v2/KEY";
  const load = (primary: string, second?: string) => () => loadConfig({ SENTRY_VAULT: "v", ALCHEMY_RPC_URL: primary, ...(second !== undefined && { SENTRY_RPC_URL_2: second }) });
  it("refuses a malformed one without quoting the key", () => {
    for (const bad of ["rpc.example/v2/KEY", "https://rpc exa/v2/KEY", "ftp://rpc.example/v2/KEY"]) {
      for (const run of [load(bad), load(good, bad)]) {
        expect(run).toThrow("not a valid http(s) URL");
        expect(run).not.toThrow("KEY");
      }
    }
  });
  it("accepts valid ones, the second being optional", () => {
    expect(load(good)().rpcUrl).toBe(good);
    expect(load(good, "")).not.toThrow();
    expect(load(good, good)().confirmRpcUrl).toBe(good);
  });
});
