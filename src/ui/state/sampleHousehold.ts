import {
  addDependency,
  addFloorPlan,
  addFulfills,
  addHasContact,
  addInBundle,
  addInSpace,
  addTargets,
  type CasaOpsGraph,
  createBundle,
  createContact,
  createDeliverable,
  createEmptyGraph,
  createFixture,
  createGate,
  createRegion,
  createSpace,
  createTask,
  type IsoDate,
  type IsoTimestamp,
  type MutationContext,
  type Result,
  transitionStatus,
} from "../../domain";
import { getSampleBlueprintAssets } from "./sampleBlueprintImages";

export const DEMO_FLAG_STORAGE_KEY = "casaops.ui.demoActive.v1";

export interface DemoFlagRecord {
  readonly revision: number;
}

function addIsoDays(baseDate: IsoDate, offsetDays: number): IsoDate {
  const parts = baseDate.split("-").map((segment) => Number.parseInt(segment, 10));
  const year = parts[0] ?? 2026;
  const month = parts[1] ?? 1;
  const day = parts[2] ?? 1;
  const utc = new Date(Date.UTC(year, month - 1, day + offsetDays));
  const nextYear = utc.getUTCFullYear();
  const nextMonth = String(utc.getUTCMonth() + 1).padStart(2, "0");
  const nextDay = String(utc.getUTCDate()).padStart(2, "0");
  return `${nextYear}-${nextMonth}-${nextDay}`;
}

function assertGraphMutation<T extends { readonly graph: CasaOpsGraph }>(
  result: Result<T, { readonly message: string }>,
): CasaOpsGraph {
  if (!result.ok) {
    throw new Error(`Sample household fixture build failed: ${result.error.message}`);
  }
  return result.value.graph;
}

export function buildSampleHouseholdGraph(today: IsoDate, now: IsoTimestamp): CasaOpsGraph {
  let idSeq = 0;
  const ctx: MutationContext = {
    now,
    nextId: () => `sample_aux_${++idSeq}`,
  };

  let graph = createEmptyGraph();

  // Nested Spaces
  graph = assertGraphMutation(
    createSpace(
      graph,
      {
        id: "sample_space_main",
        title: "Main Floor",
        description: "Primary interior living and renovation area.",
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    createSpace(
      graph,
      {
        id: "sample_space_kitchen",
        title: "Kitchen",
        parent_id: "sample_space_main",
        description: "Cabinetry, lighting, and appliance refresh.",
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    createSpace(
      graph,
      {
        id: "sample_space_bath",
        title: "Primary Bath",
        parent_id: "sample_space_main",
        description: "Vanity and plumbing fixture updates.",
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    createSpace(
      graph,
      {
        id: "sample_space_exterior",
        title: "Backyard & Exterior",
        description: "Outdoor lighting and drainage upkeep.",
      },
      ctx,
    ),
  );

  // Synthetic Contacts
  graph = assertGraphMutation(
    createContact(
      graph,
      {
        id: "sample_contact_electrician_a",
        name: "Northside Electrical Co.",
        role_or_trade: "Licensed Electrician",
        phone: "+1-555-0101",
        email: "quotes@northside-demo.example",
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    createContact(
      graph,
      {
        id: "sample_contact_electrician_b",
        name: "Harbor Wire & Lighting",
        role_or_trade: "Electrical Contractor",
        phone: "+1-555-0102",
        email: "desk@harbor-demo.example",
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    createContact(
      graph,
      {
        id: "sample_contact_plumber",
        name: "Riverbend Plumbing",
        role_or_trade: "Master Plumber",
        phone: "+1-555-0103",
        email: "service@riverbend-demo.example",
      },
      ctx,
    ),
  );

  // Bundles with selected & candidate Contacts
  graph = assertGraphMutation(
    createBundle(
      graph,
      {
        id: "sample_bundle_electrical",
        title: "Kitchen Electrical & Lighting",
        kind: "vendor_quote",
        description: "Panel upgrade, island pendants, and under-cabinet circuits.",
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    addHasContact(graph, "sample_bundle_electrical", "sample_contact_electrician_a", "selected"),
  );
  graph = assertGraphMutation(
    addHasContact(graph, "sample_bundle_electrical", "sample_contact_electrician_b", "candidate"),
  );

  graph = assertGraphMutation(
    createBundle(
      graph,
      {
        id: "sample_bundle_bath_fixtures",
        title: "Primary Bath Fixtures",
        kind: "purchase_batch",
        description: "Vanity cabinet, faucet trim, and mirror order.",
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    addHasContact(graph, "sample_bundle_bath_fixtures", "sample_contact_plumber", "candidate"),
  );

  // Ready to Unlock Gate (unlock_date <= today, no unresolved dependencies)
  graph = assertGraphMutation(
    createGate(
      graph,
      {
        id: "sample_gate_permit",
        title: "Permit Review Window Open",
        description: "Municipal permit portal review period is now open for sign-off.",
        status: "locked",
        unlock_date: addIsoDays(today, -1),
        ball_in_court: "none",
        priority: "P0",
      },
      ctx,
    ),
  );

  // Future Gate (Upcoming date)
  graph = assertGraphMutation(
    createGate(
      graph,
      {
        id: "sample_gate_inspection",
        title: "City Rough-In Inspection Window",
        description: "Earliest date for electrical rough-in inspection.",
        status: "locked",
        unlock_date: addIsoDays(today, 10),
        ball_in_court: "none",
        priority: "P1",
      },
      ctx,
    ),
  );

  // Needs Next Action Deliverable (0 delivery steps, 1 done prep/discovery step)
  graph = assertGraphMutation(
    createDeliverable(
      graph,
      {
        id: "sample_deliv_pendants",
        title: "Kitchen Island Pendant Lighting",
        description: "Installed pendant fixtures over the main kitchen island.",
        status: "planned",
        priority: "P1",
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(addInSpace(graph, "sample_deliv_pendants", "sample_space_kitchen"));
  graph = assertGraphMutation(
    addInBundle(graph, "sample_deliv_pendants", "sample_bundle_electrical"),
  );

  graph = assertGraphMutation(
    createTask(
      graph,
      {
        id: "sample_task_measure_island",
        title: "Measure island pendant drop height",
        execution_type: "discovery",
        status: "done",
        priority: "P2",
        scheduled_date: today,
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    addFulfills(graph, "sample_task_measure_island", "sample_deliv_pendants"),
  );

  // Active Deliverable with fulfilling task
  graph = assertGraphMutation(
    createDeliverable(
      graph,
      {
        id: "sample_deliv_vanity",
        title: "Primary Bath Vanity Upgrade",
        description: "New double-sink vanity cabinet installed and plumbed.",
        status: "planned",
        priority: "P2",
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(addInSpace(graph, "sample_deliv_vanity", "sample_space_bath"));
  graph = assertGraphMutation(
    addInBundle(graph, "sample_deliv_vanity", "sample_bundle_bath_fixtures"),
  );

  // Actionable Now tasks (scheduled today, upcoming in 7-day window, overdue, and further ahead)
  graph = assertGraphMutation(
    createTask(
      graph,
      {
        id: "sample_task_clear_pantry",
        title: "Clear pantry wall before electrical rough-in",
        execution_type: "diy",
        priority: "P0",
        ball_in_court: "me",
        scheduled_date: today,
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    addInSpace(graph, "sample_task_clear_pantry", "sample_space_kitchen"),
  );

  graph = assertGraphMutation(
    createTask(
      graph,
      {
        id: "sample_task_clean_gutters",
        title: "Clean backyard drainage channel",
        execution_type: "diy",
        priority: "P2",
        ball_in_court: "me",
        scheduled_date: addIsoDays(today, -1),
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    addInSpace(graph, "sample_task_clean_gutters", "sample_space_exterior"),
  );

  graph = assertGraphMutation(
    createTask(
      graph,
      {
        id: "sample_task_order_leds",
        title: "Order under-cabinet LED strips",
        execution_type: "purchase",
        priority: "P1",
        ball_in_court: "me",
        scheduled_date: addIsoDays(today, 2),
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(addInSpace(graph, "sample_task_order_leds", "sample_space_kitchen"));
  graph = assertGraphMutation(
    addInBundle(graph, "sample_task_order_leds", "sample_bundle_electrical"),
  );

  graph = assertGraphMutation(
    createTask(
      graph,
      {
        id: "sample_task_hvac_filter",
        title: "Replace hallway HVAC filter",
        execution_type: "diy",
        priority: "P3",
        ball_in_court: "me",
        scheduled_date: addIsoDays(today, 12),
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(addInSpace(graph, "sample_task_hvac_filter", "sample_space_main"));

  // Overdue Waiting task
  graph = assertGraphMutation(
    createTask(
      graph,
      {
        id: "sample_task_confirm_quote",
        title: "Confirm updated panel upgrade quote",
        execution_type: "outreach",
        priority: "P0",
        ball_in_court: "external",
        follow_up_date: addIsoDays(today, -2),
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    addInSpace(graph, "sample_task_confirm_quote", "sample_space_kitchen"),
  );
  graph = assertGraphMutation(
    addInBundle(graph, "sample_task_confirm_quote", "sample_bundle_electrical"),
  );

  // Blocked tasks (blocked by future gate with date clash & actionable task)
  graph = assertGraphMutation(
    createTask(
      graph,
      {
        id: "sample_task_backsplash",
        title: "Install kitchen backsplash tile",
        execution_type: "vendor",
        priority: "P1",
        ball_in_court: "me",
        scheduled_date: addIsoDays(today, 3),
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(addInSpace(graph, "sample_task_backsplash", "sample_space_kitchen"));
  graph = assertGraphMutation(
    addDependency(graph, "sample_task_backsplash", "sample_gate_inspection"),
  );
  graph = assertGraphMutation(
    addDependency(graph, "sample_task_backsplash", "sample_task_clear_pantry"),
  );

  graph = assertGraphMutation(
    createTask(
      graph,
      {
        id: "sample_task_install_vanity",
        title: "Install bathroom vanity cabinet",
        execution_type: "vendor",
        priority: "P2",
        ball_in_court: "me",
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(addInSpace(graph, "sample_task_install_vanity", "sample_space_bath"));
  graph = assertGraphMutation(
    addInBundle(graph, "sample_task_install_vanity", "sample_bundle_bath_fixtures"),
  );
  graph = assertGraphMutation(
    addFulfills(graph, "sample_task_install_vanity", "sample_deliv_vanity"),
  );
  graph = assertGraphMutation(
    addDependency(graph, "sample_task_install_vanity", "sample_task_clear_pantry"),
  );

  // Prerequisite Canceled — Review item
  graph = assertGraphMutation(
    createTask(
      graph,
      {
        id: "sample_task_old_gas_check",
        title: "Inspect legacy gas line pressure",
        execution_type: "outreach",
        priority: "P2",
        ball_in_court: "me",
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    createTask(
      graph,
      {
        id: "sample_task_induction_range",
        title: "Schedule induction range delivery",
        execution_type: "coordination",
        priority: "P1",
        ball_in_court: "me",
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    addInSpace(graph, "sample_task_induction_range", "sample_space_kitchen"),
  );
  graph = assertGraphMutation(
    addDependency(graph, "sample_task_induction_range", "sample_task_old_gas_check"),
  );
  graph = assertGraphMutation(
    transitionStatus(graph, "sample_task_old_gas_check", "canceled", ctx, today),
  );

  // Deferred conflict blocking an active task
  graph = assertGraphMutation(
    createTask(
      graph,
      {
        id: "sample_task_hardware_finish",
        title: "Finalize cabinet hardware finish",
        execution_type: "discovery",
        status: "deferred",
        priority: "P2",
        ball_in_court: "me",
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    addInSpace(graph, "sample_task_hardware_finish", "sample_space_kitchen"),
  );
  graph = assertGraphMutation(
    createTask(
      graph,
      {
        id: "sample_task_mount_doors",
        title: "Mount kitchen cabinet doors",
        execution_type: "diy",
        priority: "P1",
        ball_in_court: "me",
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(addInSpace(graph, "sample_task_mount_doors", "sample_space_kitchen"));
  graph = assertGraphMutation(
    addDependency(graph, "sample_task_mount_doors", "sample_task_hardware_finish"),
  );

  // Synthetic Fixtures & TARGETS links
  graph = assertGraphMutation(
    createFixture(
      graph,
      {
        id: "sample_fixture_fridge",
        title: "Fridge",
        kind: "appliance",
        space_id: "sample_space_kitchen",
        notes: "Counter-depth unit with water line shutoff behind lower trim.",
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    createFixture(
      graph,
      {
        id: "sample_fixture_vanity",
        title: "Double Vanity",
        kind: "plumbing_fixture",
        space_id: "sample_space_bath",
        notes: "Dual-basin vanity cabinet on east plumbing wall.",
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    createFixture(
      graph,
      {
        id: "sample_fixture_utility_sink",
        title: "Utility Sink",
        kind: "plumbing_fixture",
        space_id: "sample_space_main",
        notes: "Service basin along exterior utility corridor.",
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    createFixture(
      graph,
      {
        id: "sample_fixture_wardrobe",
        title: "Built-in Wardrobe",
        kind: "cabinetry",
        space_id: "sample_space_main",
        notes: "Full-height storage closet on upper landing.",
      },
      ctx,
    ),
  );

  graph = assertGraphMutation(
    createDeliverable(
      graph,
      {
        id: "sample_deliv_fridge_trim",
        title: "Fridge Cabinet Trim Kit",
        description: "Install flush side panels and water line shutoff access for the fridge.",
        status: "planned",
        priority: "P2",
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    addTargets(graph, "sample_deliv_fridge_trim", "sample_fixture_fridge"),
  );
  graph = assertGraphMutation(addTargets(graph, "sample_deliv_vanity", "sample_fixture_vanity"));

  // Unmapped open task (no IN_SPACE / no FULFILLS) so "Not on the map yet" is populated
  graph = assertGraphMutation(
    createTask(
      graph,
      {
        id: "sample_task_label_breaker_panel",
        title: "Label basement breaker panel circuits",
        execution_type: "diy",
        priority: "P2",
        ball_in_court: "me",
      },
      ctx,
    ),
  );

  // Synthetic 2-floor blueprint plans and regions
  const assets = getSampleBlueprintAssets();
  graph = assertGraphMutation(
    addFloorPlan(
      graph,
      {
        id: "sample_floor_ground",
        label: "Ground floor",
        order: 0,
        space_id: "sample_space_main",
        media: assets.ground.media,
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    addFloorPlan(
      graph,
      {
        id: "sample_floor_upper",
        label: "Upper floor",
        order: 1,
        media: assets.upper.media,
      },
      ctx,
    ),
  );

  // Ground floor rooms (confirmed, suggested, and needs_review)
  graph = assertGraphMutation(
    createRegion(
      graph,
      {
        id: "sample_region_kitchen",
        floor_id: "sample_floor_ground",
        kind: "room",
        label: "Kitchen",
        polygon: [
          [0.06, 0.08],
          [0.46, 0.08],
          [0.46, 0.54],
          [0.06, 0.54],
        ],
        bound_entity_id: "sample_space_kitchen",
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    createRegion(
      graph,
      {
        id: "sample_region_bath",
        floor_id: "sample_floor_ground",
        kind: "room",
        label: "Primary Bath",
        polygon: [
          [0.48, 0.08],
          [0.88, 0.08],
          [0.88, 0.54],
          [0.48, 0.54],
        ],
        bound_entity_id: "sample_space_bath",
      },
      ctx,
    ),
  );

  // Ground floor confirmed components
  graph = assertGraphMutation(
    createRegion(
      graph,
      {
        id: "sample_region_fridge",
        floor_id: "sample_floor_ground",
        kind: "component",
        label: "Fridge",
        polygon: [
          [0.08, 0.1],
          [0.18, 0.1],
          [0.18, 0.21],
          [0.08, 0.21],
        ],
        bound_entity_id: "sample_fixture_fridge",
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    createRegion(
      graph,
      {
        id: "sample_region_vanity",
        floor_id: "sample_floor_ground",
        kind: "component",
        label: "Double Vanity",
        polygon: [
          [0.54, 0.12],
          [0.72, 0.12],
          [0.72, 0.24],
          [0.54, 0.24],
        ],
        bound_entity_id: "sample_fixture_vanity",
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    createRegion(
      graph,
      {
        id: "sample_region_utility_sink",
        floor_id: "sample_floor_ground",
        kind: "component",
        label: "Utility Sink",
        polygon: [
          [0.89, 0.62],
          [0.96, 0.62],
          [0.96, 0.76],
          [0.89, 0.76],
        ],
        bound_entity_id: "sample_fixture_utility_sink",
      },
      ctx,
    ),
  );

  // Upper floor confirmed room & component
  graph = assertGraphMutation(
    createRegion(
      graph,
      {
        id: "sample_region_main_loft",
        floor_id: "sample_floor_upper",
        kind: "room",
        label: "Main Floor",
        polygon: [
          [0.08, 0.1],
          [0.52, 0.1],
          [0.52, 0.82],
          [0.08, 0.82],
        ],
        bound_entity_id: "sample_space_main",
      },
      ctx,
    ),
  );
  graph = assertGraphMutation(
    createRegion(
      graph,
      {
        id: "sample_region_wardrobe",
        floor_id: "sample_floor_upper",
        kind: "component",
        label: "Built-in Wardrobe",
        polygon: [
          [0.14, 0.2],
          [0.3, 0.2],
          [0.3, 0.38],
          [0.14, 0.38],
        ],
        bound_entity_id: "sample_fixture_wardrobe",
      },
      ctx,
    ),
  );

  // Detection-suggested & needs_review regions for review queue & banners
  graph = {
    ...graph,
    regions: [
      ...graph.regions,
      {
        id: "sample_region_patio",
        floor_id: "sample_floor_ground",
        kind: "room",
        label: "Backyard & Exterior",
        polygon: [
          [0.06, 0.58],
          [0.56, 0.58],
          [0.56, 0.9],
          [0.06, 0.9],
        ],
        status: "suggested",
        confidence: 0.72,
      },
      {
        id: "sample_region_porch",
        floor_id: "sample_floor_ground",
        kind: "room",
        label: "Utility Porch",
        polygon: [
          [0.58, 0.58],
          [0.86, 0.58],
          [0.86, 0.9],
          [0.58, 0.9],
        ],
        status: "confirmed",
        needs_review: true,
      },
      {
        id: "sample_region_hood",
        floor_id: "sample_floor_ground",
        kind: "component",
        label: "Range Hood",
        polygon: [
          [0.34, 0.1],
          [0.44, 0.1],
          [0.44, 0.2],
          [0.34, 0.2],
        ],
        status: "suggested",
        confidence: 0.68,
      },
      {
        id: "sample_region_guest_room",
        floor_id: "sample_floor_upper",
        kind: "room",
        label: "Guest Room",
        polygon: [
          [0.54, 0.1],
          [0.92, 0.1],
          [0.92, 0.82],
          [0.54, 0.82],
        ],
        status: "suggested",
        confidence: 0.74,
      },
    ],
  };

  return graph;
}

function resolveDefaultLocalStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readDemoFlag(storage?: Storage | null): DemoFlagRecord | null {
  const target = storage === undefined ? resolveDefaultLocalStorage() : storage;
  if (target === null) {
    return null;
  }
  try {
    const raw = target.getItem(DEMO_FLAG_STORAGE_KEY);
    if (raw === null) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const candidate = (parsed as Record<string, unknown>).revision;
    if (typeof candidate !== "number" || !Number.isSafeInteger(candidate) || candidate < 0) {
      return null;
    }
    return { revision: candidate };
  } catch {
    return null;
  }
}

export function writeDemoFlag(record: DemoFlagRecord | null, storage?: Storage | null): void {
  const target = storage === undefined ? resolveDefaultLocalStorage() : storage;
  if (target === null) {
    return;
  }
  try {
    if (record === null) {
      target.removeItem(DEMO_FLAG_STORAGE_KEY);
    } else {
      target.setItem(DEMO_FLAG_STORAGE_KEY, JSON.stringify({ revision: record.revision }));
    }
  } catch {
    // Ignore storage quota or restricted browsing errors
  }
}
