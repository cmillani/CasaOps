import { describe, expect, it } from "vitest";
import { createSnapshotEnvelope, SCHEMA_VERSION } from "../domain";
import { InMemoryStorageAdapter } from "./memoryStorageAdapter";

interface DemoPayload {
  spaces: string[];
}

describe("InMemoryStorageAdapter", () => {
  it("returns null before any snapshot has been saved", async () => {
    const adapter = new InMemoryStorageAdapter<DemoPayload>();

    const loaded = await adapter.load();
    expect(loaded).toEqual({ ok: true, value: null });
  });

  it("persists, clones, and clears snapshots without leaking mutable references", async () => {
    const adapter = new InMemoryStorageAdapter<DemoPayload>();
    const snapshot = createSnapshotEnvelope({ spaces: ["Kitchen"] }, "2026-05-01T10:00:00.000Z");

    const saved = await adapter.save(snapshot);
    expect(saved).toEqual({ ok: true, value: undefined });

    snapshot.payload.spaces.push("Mutated");
    const loaded = await adapter.load();
    expect(loaded).toEqual({
      ok: true,
      value: {
        schema_version: SCHEMA_VERSION,
        exported_at: "2026-05-01T10:00:00.000Z",
        payload: { spaces: ["Kitchen"] },
      },
    });

    const cleared = await adapter.clear();
    expect(cleared).toEqual({ ok: true, value: undefined });
    expect(await adapter.load()).toEqual({ ok: true, value: null });
  });

  it("exports and re-imports valid versioned JSON snapshots", async () => {
    const adapter = new InMemoryStorageAdapter<DemoPayload>();
    const snapshot = createSnapshotEnvelope({ spaces: ["Garage"] }, "2026-05-01T11:00:00.000Z");
    await adapter.save(snapshot);

    const exported = await adapter.exportJson();
    expect(exported.ok).toBe(true);
    if (!exported.ok) {
      return;
    }

    const target = new InMemoryStorageAdapter<DemoPayload>();
    const imported = await target.importJson(exported.value);
    expect(imported).toEqual({ ok: true, value: snapshot });
    expect(await target.load()).toEqual({ ok: true, value: snapshot });
  });

  it("returns NOT_FOUND when exporting from an empty store", async () => {
    const adapter = new InMemoryStorageAdapter<DemoPayload>();

    const exported = await adapter.exportJson();
    expect(exported.ok).toBe(false);
    if (!exported.ok) {
      expect(exported.error.code).toBe("NOT_FOUND");
    }
  });

  it("rejects malformed JSON and invalid snapshot envelopes on import", async () => {
    const adapter = new InMemoryStorageAdapter<DemoPayload>();

    const syntaxError = await adapter.importJson("{not valid json");
    expect(syntaxError.ok).toBe(false);
    if (!syntaxError.ok) {
      expect(syntaxError.error.code).toBe("INVALID_JSON");
    }

    const schemaError = await adapter.importJson(
      JSON.stringify({ schema_version: 999, exported_at: "2026-05-01T00:00:00.000Z", payload: {} }),
    );
    expect(schemaError.ok).toBe(false);
    if (!schemaError.ok) {
      expect(schemaError.error.code).toBe("INVALID_SNAPSHOT");
    }
  });
});
