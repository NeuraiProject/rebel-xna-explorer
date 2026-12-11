import { describe, expect, it } from "vitest";
import { createCache, ownString } from "./cache.js";

describe("createCache: current", () => {
  it("reuses a value for the same tag and loads it again for another, in its place", async () => {
    const cache = createCache({ max: 2 });
    let loads = 0;
    const load = () => ++loads;
    expect(await cache.current("tAddress", "tip1", load)).toBe(1);
    expect(await cache.current("tAddress", "tip1", load)).toBe(1);
    expect(await cache.current("tAddress", "tip2", load)).toBe(2);
    //Still one entry: another key fits next to it
    expect(await cache.current("tOther", "tip2", load)).toBe(3);
    expect(await cache.current("tAddress", "tip2", load)).toBe(2);
  });

  it("a plain get never matches a tagged entry", async () => {
    const cache = createCache();
    expect(await cache.current("key", "tip1", () => "tagged")).toBe("tagged");
    expect(await cache.get("key", () => "plain")).toBe("plain");
  });
});

describe("ownString", () => {
  it("copies the text", () => {
    expect(ownString("00ff")).toBe("00ff");
    expect(ownString(12)).toBe("12");
  });
});
