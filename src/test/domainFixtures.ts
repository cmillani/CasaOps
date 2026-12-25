import { createEmptyGraph } from "../domain/graph";
import type {
  Bundle,
  CancellationReview,
  CasaOpsGraph,
  Contact,
  Deliverable,
  EntityId,
  Gate,
  GraphEdges,
  IsoTimestamp,
  MutationContext,
  ReferenceSpec,
  Space,
  Task,
  TimelineEntry,
} from "../domain/types";

export const DEFAULT_NOW = "2026-04-15T12:00:00Z";
export const DEFAULT_TODAY = "2026-04-15";

export function createTestContext(
  now: IsoTimestamp = DEFAULT_NOW,
  idPrefix = "id",
): MutationContext {
  let seq = 0;
  return {
    now,
    nextId: () => {
      seq += 1;
      return `${idPrefix}_${seq}`;
    },
  };
}

export function makeSpace(id: EntityId, overrides: Partial<Omit<Space, "id">> = {}): Space {
  return {
    id,
    title: `Space ${id}`,
    description: "",
    parent_id: null,
    created_at: DEFAULT_NOW,
    updated_at: DEFAULT_NOW,
    ...overrides,
  };
}

export function makeGate(id: EntityId, overrides: Partial<Omit<Gate, "id">> = {}): Gate {
  return {
    id,
    title: `Gate ${id}`,
    description: "",
    parent_id: null,
    status: "locked",
    unlock_date: null,
    ball_in_court: "none",
    follow_up_date: null,
    priority: null,
    created_at: DEFAULT_NOW,
    updated_at: DEFAULT_NOW,
    ...overrides,
  };
}

export function makeDeliverable(
  id: EntityId,
  overrides: Partial<Omit<Deliverable, "id">> = {},
): Deliverable {
  return {
    id,
    title: `Deliverable ${id}`,
    description: "",
    status: "planned",
    priority: "P2",
    created_at: DEFAULT_NOW,
    updated_at: DEFAULT_NOW,
    ...overrides,
  };
}

export function makeTask(id: EntityId, overrides: Partial<Omit<Task, "id">> = {}): Task {
  return {
    id,
    title: `Task ${id}`,
    description: "",
    parent_id: null,
    execution_type: "diy",
    status: "todo",
    priority: "P2",
    ball_in_court: "me",
    follow_up_date: null,
    created_at: DEFAULT_NOW,
    updated_at: DEFAULT_NOW,
    ...overrides,
  };
}

export function makeBundle(id: EntityId, overrides: Partial<Omit<Bundle, "id">> = {}): Bundle {
  return {
    id,
    title: `Bundle ${id}`,
    description: "",
    kind: "vendor_quote",
    notes: "",
    created_at: DEFAULT_NOW,
    updated_at: DEFAULT_NOW,
    ...overrides,
  };
}

export function makeContact(id: EntityId, overrides: Partial<Omit<Contact, "id">> = {}): Contact {
  return {
    id,
    name: `Contact ${id}`,
    role_or_trade: "",
    phone: "",
    email: "",
    notes: "",
    created_at: DEFAULT_NOW,
    updated_at: DEFAULT_NOW,
    ...overrides,
  };
}

export type EntityCollectionInput<T extends { readonly id: EntityId }> =
  readonly T[] | Readonly<Record<EntityId, T>>;

export interface TestGraphInput {
  readonly spaces?: EntityCollectionInput<Space>;
  readonly gates?: EntityCollectionInput<Gate>;
  readonly deliverables?: EntityCollectionInput<Deliverable>;
  readonly tasks?: EntityCollectionInput<Task>;
  readonly bundles?: EntityCollectionInput<Bundle>;
  readonly contacts?: EntityCollectionInput<Contact>;
  readonly edges?: Partial<GraphEdges>;
  readonly timeline?: readonly TimelineEntry[];
  readonly reference_specs?: readonly ReferenceSpec[];
  readonly cancellation_reviews?: readonly CancellationReview[];
}

function isEntityArray<T extends { readonly id: EntityId }>(
  input: EntityCollectionInput<T>,
): input is readonly T[] {
  return Array.isArray(input);
}

function toEntityRecord<T extends { readonly id: EntityId }>(
  input: EntityCollectionInput<T> | undefined,
): Readonly<Record<EntityId, T>> {
  if (input === undefined) {
    return {};
  }
  if (isEntityArray(input)) {
    const record: Record<EntityId, T> = {};
    for (const item of input) {
      record[item.id] = item;
    }
    return record;
  }
  return { ...input };
}

export function buildTestGraph(partial: TestGraphInput = {}): CasaOpsGraph {
  const base = createEmptyGraph();
  return {
    spaces: { ...base.spaces, ...toEntityRecord(partial.spaces) },
    gates: { ...base.gates, ...toEntityRecord(partial.gates) },
    deliverables: { ...base.deliverables, ...toEntityRecord(partial.deliverables) },
    tasks: { ...base.tasks, ...toEntityRecord(partial.tasks) },
    bundles: { ...base.bundles, ...toEntityRecord(partial.bundles) },
    contacts: { ...base.contacts, ...toEntityRecord(partial.contacts) },
    edges: {
      depends_on: [...(partial.edges?.depends_on ?? base.edges.depends_on)],
      fulfills: [...(partial.edges?.fulfills ?? base.edges.fulfills)],
      advances: [...(partial.edges?.advances ?? base.edges.advances)],
      in_space: [...(partial.edges?.in_space ?? base.edges.in_space)],
      in_bundle: [...(partial.edges?.in_bundle ?? base.edges.in_bundle)],
      has_contact: [...(partial.edges?.has_contact ?? base.edges.has_contact)],
    },
    timeline: [...(partial.timeline ?? base.timeline)],
    reference_specs: [...(partial.reference_specs ?? base.reference_specs)],
    cancellation_reviews: [...(partial.cancellation_reviews ?? base.cancellation_reviews)],
  };
}

/**
 * Constructs the synthetic example graph from docs/domain-model.md section 7.
 */
export function createSyntheticDomainModelGraph(): CasaOpsGraph {
  return buildTestGraph({
    spaces: [makeSpace("S_BATH1", { title: "Bath 1" }), makeSpace("S_GARAGE", { title: "Garage" })],
    contacts: [
      makeContact("C_ARCH", { name: "Architect Studio A" }),
      makeContact("C_GLAZIER", { name: "Glazier A" }),
      makeContact("C_ISP", { name: "Fiber Provider" }),
    ],
    gates: [
      makeGate("G_PLAN", {
        title: "Architectural Plan",
        status: "locked",
        priority: null,
        ball_in_court: "none",
      }),
      makeGate("G_PLAN_BATH", {
        title: "Bath 1 Plan",
        status: "locked",
        parent_id: "G_PLAN",
        priority: null,
        ball_in_court: "external",
      }),
      makeGate("G_FIBER", {
        title: "Fiber Availability",
        status: "locked",
        priority: null,
        ball_in_court: "external",
      }),
    ],
    bundles: [
      makeBundle("B_GLAZING", {
        title: "Glazing Combo",
        kind: "vendor_quote",
      }),
    ],
    deliverables: [
      makeDeliverable("D_SHOWER", {
        title: "Shower Enclosure",
        priority: "P1",
        status: "planned",
      }),
      makeDeliverable("D_MIRROR", {
        title: "Mirror",
        priority: "P2",
        status: "planned",
      }),
      makeDeliverable("D_SKYLIGHT", {
        title: "Skylight Glass",
        priority: "P1",
        status: "planned",
      }),
      makeDeliverable("D_GUTTER", {
        title: "Rain Gutter",
        priority: "P2",
        status: "planned",
      }),
    ],
    tasks: [
      makeTask("T_QUOTE", {
        title: "Request Glazing Quotes",
        execution_type: "outreach",
        priority: "P2",
        status: "todo",
        ball_in_court: "me",
      }),
      makeTask("T_INSTALL_SHOWER", {
        title: "Install Shower Enclosure",
        execution_type: "vendor",
        priority: "P2",
        status: "todo",
        ball_in_court: "external",
      }),
      makeTask("T_TICKET", {
        title: "Follow Up on Service Ticket",
        execution_type: "outreach",
        priority: "P2",
        status: "todo",
        ball_in_court: "me",
      }),
    ],
    edges: {
      in_space: [
        { entity_id: "D_SHOWER", space_id: "S_BATH1" },
        { entity_id: "D_MIRROR", space_id: "S_BATH1" },
        { entity_id: "D_SKYLIGHT", space_id: "S_GARAGE" },
        { entity_id: "D_GUTTER", space_id: "S_GARAGE" },
      ],
      in_bundle: [
        { entity_id: "T_QUOTE", bundle_id: "B_GLAZING" },
        { entity_id: "D_SHOWER", bundle_id: "B_GLAZING" },
        { entity_id: "D_MIRROR", bundle_id: "B_GLAZING" },
        { entity_id: "D_SKYLIGHT", bundle_id: "B_GLAZING" },
      ],
      has_contact: [
        { entity_id: "B_GLAZING", contact_id: "C_GLAZIER", role: "candidate" },
        { entity_id: "G_PLAN_BATH", contact_id: "C_ARCH", role: null },
        { entity_id: "G_FIBER", contact_id: "C_ISP", role: null },
      ],
      depends_on: [
        { from_id: "D_SHOWER", to_id: "T_QUOTE" },
        { from_id: "D_MIRROR", to_id: "T_QUOTE" },
        { from_id: "D_SKYLIGHT", to_id: "T_QUOTE" },
        { from_id: "D_GUTTER", to_id: "D_SKYLIGHT" },
        { from_id: "D_MIRROR", to_id: "G_PLAN_BATH" },
      ],
      fulfills: [{ task_id: "T_INSTALL_SHOWER", deliverable_id: "D_SHOWER" }],
      advances: [{ task_id: "T_TICKET", gate_id: "G_FIBER" }],
    },
  });
}
