import { describe, expect, it } from "vitest";
import { fromBase64, toBase64 } from "../src/index.js";

describe("portable base64", () => {
  it("matches node's Buffer for every padding case and large inputs", () => {
    for (let n = 0; n < 70; n++) {
      const bytes = new Uint8Array(n).map((_, i) => (i * 37 + n) & 0xff);
      const expected = Buffer.from(bytes).toString("base64");
      expect(toBase64(bytes)).toBe(expected);
      expect([...fromBase64(expected)]).toEqual([...bytes]);
    }
    const big = new Uint8Array(200_003).map((_, i) => (i * 131) & 0xff);
    expect(toBase64(big)).toBe(Buffer.from(big).toString("base64"));
    expect(Buffer.from(fromBase64(Buffer.from(big).toString("base64"))).equals(Buffer.from(big))).toBe(true);
  });

  it("accepts URL-safe input and rejects garbage", () => {
    expect([...fromBase64("-_8")]).toEqual([...Buffer.from("-_8", "base64url")]);
    expect(() => fromBase64("ab$d")).toThrow(/invalid base64/);
  });
});
