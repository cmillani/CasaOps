import { normalizeRecurrenceField } from "./recurrenceValidation";
import {
  type NormalizationContext,
  type NormalizedPayloadResult,
  SCHEMA_VERSION,
  type SnapshotValidationIssue,
} from "./snapshot";
import { validateIsoTimestamp } from "./temporal";

interface FieldAllowlist {
  readonly sorted: readonly string[];
  readonly set: ReadonlySet<string>;
}

interface NormalizationState {
  defaultsApplied: boolean;
}

interface EntityMapConfig {
  readonly mapName:
    | "spaces"
    | "gates"
    | "deliverables"
    | "tasks"
    | "bundles"
    | "contacts"
    | "fixtures";
  readonly allowlist: FieldAllowlist;
  readonly optionalDefaults: Readonly<Record<string, string | null>>;
}

interface EdgeListConfig {
  readonly name:
    | "depends_on"
    | "fulfills"
    | "advances"
    | "in_space"
    | "in_bundle"
    | "has_contact"
    | "targets";
  readonly allowlist: FieldAllowlist;
  readonly defaultRoleNull?: boolean;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function createAllowlist(fields: readonly string[]): FieldAllowlist {
  const sorted = [...fields].sort(compareStrings);
  return {
    sorted,
    set: new Set(sorted),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function getOwnValue(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function setOwnProperty(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function clonePlainObject(raw: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(raw)) {
    setOwnProperty(copy, key, raw[key]);
  }
  return copy;
}

function copyAllowedFields(
  raw: Record<string, unknown>,
  allowlist: FieldAllowlist,
  basePath: string,
  issues: SnapshotValidationIssue[],
): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(raw).sort(compareStrings)) {
    if (!allowlist.set.has(key)) {
      const issuePath = basePath.length > 0 ? `${basePath}.${key}` : key;
      issues.push({
        code: "UNKNOWN_FIELD",
        path: issuePath,
        allowed_fields: allowlist.sorted,
        message: `Unknown field "${key}" at "${issuePath}". Allowed fields: ${allowlist.sorted.join(", ")}.`,
      });
      continue;
    }
    setOwnProperty(copy, key, raw[key]);
  }
  return copy;
}

function applyDefaultIfUndefined(
  obj: Record<string, unknown>,
  key: string,
  defaultValue: unknown,
  state: NormalizationState,
): void {
  if (getOwnValue(obj, key) === undefined) {
    setOwnProperty(obj, key, defaultValue);
    state.defaultsApplied = true;
  }
}

function applyTimestampDefaults(
  obj: Record<string, unknown>,
  exportedAt: string,
  state: NormalizationState,
): void {
  const rawCreatedAt = getOwnValue(obj, "created_at");
  let validCreatedAt: string | null = null;

  if (rawCreatedAt === undefined) {
    setOwnProperty(obj, "created_at", exportedAt);
    state.defaultsApplied = true;
    validCreatedAt = exportedAt;
  } else if (typeof rawCreatedAt === "string" && validateIsoTimestamp(rawCreatedAt).ok) {
    validCreatedAt = rawCreatedAt;
  }

  if (getOwnValue(obj, "updated_at") === undefined) {
    setOwnProperty(obj, "updated_at", validCreatedAt ?? exportedAt);
    state.defaultsApplied = true;
  }
}

const PAYLOAD_ALLOWLIST_V1 = createAllowlist([
  "spaces",
  "gates",
  "deliverables",
  "tasks",
  "bundles",
  "contacts",
  "edges",
  "timeline",
  "reference_specs",
  "cancellation_reviews",
]);

const PAYLOAD_ALLOWLIST_V2 = createAllowlist([
  ...PAYLOAD_ALLOWLIST_V1.sorted,
  "fixtures",
  "floor_plans",
  "regions",
]);

const EDGES_ALLOWLIST_V1 = createAllowlist([
  "depends_on",
  "fulfills",
  "advances",
  "in_space",
  "in_bundle",
  "has_contact",
]);

const EDGES_ALLOWLIST_V2 = createAllowlist([...EDGES_ALLOWLIST_V1.sorted, "targets"]);

const ENTITY_MAP_CONFIGS_V1: readonly EntityMapConfig[] = [
  {
    mapName: "spaces",
    allowlist: createAllowlist([
      "id",
      "title",
      "description",
      "parent_id",
      "created_at",
      "updated_at",
    ]),
    optionalDefaults: {
      description: "",
      parent_id: null,
    },
  },
  {
    mapName: "gates",
    allowlist: createAllowlist([
      "id",
      "title",
      "description",
      "parent_id",
      "status",
      "unlock_date",
      "ball_in_court",
      "follow_up_date",
      "priority",
      "created_at",
      "updated_at",
    ]),
    optionalDefaults: {
      description: "",
      parent_id: null,
      unlock_date: null,
      follow_up_date: null,
      priority: null,
    },
  },
  {
    mapName: "deliverables",
    allowlist: createAllowlist([
      "id",
      "title",
      "description",
      "status",
      "priority",
      "created_at",
      "updated_at",
    ]),
    optionalDefaults: {
      description: "",
    },
  },
  {
    mapName: "tasks",
    allowlist: createAllowlist([
      "id",
      "title",
      "description",
      "parent_id",
      "execution_type",
      "status",
      "priority",
      "ball_in_court",
      "follow_up_date",
      "scheduled_date",
      "recurrence",
      "created_at",
      "updated_at",
    ]),
    optionalDefaults: {
      description: "",
      parent_id: null,
      execution_type: null,
      follow_up_date: null,
      scheduled_date: null,
      recurrence: null,
    },
  },
  {
    mapName: "bundles",
    allowlist: createAllowlist([
      "id",
      "title",
      "description",
      "kind",
      "notes",
      "created_at",
      "updated_at",
    ]),
    optionalDefaults: {
      description: "",
      notes: "",
    },
  },
  {
    mapName: "contacts",
    allowlist: createAllowlist([
      "id",
      "name",
      "role_or_trade",
      "phone",
      "email",
      "notes",
      "created_at",
      "updated_at",
    ]),
    optionalDefaults: {
      role_or_trade: "",
      phone: "",
      email: "",
      notes: "",
    },
  },
];

const ENTITY_MAP_CONFIGS_V2: readonly EntityMapConfig[] = [
  ...ENTITY_MAP_CONFIGS_V1,
  {
    mapName: "fixtures",
    allowlist: createAllowlist([
      "id",
      "title",
      "kind",
      "space_id",
      "notes",
      "created_at",
      "updated_at",
    ]),
    optionalDefaults: {},
  },
];

const EDGE_LIST_CONFIGS_V1: readonly EdgeListConfig[] = [
  {
    name: "depends_on",
    allowlist: createAllowlist(["from_id", "to_id"]),
  },
  {
    name: "fulfills",
    allowlist: createAllowlist(["task_id", "deliverable_id"]),
  },
  {
    name: "advances",
    allowlist: createAllowlist(["task_id", "gate_id"]),
  },
  {
    name: "in_space",
    allowlist: createAllowlist(["entity_id", "space_id"]),
  },
  {
    name: "in_bundle",
    allowlist: createAllowlist(["entity_id", "bundle_id"]),
  },
  {
    name: "has_contact",
    allowlist: createAllowlist(["entity_id", "contact_id", "role"]),
    defaultRoleNull: true,
  },
];

const EDGE_LIST_CONFIGS_V2: readonly EdgeListConfig[] = [
  ...EDGE_LIST_CONFIGS_V1,
  {
    name: "targets",
    allowlist: createAllowlist(["deliverable_id", "fixture_id"]),
  },
];

const EDGE_LIST_CONFIGS_V4: readonly EdgeListConfig[] = [
  ...EDGE_LIST_CONFIGS_V1,
  {
    name: "targets",
    allowlist: createAllowlist(["entity_id", "fixture_id"]),
  },
];

const FLOOR_PLAN_ALLOWLIST = createAllowlist([
  "id",
  "label",
  "order",
  "space_id",
  "media",
  "replaced_at",
]);

const MEDIA_REF_ALLOWLIST = createAllowlist([
  "id",
  "sha256",
  "mime",
  "width",
  "height",
  "byte_size",
  "remote",
]);

const MEDIA_REMOTE_ALLOWLIST = createAllowlist(["provider", "path"]);

const REGION_ALLOWLIST = createAllowlist([
  "id",
  "floor_id",
  "kind",
  "polygon",
  "label",
  "confidence",
  "status",
  "needs_review",
  "bound_entity_id",
]);

const TIMELINE_NOTE_ALLOWLIST = createAllowlist(["id", "entity_id", "created_at", "kind", "text"]);
const TIMELINE_SYSTEM_ALLOWLIST = createAllowlist([
  "id",
  "entity_id",
  "created_at",
  "kind",
  "event",
]);

const SYSTEM_EVENT_ALLOWLISTS: ReadonlyMap<string, FieldAllowlist> = new Map<
  string,
  FieldAllowlist
>([
  ["status_changed", createAllowlist(["type", "from_status", "to_status"])],
  ["ball_in_court_flipped", createAllowlist(["type", "from_owner", "to_owner"])],
  ["gate_unlocked", createAllowlist(["type", "early_unlock"])],
  ["prerequisite_canceled", createAllowlist(["type", "prerequisite_id", "prerequisite_title"])],
  [
    "auto_reopened",
    createAllowlist(["type", "triggered_by_id", "triggered_by_title", "from_status", "to_status"]),
  ],
  ["discovery_expanded", createAllowlist(["type", "spawned_ids"])],
  [
    "bulk_wired_gate",
    createAllowlist(["type", "gate_id", "gate_title", "bundle_id", "bundle_title"]),
  ],
  [
    "occurrence_completed",
    createAllowlist([
      "type",
      "completed_on",
      "previous_scheduled_date",
      "next_scheduled_date",
      "previous_ball_in_court",
      "previous_follow_up_date",
      "note",
    ]),
  ],
  [
    "occurrence_skipped",
    createAllowlist([
      "type",
      "skipped_on",
      "previous_scheduled_date",
      "next_scheduled_date",
      "previous_ball_in_court",
      "previous_follow_up_date",
      "note",
    ]),
  ],
]);

const REFERENCE_SPEC_ALLOWLIST = createAllowlist([
  "id",
  "entity_id",
  "kind",
  "label",
  "value",
  "created_at",
  "updated_at",
]);

const CANCELLATION_REVIEW_ALLOWLIST = createAllowlist([
  "id",
  "dependent_id",
  "canceled_prerequisite_id",
  "canceled_at",
  "dismissed_at",
]);

function normalizeEntityMap(
  rawMap: Record<string, unknown>,
  config: EntityMapConfig,
  exportedAt: string,
  state: NormalizationState,
  issues: SnapshotValidationIssue[],
): Record<string, unknown> {
  const normalizedMap: Record<string, unknown> = {};
  const optionalKeys = Object.keys(config.optionalDefaults);

  for (const mapKey of Object.keys(rawMap).sort(compareStrings)) {
    const rawEntity = rawMap[mapKey];
    if (!isPlainObject(rawEntity)) {
      setOwnProperty(normalizedMap, mapKey, rawEntity);
      continue;
    }

    const basePath = `${config.mapName}.${mapKey}`;
    const entity = copyAllowedFields(rawEntity, config.allowlist, basePath, issues);
    applyDefaultIfUndefined(entity, "id", mapKey, state);
    applyTimestampDefaults(entity, exportedAt, state);
    for (const field of optionalKeys) {
      applyDefaultIfUndefined(entity, field, config.optionalDefaults[field], state);
    }
    if (config.mapName === "tasks") {
      const rawRecurrence = getOwnValue(entity, "recurrence");
      if (rawRecurrence !== null && rawRecurrence !== undefined) {
        setOwnProperty(
          entity,
          "recurrence",
          normalizeRecurrenceField(rawRecurrence, `${basePath}.recurrence`, issues),
        );
      }
    }

    setOwnProperty(normalizedMap, mapKey, entity);
  }

  return normalizedMap;
}

function normalizeEdges(
  rawEdges: Record<string, unknown>,
  edgesAllowlist: FieldAllowlist,
  edgeConfigs: readonly EdgeListConfig[],
  state: NormalizationState,
  issues: SnapshotValidationIssue[],
): Record<string, unknown> {
  const normalizedEdges = copyAllowedFields(rawEdges, edgesAllowlist, "edges", issues);

  for (const config of edgeConfigs) {
    const rawList = getOwnValue(normalizedEdges, config.name);
    if (rawList === undefined) {
      setOwnProperty(normalizedEdges, config.name, []);
      state.defaultsApplied = true;
      continue;
    }

    if (!Array.isArray(rawList)) {
      continue;
    }

    const normalizedList: unknown[] = rawList.map((item: unknown, idx: number) => {
      if (!isPlainObject(item)) {
        return item;
      }
      const edgePath = `edges.${config.name}[${idx}]`;
      const edge = copyAllowedFields(item, config.allowlist, edgePath, issues);
      if (config.defaultRoleNull) {
        applyDefaultIfUndefined(edge, "role", null, state);
      }
      return edge;
    });

    setOwnProperty(normalizedEdges, config.name, normalizedList);
  }

  return normalizedEdges;
}

function normalizeFloorPlans(
  rawFloorPlans: readonly unknown[],
  issues: SnapshotValidationIssue[],
): unknown[] {
  return rawFloorPlans.map((item: unknown, idx: number) => {
    if (!isPlainObject(item)) {
      return item;
    }
    const basePath = `floor_plans[${idx}]`;
    const floor = copyAllowedFields(item, FLOOR_PLAN_ALLOWLIST, basePath, issues);
    const rawMedia = getOwnValue(floor, "media");
    if (isPlainObject(rawMedia)) {
      const media = copyAllowedFields(rawMedia, MEDIA_REF_ALLOWLIST, `${basePath}.media`, issues);
      const rawRemote = getOwnValue(media, "remote");
      if (isPlainObject(rawRemote)) {
        setOwnProperty(
          media,
          "remote",
          copyAllowedFields(rawRemote, MEDIA_REMOTE_ALLOWLIST, `${basePath}.media.remote`, issues),
        );
      }
      setOwnProperty(floor, "media", media);
    }
    return floor;
  });
}

function normalizeRegions(
  rawRegions: readonly unknown[],
  issues: SnapshotValidationIssue[],
): unknown[] {
  return rawRegions.map((item: unknown, idx: number) => {
    if (!isPlainObject(item)) {
      return item;
    }
    const region = copyAllowedFields(item, REGION_ALLOWLIST, `regions[${idx}]`, issues);
    const rawPolygon = getOwnValue(region, "polygon");
    if (Array.isArray(rawPolygon)) {
      setOwnProperty(
        region,
        "polygon",
        rawPolygon.map((point: unknown) => (Array.isArray(point) ? [...point] : point)),
      );
    }
    return region;
  });
}

function normalizeSystemTimelineEvent(
  rawEvent: Record<string, unknown>,
  path: string,
  issues: SnapshotValidationIssue[],
): Record<string, unknown> {
  const eventType = getOwnValue(rawEvent, "type");
  if (typeof eventType !== "string") {
    return clonePlainObject(rawEvent);
  }

  const allowlist = SYSTEM_EVENT_ALLOWLISTS.get(eventType);
  if (allowlist === undefined) {
    return clonePlainObject(rawEvent);
  }

  const event = copyAllowedFields(rawEvent, allowlist, path, issues);
  if (eventType === "discovery_expanded") {
    const spawnedIds = getOwnValue(event, "spawned_ids");
    if (Array.isArray(spawnedIds)) {
      setOwnProperty(event, "spawned_ids", [...spawnedIds]);
    }
  }
  return event;
}

function normalizeTimeline(
  rawTimeline: readonly unknown[],
  issues: SnapshotValidationIssue[],
): unknown[] {
  return rawTimeline.map((item: unknown, idx: number) => {
    if (!isPlainObject(item)) {
      return item;
    }

    const kind = getOwnValue(item, "kind");
    const entryPath = `timeline[${idx}]`;

    if (kind === "note") {
      return copyAllowedFields(item, TIMELINE_NOTE_ALLOWLIST, entryPath, issues);
    }

    if (kind === "system") {
      const entry = copyAllowedFields(item, TIMELINE_SYSTEM_ALLOWLIST, entryPath, issues);
      const rawEvent = getOwnValue(entry, "event");
      if (isPlainObject(rawEvent)) {
        setOwnProperty(
          entry,
          "event",
          normalizeSystemTimelineEvent(rawEvent, `${entryPath}.event`, issues),
        );
      }
      return entry;
    }

    return clonePlainObject(item);
  });
}

function normalizeReferenceSpecs(
  rawSpecs: readonly unknown[],
  exportedAt: string,
  state: NormalizationState,
  issues: SnapshotValidationIssue[],
): unknown[] {
  return rawSpecs.map((item: unknown, idx: number) => {
    if (!isPlainObject(item)) {
      return item;
    }

    const spec = copyAllowedFields(
      item,
      REFERENCE_SPEC_ALLOWLIST,
      `reference_specs[${idx}]`,
      issues,
    );
    applyTimestampDefaults(spec, exportedAt, state);
    return spec;
  });
}

function normalizeCancellationReviews(
  rawReviews: readonly unknown[],
  state: NormalizationState,
  issues: SnapshotValidationIssue[],
): unknown[] {
  return rawReviews.map((item: unknown, idx: number) => {
    if (!isPlainObject(item)) {
      return item;
    }

    const review = copyAllowedFields(
      item,
      CANCELLATION_REVIEW_ALLOWLIST,
      `cancellation_reviews[${idx}]`,
      issues,
    );
    applyDefaultIfUndefined(review, "dismissed_at", null, state);
    return review;
  });
}

/**
 * Normalizes a raw supported (v1..SCHEMA_VERSION) CasaOps snapshot payload in a single
 * non-short-circuiting pass. Strips unknown keys (recording `UNKNOWN_FIELD` diagnostics with
 * sorted allowed field lists) and fills safe omitted defaults strictly when `=== undefined` so
 * downstream migration and `validateGraph` can report all structural, semantic, and cycle issues together.
 */
export function normalizeCasaOpsSeedPayload(
  rawPayload: unknown,
  ctx: NormalizationContext,
): NormalizedPayloadResult {
  if (
    !Number.isSafeInteger(ctx.source_version) ||
    ctx.source_version < 1 ||
    ctx.source_version > SCHEMA_VERSION ||
    !isPlainObject(rawPayload)
  ) {
    return {
      payload: rawPayload,
      defaults_applied: false,
      issues: [],
    };
  }

  const isV2 = ctx.source_version >= 2;
  const isV4 = ctx.source_version >= 4;
  const payloadAllowlist = isV2 ? PAYLOAD_ALLOWLIST_V2 : PAYLOAD_ALLOWLIST_V1;
  const edgesAllowlist = isV2 ? EDGES_ALLOWLIST_V2 : EDGES_ALLOWLIST_V1;
  const entityMapConfigs = isV2 ? ENTITY_MAP_CONFIGS_V2 : ENTITY_MAP_CONFIGS_V1;
  const edgeListConfigs = isV4
    ? EDGE_LIST_CONFIGS_V4
    : isV2
      ? EDGE_LIST_CONFIGS_V2
      : EDGE_LIST_CONFIGS_V1;

  const state: NormalizationState = { defaultsApplied: false };
  const issues: SnapshotValidationIssue[] = [];
  const root = copyAllowedFields(rawPayload, payloadAllowlist, "", issues);

  for (const config of entityMapConfigs) {
    const rawMap = getOwnValue(root, config.mapName);
    if (rawMap === undefined) {
      setOwnProperty(root, config.mapName, {});
      state.defaultsApplied = true;
      continue;
    }
    if (isPlainObject(rawMap)) {
      setOwnProperty(
        root,
        config.mapName,
        normalizeEntityMap(rawMap, config, ctx.exported_at, state, issues),
      );
    }
  }

  const rawEdges = getOwnValue(root, "edges");
  if (rawEdges === undefined) {
    const defaultEdges: Record<string, unknown> = {
      depends_on: [],
      fulfills: [],
      advances: [],
      in_space: [],
      in_bundle: [],
      has_contact: [],
      ...(isV2 ? { targets: [] } : {}),
    };
    setOwnProperty(root, "edges", defaultEdges);
    state.defaultsApplied = true;
  } else if (isPlainObject(rawEdges)) {
    setOwnProperty(
      root,
      "edges",
      normalizeEdges(rawEdges, edgesAllowlist, edgeListConfigs, state, issues),
    );
  }

  const normalizeArraySection = (
    key: string,
    normalizer: (items: readonly unknown[]) => unknown[],
  ): void => {
    const raw = getOwnValue(root, key);
    if (raw === undefined) {
      setOwnProperty(root, key, []);
      state.defaultsApplied = true;
    } else if (Array.isArray(raw)) {
      setOwnProperty(root, key, normalizer(raw));
    }
  };

  normalizeArraySection("timeline", (items) => normalizeTimeline(items, issues));
  normalizeArraySection("reference_specs", (items) =>
    normalizeReferenceSpecs(items, ctx.exported_at, state, issues),
  );
  normalizeArraySection("cancellation_reviews", (items) =>
    normalizeCancellationReviews(items, state, issues),
  );
  if (isV2) {
    normalizeArraySection("floor_plans", (items) => normalizeFloorPlans(items, issues));
    normalizeArraySection("regions", (items) => normalizeRegions(items, issues));
  }

  return {
    payload: root,
    defaults_applied: state.defaultsApplied,
    issues,
  };
}
