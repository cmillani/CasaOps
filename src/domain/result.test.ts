import { describe, expect, it } from "vitest";
import { err, isErr, isOk, ok, type Result } from "./result";

describe("Result helpers", () => {
  it("constructs and narrows successful results", () => {
    const result: Result<number, string> = ok(42);

    expect(result).toEqual({ ok: true, value: 42 });
    expect(isOk(result)).toBe(true);
    expect(isErr(result)).toBe(false);
    if (isOk(result)) {
      expect(result.value).toBe(42);
    }
  });

  it("constructs and narrows error results", () => {
    const result: Result<number, string> = err("invalid_input");

    expect(result).toEqual({ ok: false, error: "invalid_input" });
    expect(isOk(result)).toBe(false);
    expect(isErr(result)).toBe(true);
    if (isErr(result)) {
      expect(result.error).toBe("invalid_input");
    }
  });
});
