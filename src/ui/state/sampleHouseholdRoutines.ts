import {
  addDependency,
  addInBundle,
  addInSpace,
  addIsoDays,
  addReferenceSpec,
  addTargets,
  type CasaOpsGraph,
  createTask,
  type IsoDate,
  type IsoTimestamp,
  type MutationContext,
  type RecurrenceWeekday,
  type Result,
} from "../../domain";

const UTC_WEEKDAYS: readonly RecurrenceWeekday[] = [
  "sun",
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
];

function assertRoutineMutation<T extends { readonly graph: CasaOpsGraph }>(
  result: Result<T, { readonly message: string }>,
): CasaOpsGraph {
  if (!result.ok) {
    throw new Error(`Sample household routine build failed: ${result.error.message}`);
  }
  return result.value.graph;
}

function getIsoWeekday(date: IsoDate): RecurrenceWeekday {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const utcDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return UTC_WEEKDAYS[utcDay] ?? "mon";
}

/**
 * Appends the 5 synthetic recurring maintenance routines (§5) onto the Sample Household graph:
 * 1. Overdue `after_completion` routine targeting the Kitchen Fridge fixture with >= 2 history logs.
 * 2. Within-7-day `fixed_calendar` weekly routine linked to Kitchen & Electrical bundle.
 * 3. Far-future (> 7d) `fixed_calendar` yearly routine (out of Do Now, visible in Routines & Calendar).
 * 4. Recurring routine blocked by an open renovation Deliverable with `scheduled_date: null`.
 * 5. Paused (`deferred`) routine carrying a past preserved `scheduled_date`.
 */
export function appendSampleHouseholdRoutines(
  baseGraph: CasaOpsGraph,
  today: IsoDate,
  now: IsoTimestamp,
  ctx: MutationContext,
): CasaOpsGraph {
  let graph = baseGraph;

  // 1. Overdue after_completion routine targeting Fridge fixture with >= 2 historical completions
  const overdueDueDate = addIsoDays(today, -3);
  const firstCompletedOn = addIsoDays(today, -368);
  const secondCompletedOn = addIsoDays(today, -186);

  graph = assertRoutineMutation(
    createTask(
      graph,
      {
        id: "sample_task_routine_fridge_filter",
        title: "Replace Fridge Water Filter",
        description: "Swap inline water cartridge and flush two pitchers before drinking.",
        execution_type: "diy",
        priority: "P1",
        ball_in_court: "me",
        scheduled_date: overdueDueDate,
        recurrence: { mode: "after_completion", interval: 6, unit: "month" },
      },
      ctx,
    ),
  );
  graph = assertRoutineMutation(
    addTargets(graph, "sample_task_routine_fridge_filter", "sample_fixture_fridge"),
  );
  graph = assertRoutineMutation(
    addReferenceSpec(
      graph,
      {
        id: "sample_spec_fridge_filter",
        entity_id: "sample_task_routine_fridge_filter",
        kind: "note",
        label: "Filter cartridge",
        value: "Synthetic-MWF-01",
      },
      ctx,
    ),
  );
  graph = {
    ...graph,
    timeline: [
      ...graph.timeline,
      {
        id: "sample_tl_fridge_occ_1",
        entity_id: "sample_task_routine_fridge_filter",
        kind: "system",
        created_at: `${firstCompletedOn}T10:00:00.000Z`,
        event: {
          type: "occurrence_completed",
          completed_on: firstCompletedOn,
          previous_scheduled_date: firstCompletedOn,
          next_scheduled_date: secondCompletedOn,
          note: "Initial cartridge swap after move-in",
        },
      },
      {
        id: "sample_tl_fridge_occ_2",
        entity_id: "sample_task_routine_fridge_filter",
        kind: "system",
        created_at: `${secondCompletedOn}T10:00:00.000Z`,
        event: {
          type: "occurrence_completed",
          completed_on: secondCompletedOn,
          previous_scheduled_date: secondCompletedOn,
          next_scheduled_date: overdueDueDate,
          note: "Replaced cartridge and flushed line",
        },
      },
    ],
  };

  // 2. Within-7-day fixed_calendar weekly routine linked to a Space and a Bundle
  const weeklyDate = addIsoDays(today, 2);
  const weeklyWeekday = getIsoWeekday(weeklyDate);
  graph = assertRoutineMutation(
    createTask(
      graph,
      {
        id: "sample_task_routine_gfci_test",
        title: "Test Kitchen GFCI Outlets",
        description: "Press test and reset on countertop GFCI receptacles.",
        execution_type: "diy",
        priority: "P2",
        ball_in_court: "me",
        scheduled_date: weeklyDate,
        recurrence: {
          mode: "fixed_calendar",
          interval: 1,
          unit: "week",
          weekdays: [weeklyWeekday],
          anchor_date: weeklyDate,
        },
      },
      ctx,
    ),
  );
  graph = assertRoutineMutation(
    addInSpace(graph, "sample_task_routine_gfci_test", "sample_space_kitchen"),
  );
  graph = assertRoutineMutation(
    addInBundle(graph, "sample_task_routine_gfci_test", "sample_bundle_electrical"),
  );

  // 3. Far-future (> 7d) fixed_calendar yearly routine (out of Do Now, in Routines & Calendar)
  const yearlyDate = addIsoDays(today, 45);
  const yearlyMonth = Number(yearlyDate.slice(5, 7));
  const yearlyDay = Number(yearlyDate.slice(8, 10));
  graph = assertRoutineMutation(
    createTask(
      graph,
      {
        id: "sample_task_routine_drainage_flush",
        title: "Flush Exterior Drainage Line",
        description: "Clear annual leaf buildup from backyard trench drain.",
        execution_type: "diy",
        priority: "P3",
        ball_in_court: "me",
        scheduled_date: yearlyDate,
        recurrence: {
          mode: "fixed_calendar",
          interval: 1,
          unit: "year",
          month: yearlyMonth,
          day_of_month: yearlyDay,
          anchor_date: yearlyDate,
        },
      },
      ctx,
    ),
  );
  graph = assertRoutineMutation(
    addInSpace(graph, "sample_task_routine_drainage_flush", "sample_space_exterior"),
  );

  // 4. Recurring routine blocked via DEPENDS_ON an open renovation Deliverable (scheduled_date: null)
  graph = assertRoutineMutation(
    createTask(
      graph,
      {
        id: "sample_task_routine_reseal_vanity",
        title: "Inspect Double Vanity Caulking",
        description: "Check silicone perimeter around new double-basin vanity top.",
        execution_type: "diy",
        priority: "P2",
        ball_in_court: "me",
        scheduled_date: null,
        recurrence: { mode: "after_completion", interval: 1, unit: "year" },
      },
      ctx,
    ),
  );
  graph = assertRoutineMutation(
    addTargets(graph, "sample_task_routine_reseal_vanity", "sample_fixture_vanity"),
  );
  graph = assertRoutineMutation(
    addDependency(graph, "sample_task_routine_reseal_vanity", "sample_deliv_vanity"),
  );

  // 5. Paused (deferred) routine with a past preserved scheduled_date
  graph = assertRoutineMutation(
    createTask(
      graph,
      {
        id: "sample_task_routine_patio_wash",
        title: "Wash Backyard Patio Pavers",
        description: "Seasonal rinse of patio pavers after winter weather.",
        execution_type: "diy",
        status: "deferred",
        priority: "P3",
        ball_in_court: "me",
        scheduled_date: addIsoDays(today, -14),
        recurrence: { mode: "after_completion", interval: 3, unit: "month" },
      },
      ctx,
    ),
  );
  graph = assertRoutineMutation(
    addInSpace(graph, "sample_task_routine_patio_wash", "sample_space_exterior"),
  );

  void now;
  return graph;
}
