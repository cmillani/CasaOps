import { describe, expect, it } from "vitest";
import { err, ok } from "./result";
import {
  adaptStringPayloadValidator,
  createSnapshotEnvelope,
  prefixPayloadIssues,
  SCHEMA_VERSION,
  type SnapshotValidationIssue,
  validateEntityId,
  validateSnapshotEnvelope,
  validateStructuredSnapshotEnvelope,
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

describe("snapshot envelope contract (AC-1)", () => {
  it("creates a versioned envelope using the current SCHEMA_VERSION (v3)", () => {
    const exportedAt = "2026-05-01T12:00:00.000Z";
    const envelope = createSnapshotEnvelope({ spaces: [] }, exportedAt);

    expect(SCHEMA_VERSION).toBe(3);
    expect(envelope).toEqual({
      schema_version: 3,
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

  it("supports custom maxSupportedVersion when validating newer envelopes", () => {
    const input = {
      schema_version: 4,
      exported_at: "2026-05-01T12:00:00.000Z",
      payload: { entities: [] },
    };

    const result = validateSnapshotEnvelope(input, 4);
    expect(result).toEqual({ ok: true, value: input });
  });

  it("rejects non-plain-object inputs with INVALID_ENVELOPE and issues", () => {
    for (const bad of [null, undefined, "snapshot", 123, [], new Date()]) {
      const result = validateSnapshotEnvelope(bad);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("INVALID_ENVELOPE");
        expect(result.error.issues).toEqual([
          {
            code: "INVALID_ENVELOPE",
            path: "",
            message: result.error.message,
          },
        ]);
      }
    }
  });

  it("rejects missing, non-safe-integer, or non-positive schema_version", () => {
    for (const version of [undefined, "1", 0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      const result = validateSnapshotEnvelope({
        schema_version: version,
        exported_at: "2026-05-01T12:00:00.000Z",
        payload: {},
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("INVALID_SCHEMA_VERSION");
        expect(result.error.issues).toHaveLength(1);
        expect(result.error.issues[0]?.path).toBe("schema_version");
      }
    }
  });

  it("checks schema_version > maxSupportedVersion BEFORE top-level key allowlist", () => {
    const futureEnvelopeWithExtraFields = {
      schema_version: SCHEMA_VERSION + 1,
      exported_at: "not-even-a-timestamp",
      payload: null,
      future_sync_meta: { device: "tablet" },
    };

    const result = validateSnapshotEnvelope(futureEnvelopeWithExtraFields);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("UNSUPPORTED_SCHEMA_VERSION");
      expect(result.error.found_version).toBe(SCHEMA_VERSION + 1);
      expect(result.error.supported_version).toBe(SCHEMA_VERSION);
      expect(result.error.issues).toEqual([
        {
          code: "UNSUPPORTED_SCHEMA_VERSION",
          path: "schema_version",
          message: result.error.message,
        },
      ]);
    }
  });

  it("rejects unexpected top-level keys on supported envelopes with UNKNOWN_ENVELOPE_FIELD and allowed_fields", () => {
    const result = validateSnapshotEnvelope({
      schema_version: SCHEMA_VERSION,
      exported_at: "2026-05-01T12:00:00.000Z",
      payload: {},
      version: 1,
      meta: { revision: 3 },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INVALID_ENVELOPE");
      expect(result.error.issues).toHaveLength(2);
      expect(result.error.issues[0]).toMatchObject({
        code: "UNKNOWN_ENVELOPE_FIELD",
        path: "version",
        allowed_fields: ["schema_version", "exported_at", "payload", "media"],
      });
      expect(result.error.issues[1]).toMatchObject({
        code: "UNKNOWN_ENVELOPE_FIELD",
        path: "meta",
        allowed_fields: ["schema_version", "exported_at", "payload", "media"],
      });
    }
  });

  it("AC-14: rejects media on schema_version 1 with UNKNOWN_ENVELOPE_FIELD", () => {
    const result = validateSnapshotEnvelope({
      schema_version: 1,
      exported_at: "2026-05-01T12:00:00.000Z",
      payload: {},
      media: {
        m1: {
          mime: "image/png",
          sha256: "a".repeat(64),
          data_base64: "iVBORw0KGgo=",
        },
      },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INVALID_ENVELOPE");
      expect(result.error.issues).toEqual([
        expect.objectContaining({
          code: "UNKNOWN_ENVELOPE_FIELD",
          path: "media",
          allowed_fields: ["schema_version", "exported_at", "payload"],
        }),
      ]);
    }
  });

  it("AC-14: accepts and preserves valid optional media on schema_version >= 2 across envelope validators", () => {
    const media = {
      "media-floor-1": {
        mime: "image/png" as const,
        sha256: "0123456789abcdef".repeat(4),
        data_base64: "iVBORw0KGgoAAAANSUhEUg==",
      },
      "media-floor-2": {
        mime: "image/jpeg" as const,
        sha256: "fedcba9876543210".repeat(4),
        data_base64: "/9j/4AAQSkZJRg==",
      },
      "media-floor-3": {
        mime: "image/webp" as const,
        sha256: "a".repeat(64),
        data_base64: "UklGRh4AAABXRUJQ",
      },
    };
    const envelope = createSnapshotEnvelope({ ok: true }, "2026-05-01T12:00:00.000Z", media);
    expect(envelope.schema_version).toBe(SCHEMA_VERSION);
    expect(envelope.media).toEqual(media);

    const rawValidated = validateSnapshotEnvelope(envelope);
    expect(rawValidated).toEqual({ ok: true, value: envelope });

    const structured = validateStructuredSnapshotEnvelope(envelope, () => ok({ ok: true }));
    expect(structured).toEqual({ ok: true, value: envelope });
  });

  it("AC-14: strictly rejects malformed media containers, bad media keys, unknown entry fields, invalid mime/sha256/data_base64", () => {
    for (const badMedia of [null, [], "base64", 123]) {
      const res = validateSnapshotEnvelope({
        schema_version: 2,
        exported_at: "2026-05-01T12:00:00.000Z",
        payload: {},
        media: badMedia,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("INVALID_ENVELOPE");
        expect(res.error.issues[0]?.path).toBe("media");
      }
    }

    const detailed = validateSnapshotEnvelope({
      schema_version: 2,
      exported_at: "2026-05-01T12:00:00.000Z",
      payload: {},
      media: {
        " bad-id ": {
          mime: "image/png",
          sha256: "a".repeat(64),
          data_base64: "abc",
        },
        "m-non-obj": "not-an-object",
        "m-bad-fields": {
          mime: "image/gif",
          sha256: "A".repeat(64),
          data_base64: "   ",
          extra_key: true,
        },
      },
    });
    expect(detailed.ok).toBe(false);
    if (!detailed.ok) {
      expect(detailed.error.code).toBe("INVALID_ENVELOPE");
      const byPath = new Map(detailed.error.issues.map((issue) => [issue.path, issue]));
      expect(byPath.get("media. bad-id ")?.code).toBe("INVALID_ENVELOPE");
      expect(byPath.get("media.m-non-obj")?.code).toBe("INVALID_ENVELOPE");
      expect(byPath.get("media.m-bad-fields.extra_key")).toMatchObject({
        code: "UNKNOWN_ENVELOPE_FIELD",
        allowed_fields: ["data_base64", "mime", "sha256"],
      });
      expect(byPath.get("media.m-bad-fields.mime")?.code).toBe("INVALID_ENVELOPE");
      expect(byPath.get("media.m-bad-fields.sha256")?.code).toBe("INVALID_ENVELOPE");
      expect(byPath.get("media.m-bad-fields.data_base64")?.code).toBe("INVALID_ENVELOPE");
    }
  });

  it("rejects missing, malformed, or invalid Gregorian exported_at timestamps", () => {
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
      "2026-02-29T12:00:00Z",
      "2026-04-31T12:00:00Z",
    ]) {
      const result = validateSnapshotEnvelope({
        schema_version: SCHEMA_VERSION,
        exported_at: timestamp,
        payload: {},
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("INVALID_TIMESTAMP");
        expect(result.error.issues).toHaveLength(1);
        expect(result.error.issues[0]?.code).toBe("INVALID_TIMESTAMP");
        expect(result.error.issues[0]?.path).toBe("exported_at");
      }
    }
  });

  it("accepts valid leap-day exported_at timestamps", () => {
    const result = validateSnapshotEnvelope({
      schema_version: SCHEMA_VERSION,
      exported_at: "2028-02-29T12:00:00Z",
      payload: {},
    });
    expect(result.ok).toBe(true);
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
        expect(result.error.issues).toEqual([
          {
            code: "MISSING_PAYLOAD",
            path: "payload",
            message: result.error.message,
          },
        ]);
      }
    }
  });
});

describe("payload issue prefixing and structured/typed envelope validators", () => {
  it("prefixes payload-relative issue paths consistently while preserving metadata", () => {
    const rawIssues: readonly SnapshotValidationIssue[] = [
      { code: "INVALID_PAYLOAD", path: "", message: "Payload must be an object." },
      {
        code: "UNKNOWN_FIELD",
        path: "tasks.t1.due_date",
        message: "Unknown field due_date.",
        allowed_fields: ["follow_up_date"],
      },
      {
        code: "G_PREC_CYCLE",
        path: "g_prec",
        message: "Cycle detected.",
        cycle: { steps: [], hint_code: "existing_precedence_conflict", message: "Cycle" },
        cycle_node_ids: ["t1", "t2"],
      },
      {
        code: "INVALID_ITEM",
        path: "[0].title",
        message: "Invalid title.",
      },
    ];

    expect(prefixPayloadIssues(rawIssues)).toEqual([
      { code: "INVALID_PAYLOAD", path: "payload", message: "Payload must be an object." },
      {
        code: "UNKNOWN_FIELD",
        path: "payload.tasks.t1.due_date",
        message: "Unknown field due_date.",
        allowed_fields: ["follow_up_date"],
      },
      {
        code: "G_PREC_CYCLE",
        path: "payload.g_prec",
        message: "Cycle detected.",
        cycle: { steps: [], hint_code: "existing_precedence_conflict", message: "Cycle" },
        cycle_node_ids: ["t1", "t2"],
      },
      {
        code: "INVALID_ITEM",
        path: "payload[0].title",
        message: "Invalid title.",
      },
    ]);
  });

  it("adapts legacy string payload validators into structured validators at root payload path", () => {
    const adapted = adaptStringPayloadValidator((payload) =>
      typeof payload === "string" ? ok(payload) : err("Expected string payload."),
    );

    expect(adapted("ok-value")).toEqual({ ok: true, value: "ok-value" });
    expect(adapted(42)).toEqual({
      ok: false,
      error: [
        {
          code: "INVALID_PAYLOAD",
          path: "",
          message: "Expected string payload.",
        },
      ],
    });
  });

  it("validates structured payloads and prefixes all returned payload issues", () => {
    const result = validateStructuredSnapshotEnvelope(
      {
        schema_version: SCHEMA_VERSION,
        exported_at: "2026-05-01T12:00:00.000Z",
        payload: { bad: true },
      },
      () =>
        err([
          {
            code: "UNKNOWN_FIELD",
            path: "tasks.t1.due_date",
            message: "Unknown field due_date.",
            allowed_fields: ["follow_up_date"],
          },
          {
            code: "MISSING_FIELD",
            path: "deliverables.d1.priority",
            message: "Priority is required.",
          },
        ]),
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INVALID_PAYLOAD");
      expect(result.error.issues).toEqual([
        {
          code: "UNKNOWN_FIELD",
          path: "payload.tasks.t1.due_date",
          message: "Unknown field due_date.",
          allowed_fields: ["follow_up_date"],
        },
        {
          code: "MISSING_FIELD",
          path: "payload.deliverables.d1.priority",
          message: "Priority is required.",
        },
      ]);
    }

    const emptyIssueResult = validateStructuredSnapshotEnvelope(
      {
        schema_version: SCHEMA_VERSION,
        exported_at: "2026-05-01T12:00:00.000Z",
        payload: {},
      },
      () => err([]),
    );
    expect(emptyIssueResult).toEqual({
      ok: false,
      error: {
        code: "INVALID_PAYLOAD",
        message: "Snapshot payload failed validation.",
        issues: [],
      },
    });

    const nullProtoEnvelope = Object.assign(Object.create(null) as Record<string, unknown>, {
      schema_version: SCHEMA_VERSION,
      exported_at: "2026-05-01T12:00:00.000Z",
      payload: { ready: true },
    });
    const okStructured = validateStructuredSnapshotEnvelope(nullProtoEnvelope, () =>
      ok({ ready: true }),
    );
    expect(okStructured.ok).toBe(true);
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
        issues: [
          {
            code: "INVALID_PAYLOAD",
            path: "payload",
            message: "Payload must contain a string array under spaces.",
          },
        ],
      },
    });
  });
});
