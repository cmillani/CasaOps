import { describe, expect, it } from "vitest";
import { createEmptyGraph } from "../graph";
import { createFixture, createSpace } from "../mutations";
import type { CasaOpsGraph, MediaRef, NormalizedPoint } from "../types";
import { validateGraph } from "../validate";
import {
  type BlueprintImportDocument,
  COMPONENT_CONFIRM_THRESHOLD,
  commitBlueprintImport,
  planBlueprintImport,
  ROOM_CONFIRM_THRESHOLD,
  validateBlueprintImport,
} from "./import";

const NOW = "2026-06-01T10:00:00Z";

function makeCtx() {
  let seq = 1;
  return {
    now: NOW,
    nextId: () => `gen-${seq++}`,
  };
}

function hexSha(seed: string): string {
  let hex = "";
  for (let i = 0; i < seed.length; i += 1) {
    hex += seed.charCodeAt(i).toString(16).padStart(2, "0");
  }
  return hex.padEnd(64, "0").slice(0, 64);
}

function makeMedia(id: string): MediaRef {
  return {
    id,
    sha256: hexSha(id),
    mime: "image/png",
    width: 2550,
    height: 1650,
    byte_size: 45000,
  };
}

function rect(x1: number, y1: number, x2: number, y2: number): readonly NormalizedPoint[] {
  return [
    [x1, y1],
    [x2, y1],
    [x2, y2],
    [x1, y2],
  ];
}

function unwrap<T>(
  res: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown },
): T {
  if (!res.ok) {
    throw new Error(`Expected ok, got err: ${JSON.stringify(res.error)}`);
  }
  return res.value;
}

const VALID_SAMPLE_DOC: BlueprintImportDocument = {
  format: "casaops.blueprint_import",
  version: 1,
  floors: [
    {
      key: "ground",
      label: "Ground floor",
      image: { sha256: "abc123", width: 2550, height: 1650 },
      rooms: [
        { key: "r-kitchen", label: "Kitchen", polygon: rect(0.1, 0.1, 0.4, 0.4), confidence: 0.93 },
        { key: "r-bath", label: "Bath", polygon: rect(0.5, 0.1, 0.8, 0.4), confidence: 0.72 },
      ],
      components: [
        {
          key: "c-fridge",
          label: "Fridge",
          kind: "appliance",
          polygon: rect(0.12, 0.12, 0.18, 0.18),
          confidence: 0.8,
        },
        {
          key: "c-sink",
          label: "Sink",
          kind: "plumbing_fixture",
          polygon: rect(0.2, 0.12, 0.26, 0.18),
          confidence: 0.65,
        },
      ],
    },
  ],
};

describe("validateBlueprintImport (AC-3)", () => {
  it("accepts the valid synthetic document and normalizes unknown fixture kinds with a warning", () => {
    const res = validateBlueprintImport(VALID_SAMPLE_DOC, {
      expectedImageSha256ByFloorKey: { ground: "abc123" },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.warnings).toEqual([]);
    expect(res.value.document.floors[0]?.rooms).toHaveLength(2);

    // Unknown fixture kind -> "other" + warning (not error)
    const withUnknownKind = {
      ...VALID_SAMPLE_DOC,
      floors: [
        {
          ...VALID_SAMPLE_DOC.floors[0],
          components: [
            {
              key: "c-weird",
              label: "Mystery Box",
              kind: "teleport_pad",
              polygon: rect(0.12, 0.12, 0.18, 0.18),
              confidence: 0.9,
            },
          ],
        },
      ],
    };
    const warnRes = validateBlueprintImport(withUnknownKind);
    expect(warnRes.ok).toBe(true);
    if (!warnRes.ok) return;
    expect(warnRes.value.document.floors[0]?.components[0]?.kind).toBe("other");
    expect(warnRes.value.warnings).toEqual([
      expect.objectContaining({
        code: "UNKNOWN_FIXTURE_KIND",
        severity: "warning",
        path: "$.floors[0].components[0].kind",
      }),
    ]);
  });

  it("reports all validation errors at once for bad format, version, keys, polygons, and hash mismatch", () => {
    const bad = {
      format: "wrong.format",
      version: 2,
      extra_top: true,
      floors: [
        {
          key: "ground",
          label: "Ground",
          image: { sha256: "wrong-hash", width: -10, height: 100 },
          rooms: [
            {
              key: "dup",
              label: "Room A",
              polygon: [
                [0.1, 0.1],
                [1.5, 0.2],
                [0.2, 0.3],
              ],
              confidence: 1.5,
            },
            {
              key: "dup",
              label: "Room B",
              polygon: [
                [0.1, 0.1],
                [0.2, 0.2],
              ],
            },
          ],
          components: [
            {
              key: "c-self",
              label: "Bowtie",
              kind: "appliance",
              polygon: [
                [0.1, 0.1],
                [0.4, 0.4],
                [0.4, 0.1],
                [0.1, 0.4],
              ],
            },
          ],
        },
        {
          key: "ground",
          label: "",
          rooms: [],
          components: [],
        },
      ],
    };

    const res = validateBlueprintImport(bad, {
      expectedImageSha256ByFloorKey: { ground: "expected-hash" },
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    const codes = new Set(res.error.map((d) => d.code));
    expect(codes.has("INVALID_BLUEPRINT_IMPORT")).toBe(true);
    expect(codes.has("UNSUPPORTED_BLUEPRINT_VERSION")).toBe(true);
    expect(codes.has("IMAGE_HASH_MISMATCH")).toBe(true);
    expect(codes.has("INVALID_POLYGON")).toBe(true);
    expect(codes.has("INVALID_FIELD")).toBe(true);
  });

  it("supports explicit image hash mismatch override as a warning", () => {
    const res = validateBlueprintImport(VALID_SAMPLE_DOC, {
      expectedImageSha256ByFloorKey: { ground: "different-sha" },
      allowHashMismatchOverride: true,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.warnings).toEqual([
      expect.objectContaining({
        code: "IMAGE_HASH_MISMATCH",
        severity: "warning",
      }),
    ]);
  });
});

describe("planBlueprintImport & commitBlueprintImport (AC-4)", () => {
  it("applies thresholds, exact normalizeLabel scoping under umbrella Space, and downgrades needs_space components", () => {
    expect(ROOM_CONFIRM_THRESHOLD).toBe(0.85);
    expect(COMPONENT_CONFIRM_THRESHOLD).toBe(0.75);

    const ctx = makeCtx();
    let g = createEmptyGraph();
    g = unwrap(createSpace(g, { id: "s-ground", title: "Ground Floor" }, ctx)).graph;
    g = unwrap(createSpace(g, { id: "s-upper", title: "Upper Floor" }, ctx)).graph;
    // Normalized diacritic & whitespace match under Ground Floor
    g = unwrap(
      createSpace(g, { id: "s-kitchen-g", title: "  Kïtchen  ", parent_id: "s-ground" }, ctx),
    ).graph;
    // Same name under Upper Floor — must NOT cause ambiguity when Ground Floor is umbrella!
    g = unwrap(
      createSpace(g, { id: "s-kitchen-u", title: "Kitchen", parent_id: "s-upper" }, ctx),
    ).graph;
    // Prefix mismatch: "Bath 1" must NEVER match "Bath"
    g = unwrap(
      createSpace(g, { id: "s-bath-1", title: "Bath 1", parent_id: "s-ground" }, ctx),
    ).graph;

    const doc: BlueprintImportDocument = {
      format: "casaops.blueprint_import",
      version: 1,
      floors: [
        {
          key: "ground",
          label: "Ground floor",
          rooms: [
            {
              key: "r-kitchen",
              label: "Kitchen",
              polygon: rect(0.1, 0.1, 0.4, 0.4),
              confidence: 0.85,
            },
            { key: "r-bath", label: "Bath", polygon: rect(0.5, 0.1, 0.8, 0.4), confidence: 0.84 },
          ],
          components: [
            {
              key: "c-fridge",
              label: "Fridge",
              kind: "appliance",
              polygon: rect(0.12, 0.12, 0.18, 0.18),
              confidence: 0.75,
            },
            {
              key: "c-vanity",
              label: "Vanity",
              kind: "cabinetry",
              polygon: rect(0.55, 0.15, 0.65, 0.25),
              confidence: 0.95,
            },
            {
              key: "c-lamp",
              label: "Lamp",
              kind: "lighting",
              polygon: rect(0.12, 0.2, 0.16, 0.24),
              confidence: 0.74,
            },
          ],
        },
      ],
    };

    // Without umbrella space: Kitchen is ambiguous (2 matches across floors), Bath unbound, Vanity has no space -> downgraded to suggested!
    const planNoUmbrella = planBlueprintImport(g, doc);
    expect(planNoUmbrella.can_commit).toBe(true);
    const fl0 = planNoUmbrella.floors[0];
    expect(fl0?.rooms[0]?.status).toBe("confirmed");
    expect(fl0?.rooms[0]?.binding).toEqual({ mode: "unbound" });
    expect(fl0?.rooms[1]?.status).toBe("suggested");
    expect(fl0?.rooms[1]?.binding).toEqual({ mode: "unbound" });
    // All components need space because neither room bound and no umbrella -> confirmed ones downgraded to suggested!
    expect(fl0?.components[0]?.status).toBe("suggested");
    expect(fl0?.components[0]?.needs_space).toBe(true);
    expect(fl0?.components[1]?.status).toBe("suggested");
    expect(fl0?.components[1]?.needs_space).toBe(true);
    expect(planNoUmbrella.summary.components_need_space).toBe(3);

    // With umbrella = Ground Floor + manual create_space for Bath:
    // Kitchen auto-binds uniquely to s-kitchen-g; Bath creates space; Fridge -> s-kitchen-g (confirmed); Vanity -> new Bath space (confirmed); Lamp -> suggested (0.74 < 0.75)
    const planWithChoices = planBlueprintImport(g, doc, {
      floors: {
        ground: {
          floor_key: "ground",
          umbrella_space: { mode: "bind_existing", space_id: "s-ground" },
          room_choices: {
            "r-bath": { mode: "create_space", title: "Bath" },
          },
          media: makeMedia("m-ground"),
        },
      },
    });
    expect(planWithChoices.can_commit).toBe(true);
    const cfl = planWithChoices.floors[0];
    expect(cfl?.rooms[0]?.binding).toEqual({ mode: "bind_existing", space_id: "s-kitchen-g" });
    expect(cfl?.rooms[1]?.binding).toEqual({ mode: "create_space", title: "Bath" });
    expect(cfl?.components[0]?.status).toBe("confirmed");
    expect(cfl?.components[0]?.resolved_space_id).toBe("s-kitchen-g");
    expect(cfl?.components[1]?.status).toBe("confirmed");
    expect(cfl?.components[1]?.needs_space).toBe(false);
    expect(cfl?.components[2]?.status).toBe("suggested");

    // Commit atomically creates floor, new Bath space (parented under s-ground), confirmed fixtures only (Fridge + Vanity, NOT Lamp)
    const committed = unwrap(commitBlueprintImport(g, planWithChoices, ctx));
    expect(committed.created_floor_ids).toHaveLength(1);
    expect(committed.created_region_ids).toHaveLength(5);
    const fixtures = Object.values(committed.graph.fixtures);
    expect(fixtures).toHaveLength(2);
    expect(fixtures.find((f) => f.title === "Fridge")?.space_id).toBe("s-kitchen-g");
    const createdBath = Object.values(committed.graph.spaces).find((s) => s.title === "Bath");
    expect(createdBath?.parent_id).toBe("s-ground");
    expect(fixtures.find((f) => f.title === "Vanity")?.space_id).toBe(createdBath?.id);
    expect(validateGraph(committed.graph).ok).toBe(true);
  });

  it("blocks commit when two rooms on the same floor bind the same Space", () => {
    const ctx = makeCtx();
    let g = createEmptyGraph();
    g = unwrap(createSpace(g, { id: "s-kitchen", title: "Kitchen" }, ctx)).graph;

    const plan = planBlueprintImport(g, VALID_SAMPLE_DOC, {
      floors: {
        ground: {
          floor_key: "ground",
          room_choices: {
            "r-kitchen": { mode: "bind_existing", space_id: "s-kitchen" },
            "r-bath": { mode: "bind_existing", space_id: "s-kitchen" },
          },
          media: makeMedia("m-ground"),
        },
      },
    });
    expect(plan.can_commit).toBe(false);
    expect(plan.blocking_errors.length).toBeGreaterThan(0);

    const commitRes = commitBlueprintImport(g, plan, ctx);
    expect(commitRes.ok).toBe(false);
    if (!commitRes.ok) {
      expect(commitRes.error.code).toBe("DUPLICATE_SPACE_REGION_BINDING");
    }
  });
});

describe("re-apply import to an existing floor (§3.4, AC-13)", () => {
  it("matches by kind + unique normalizeLabel, binds unmatched components to unbound fixtures, and never deletes unmatched existing regions", () => {
    const ctx = makeCtx();
    let g = createEmptyGraph();
    g = unwrap(createSpace(g, { id: "s-kitchen", title: "Kitchen" }, ctx)).graph;
    g = unwrap(
      createFixture(
        g,
        { id: "f-fridge", title: "Fridge", kind: "appliance", space_id: "s-kitchen" },
        ctx,
      ),
    ).graph;
    // Unbound fixture in Kitchen that should be reused when re-apply imports "Dishwasher"
    g = unwrap(
      createFixture(
        g,
        { id: "f-dw", title: "Dishwasher", kind: "appliance", space_id: "s-kitchen" },
        ctx,
      ),
    ).graph;

    const existingGraph: CasaOpsGraph = {
      ...g,
      floor_plans: [{ id: "fl-1", label: "Ground", order: 0, media: makeMedia("m-1") }],
      regions: [
        {
          id: "reg-kitchen",
          floor_id: "fl-1",
          kind: "room",
          polygon: rect(0.1, 0.1, 0.4, 0.4),
          label: "Kitchen",
          status: "confirmed",
          needs_review: true,
          bound_entity_id: "s-kitchen",
        },
        {
          id: "reg-fridge",
          floor_id: "fl-1",
          kind: "component",
          polygon: rect(0.12, 0.12, 0.18, 0.18),
          label: "Fridge",
          status: "confirmed",
          needs_review: true,
          bound_entity_id: "f-fridge",
        },
        {
          id: "reg-pantry",
          floor_id: "fl-1",
          kind: "room",
          polygon: rect(0.7, 0.7, 0.9, 0.9),
          label: "Pantry",
          status: "confirmed",
        },
      ],
    };

    const reapplyDoc: BlueprintImportDocument = {
      format: "casaops.blueprint_import",
      version: 1,
      floors: [
        {
          key: "ground",
          label: "Ground",
          rooms: [
            // Matches reg-kitchen with shifted polygon
            {
              key: "r-k",
              label: "kitchen",
              polygon: rect(0.11, 0.11, 0.45, 0.45),
              confidence: 0.95,
            },
          ],
          components: [
            // Matches reg-fridge
            {
              key: "c-f",
              label: "Fridge",
              kind: "appliance",
              polygon: rect(0.13, 0.13, 0.19, 0.19),
              confidence: 0.9,
            },
            // Unmatched component -> should bind to existing unbound f-dw without creating duplicate!
            {
              key: "c-dw",
              label: "  dishwasher ",
              kind: "appliance",
              polygon: rect(0.25, 0.25, 0.32, 0.32),
              confidence: 0.9,
            },
          ],
        },
      ],
    };

    const plan = planBlueprintImport(existingGraph, reapplyDoc, { floorId: "fl-1" });
    expect(plan.mode).toBe("reapply_floor");
    expect(plan.can_commit).toBe(true);
    expect(plan.summary.matched_existing).toBe(2);
    expect(plan.summary.unmatched_existing_region_ids).toEqual(["reg-pantry"]);
    expect(plan.floors[0]?.components[1]?.matched_unbound_fixture_id).toBe("f-dw");

    const committed = unwrap(commitBlueprintImport(existingGraph, plan, ctx));
    expect(committed.created_floor_ids).toEqual([]);
    expect(committed.created_region_ids).toHaveLength(1); // Only Dishwasher region created

    const updatedKitchen = committed.graph.regions.find((r) => r.id === "reg-kitchen");
    expect(updatedKitchen?.polygon).toEqual(rect(0.11, 0.11, 0.45, 0.45));
    expect(updatedKitchen?.needs_review).toBeUndefined();
    expect(updatedKitchen?.bound_entity_id).toBe("s-kitchen");

    const updatedFridge = committed.graph.regions.find((r) => r.id === "reg-fridge");
    expect(updatedFridge?.needs_review).toBeUndefined();
    expect(updatedFridge?.bound_entity_id).toBe("f-fridge");

    // Unmatched existing Pantry region is preserved!
    expect(committed.graph.regions.find((r) => r.id === "reg-pantry")).toBeDefined();

    // No duplicate Dishwasher fixture created!
    expect(Object.keys(committed.graph.fixtures)).toHaveLength(2);
    const dwRegion = committed.graph.regions.find(
      (r) => r.label.trim().toLowerCase() === "dishwasher",
    );
    expect(dwRegion?.bound_entity_id).toBe("f-dw");
    expect(validateGraph(committed.graph).ok).toBe(true);

    // Explicit { mode: "unbound" } on a matched room during re-apply must clear its binding
    const unbindPlan = planBlueprintImport(existingGraph, reapplyDoc, {
      floorId: "fl-1",
      floors: {
        ground: {
          floor_key: "ground",
          room_choices: {
            "r-k": { mode: "unbound" },
          },
        },
      },
    });
    expect(unbindPlan.can_commit).toBe(true);
    const committedUnbind = unwrap(commitBlueprintImport(existingGraph, unbindPlan, ctx));
    const unboundKitchen = committedUnbind.graph.regions.find((r) => r.id === "reg-kitchen");
    expect(unboundKitchen?.bound_entity_id).toBeUndefined();
    expect(validateGraph(committedUnbind.graph).ok).toBe(true);
  });

  it("handles comprehensive validation edge cases, umbrella space creation, and re-apply conflict/error guards", () => {
    // Non-object root, empty floors, non-array rooms/components, bad image/confidence/kind types
    expect(validateBlueprintImport(null).ok).toBe(false);
    expect(
      validateBlueprintImport({ format: "casaops.blueprint_import", version: 0, floors: [] }).ok,
    ).toBe(false);
    expect(
      validateBlueprintImport({
        format: "casaops.blueprint_import",
        version: 1,
        floors: [
          "not-an-object",
          {
            key: "",
            label: "Valid",
            extra_floor: 1,
            image: "not-an-obj",
            rooms: "not-an-array",
            components: "not-an-array",
          },
          {
            key: "fl-bad-items",
            label: "Bad Items",
            image: { sha256: "", width: 100, height: 0, extra_img: true },
            rooms: [
              null,
              {
                key: "",
                label: "",
                polygon: rect(0.1, 0.1, 0.2, 0.2),
                confidence: -0.1,
                extra_r: 1,
              },
            ],
            components: [
              null,
              {
                key: "",
                label: "",
                kind: 42,
                polygon: rect(0.1, 0.1, 0.2, 0.2),
                confidence: 2,
                extra_c: 1,
              },
              { key: "shared-k", label: "C1", polygon: rect(0.1, 0.1, 0.2, 0.2) },
              { key: "shared-k", label: "C2", polygon: rect(0.2, 0.2, 0.3, 0.3) },
            ],
          },
        ],
      }).ok,
    ).toBe(false);

    const ctx = makeCtx();
    let g = createEmptyGraph();
    g = unwrap(createSpace(g, { id: "s-existing", title: "Existing" }, ctx)).graph;

    // Missing floorId in re-apply & multi-floor re-apply rejection
    const missingFloorPlan = planBlueprintImport(g, VALID_SAMPLE_DOC, { floorId: "fl-missing" });
    expect(missingFloorPlan.can_commit).toBe(false);
    const missingCommit = commitBlueprintImport(g, missingFloorPlan, ctx);
    expect(missingCommit.ok).toBe(false);
    if (!missingCommit.ok) expect(missingCommit.error.code).toBe("FLOOR_PLAN_NOT_FOUND");

    const withFloor: CasaOpsGraph = {
      ...g,
      floor_plans: [
        { id: "fl-1", label: "Ground", order: 0, media: makeMedia("m-1") },
        { id: "fl-2", label: "Upper", order: 1, media: makeMedia("m-2") },
      ],
      regions: [
        {
          id: "reg-kept",
          floor_id: "fl-1",
          kind: "room",
          polygon: rect(0.6, 0.6, 0.9, 0.9),
          label: "Existing",
          status: "confirmed",
          bound_entity_id: "s-existing",
        },
      ],
    };

    const twoFloorDoc: BlueprintImportDocument = {
      format: "casaops.blueprint_import",
      version: 1,
      floors: [
        ...VALID_SAMPLE_DOC.floors,
        { key: "upper", label: "Upper", rooms: [], components: [] },
      ],
    };
    expect(planBlueprintImport(withFloor, twoFloorDoc, { floorId: "fl-1" }).can_commit).toBe(false);

    // Duplicate & negative FloorPlan.order rejected in both new_floors and reapply_floor
    const dupOrderNew = planBlueprintImport(withFloor, VALID_SAMPLE_DOC, {
      floors: { ground: { floor_key: "ground", order: 0, media: makeMedia("m-dup") } },
    });
    expect(dupOrderNew.can_commit).toBe(false);
    const dupOrderCommit = commitBlueprintImport(withFloor, dupOrderNew, ctx);
    expect(dupOrderCommit.ok).toBe(false);
    if (!dupOrderCommit.ok) expect(dupOrderCommit.error.code).toBe("INVALID_FIELD");

    const dupOrderAcrossPlanned = planBlueprintImport(g, twoFloorDoc, {
      floors: {
        ground: { floor_key: "ground", order: 3, media: makeMedia("m-a") },
        upper: { floor_key: "upper", order: 3, media: makeMedia("m-b") },
      },
    });
    expect(dupOrderAcrossPlanned.can_commit).toBe(false);

    const negOrderNew = planBlueprintImport(g, VALID_SAMPLE_DOC, {
      floors: { ground: { floor_key: "ground", order: -1, media: makeMedia("m-neg") } },
    });
    expect(negOrderNew.can_commit).toBe(false);

    const dupOrderReapply = planBlueprintImport(withFloor, VALID_SAMPLE_DOC, {
      floorId: "fl-1",
      floors: { ground: { floor_key: "ground", order: 1 } },
    });
    expect(dupOrderReapply.can_commit).toBe(false);

    // Re-apply conflict: new room manually bound to same Space as unmatched existing room -> blocked
    const conflictPlan = planBlueprintImport(withFloor, VALID_SAMPLE_DOC, {
      floorId: "fl-1",
      floors: {
        ground: {
          floor_key: "ground",
          room_choices: {
            "r-kitchen": { mode: "bind_existing", space_id: "s-existing" },
          },
        },
      },
    });
    expect(conflictPlan.can_commit).toBe(false);

    // Create umbrella space + component outside rooms resolves to newly created umbrella space
    const umbrellaDoc: BlueprintImportDocument = {
      format: "casaops.blueprint_import",
      version: 1,
      floors: [
        {
          key: "attic",
          label: "Attic",
          rooms: [],
          components: [
            {
              key: "c-fan",
              label: "Exhaust Fan",
              kind: "electrical",
              polygon: rect(0.2, 0.2, 0.3, 0.3),
              confidence: 0.9,
            },
          ],
        },
      ],
    };
    const umbrellaPlan = planBlueprintImport(g, umbrellaDoc, {
      floors: {
        attic: {
          floor_key: "attic",
          umbrella_space: { mode: "create_space", title: "Attic Space" },
          media: makeMedia("m-attic"),
        },
      },
    });
    expect(umbrellaPlan.can_commit).toBe(true);
    expect(umbrellaPlan.floors[0]?.components[0]?.status).toBe("confirmed");
    expect(umbrellaPlan.floors[0]?.components[0]?.needs_space).toBe(false);

    const committedUmbrella = unwrap(commitBlueprintImport(g, umbrellaPlan, ctx));
    expect(validateGraph(committedUmbrella.graph).ok).toBe(true);
    const atticSpace = Object.values(committedUmbrella.graph.spaces).find(
      (s) => s.title === "Attic Space",
    );
    const fanFixture = Object.values(committedUmbrella.graph.fixtures).find(
      (f) => f.title === "Exhaust Fan",
    );
    expect(atticSpace).toBeDefined();
    expect(fanFixture?.space_id).toBe(atticSpace?.id);

    // Commit guards: invalid MediaRef sha256/remote, missing media on new_floors, invalid timestamp, missing nextId
    const badMediaPlan = planBlueprintImport(g, umbrellaDoc, {
      floors: {
        attic: {
          floor_key: "attic",
          media: { ...makeMedia("m-bad"), sha256: "not-hex-64" },
        },
      },
    });
    expect(commitBlueprintImport(g, badMediaPlan, ctx).ok).toBe(false);
    const badRemotePlan = planBlueprintImport(g, umbrellaDoc, {
      floors: {
        attic: {
          floor_key: "attic",
          media: {
            ...makeMedia("m-bad-rem"),
            remote: { provider: "firebase_storage", path: "  " },
          },
        },
      },
    });
    expect(commitBlueprintImport(g, badRemotePlan, ctx).ok).toBe(false);

    const noMediaPlan = planBlueprintImport(g, umbrellaDoc);
    expect(commitBlueprintImport(g, noMediaPlan, ctx).ok).toBe(false);
    expect(commitBlueprintImport(g, umbrellaPlan, { now: "bad-ts", nextId: ctx.nextId }).ok).toBe(
      false,
    );
    expect(commitBlueprintImport(g, umbrellaPlan, { now: NOW }).ok).toBe(false);

    // Invalid choices in planBlueprintImport (missing umbrella/room space, empty create_space title)
    const badChoicesPlan = planBlueprintImport(g, VALID_SAMPLE_DOC, {
      floors: {
        ground: {
          floor_key: "ground",
          umbrella_space: { mode: "bind_existing", space_id: "s-ghost" },
          room_choices: {
            "r-kitchen": { mode: "bind_existing", space_id: "s-ghost-2" },
            "r-bath": { mode: "create_space", title: "   " },
          },
        },
      },
    });
    expect(badChoicesPlan.can_commit).toBe(false);
    expect(badChoicesPlan.blocking_errors.length).toBeGreaterThanOrEqual(3);
  });
});
