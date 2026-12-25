import { describe, expect, it } from "vitest";
import { err, ok } from "./result";
import {
  createSnapshotEnvelope,
  SCHEMA_VERSION,
  validateEntityId,
  validateSnapshotEnvelope,
  validateTypedSnapshotEnvelope,
} from "./snapshot";

describe("validateEntityId", () => {
  it("accepts non-empty trimmed identifiers", () => {
    const result = validateEntityId("space_kitchen_01");
    expect(result).toEqual({ ok: true, value: "space_kitchen_01" });
  });

  it("trims surrounding whitespace on valid identifiers", () => {
    const result = validateEntityId("  task-123  ");
    expect(result).toEqual({ ok: true, value: "task-123" });
  });

  it("rejects empty or whitespace-only identifiers", () => {
    expect(validateEntityId("")).toEqual({
      ok: false,
      error: { code: "EMPTY_ID", message: "Entity identifier must not be empty." },
    });
    expect(validateEntityId("   \t\n ")).toEqual({
      ok: false,
      error: { code: "EMPTY_ID", message: "Entity identifier must not be empty." },
    });
  });

  it("rejects identifiers containing control characters", () => {
    expect(validateEntityId("task\u0000bad")).toEqual({
      ok: false,
      error: {
        code: "INVALID_CHARACTERS",
        message: "Entity identifier must not contain control characters.",
      },
    });
  });
});

describe("snapshot envelope contract", () => {
  it("creates a versioned envelope using the current SCHEMA_VERSION", () => {
    const exportedAt = "2026-05-01T12:00:00.000Z";
    const envelope = createSnapshotEnvelope({ spaces: [] }, exportedAt);

    expect(envelope).toEqual({
      schema_version: SCHEMA_VERSION,
      exported_at: exportedAt,
      payload: { spaces: [] },
    });
  });

  it("validates well-formed snapshot envelopes with UTC or offset ISO-8601 timestamps", () => {
    for (const exportedAt of ["2026-05-01T12:00:00.000Z", "2026-05-01T09:00:00-03:00"]) {
      const input = {
        schema_version: SCHEMA_VERSION,
        exported_at: exportedAt,
        payload: { entities: [] },
      };

      const result = validateSnapshotEnvelope(input);
      expect(result).toEqual({ ok: true, value: input });
    }
  });

  it("rejects non-object inputs", () => {
    for (const bad of [null, undefined, "snapshot", 123, []]) {
      const result = validateSnapshotEnvelope(bad);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("INVALID_ENVELOPE");
      }
    }
  });

  it("rejects missing, non-integer, or non-positive schema_version", () => {
    for (const version of [undefined, "1", 0, -1, 1.5, Number.NaN]) {
      const result = validateSnapshotEnvelope({
        schema_version: version,
        exported_at: "2026-05-01T12:00:00.000Z",
        payload: {},
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("INVALID_SCHEMA_VERSION");
      }
    }
  });

  it("rejects unsupported future schema versions", () => {
    const result = validateSnapshotEnvelope({
      schema_version: SCHEMA_VERSION + 1,
      exported_at: "2026-05-01T12:00:00.000Z",
      payload: {},
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("UNSUPPORTED_SCHEMA_VERSION");
    }
  });

  it("rejects missing, malformed, or non-ISO-8601 exported_at timestamps", () => {
    for (const timestamp of [
      undefined,
      12345,
      "",
      "not-a-date",
      "1",
      "2026",
      "May 1, 2026",
      "2026-05-01",
      "2026-13-40T99:00:00Z",
    ]) {
      const result = validateSnapshotEnvelope({
        schema_version: SCHEMA_VERSION,
        exported_at: timestamp,
        payload: {},
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("INVALID_TIMESTAMP");
      }
    }
  });

  it("rejects envelopes whose payload is null or undefined", () => {
    for (const payload of [undefined, null]) {
      const result = validateSnapshotEnvelope({
        schema_version: SCHEMA_VERSION,
        exported_at: "2026-05-01T12:00:00.000Z",
        payload,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("MISSING_PAYLOAD");
      }
    }
  });

  it("validates typed payloads via validateTypedSnapshotEnvelope without unsafe casts", () => {
    const validateDemoPayload = (value: unknown) => {
      if (
        typeof value === "object" &&
        value !== null &&
        "spaces" in value &&
        Array.isArray(value.spaces) &&
        value.spaces.every((item) => typeof item === "string")
      ) {
        return ok({ spaces: value.spaces });
      }
      return err("Payload must contain a string array under spaces.");
    };

    const valid = validateTypedSnapshotEnvelope(
      {
        schema_version: SCHEMA_VERSION,
        exported_at: "2026-05-01T12:00:00.000Z",
        payload: { spaces: ["Kitchen"] },
      },
      validateDemoPayload,
    );
    expect(valid).toEqual({
      ok: true,
      value: {
        schema_version: SCHEMA_VERSION,
        exported_at: "2026-05-01T12:00:00.000Z",
        payload: { spaces: ["Kitchen"] },
      },
    });

    const invalidEnvelope = validateTypedSnapshotEnvelope(null, validateDemoPayload);
    expect(invalidEnvelope.ok).toBe(false);
    if (!invalidEnvelope.ok) {
      expect(invalidEnvelope.error.code).toBe("INVALID_ENVELOPE");
    }

    const invalidPayload = validateTypedSnapshotEnvelope(
      {
        schema_version: SCHEMA_VERSION,
        exported_at: "2026-05-01T12:00:00.000Z",
        payload: { spaces: [123] },
      },
      validateDemoPayload,
    );
    expect(invalidPayload).toEqual({
      ok: false,
      error: {
        code: "INVALID_PAYLOAD",
        message: "Payload must contain a string array under spaces.",
      },
    });
  });
});
