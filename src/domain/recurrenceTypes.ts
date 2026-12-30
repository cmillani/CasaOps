import type {
  CasaOpsGraph,
  CreateTaskInput,
  EntityId,
  ExecutionType,
  IsoDate,
  Priority,
  Task,
  TaskBallInCourt,
  TaskStatus,
} from "./types";

export type RecurrenceUnit = "day" | "week" | "month" | "year";

/** ISO weekday abbreviations in canonical Monday-first order. */
export type RecurrenceWeekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

export type RecurrenceRule =
  | {
      readonly mode: "after_completion";
      readonly interval: number;
      readonly unit: RecurrenceUnit;
    }
  | {
      readonly mode: "fixed_calendar";
      readonly interval: number;
      readonly unit: "day";
      readonly anchor_date: IsoDate;
    }
  | {
      readonly mode: "fixed_calendar";
      readonly interval: number;
      readonly unit: "week";
      readonly weekdays: readonly RecurrenceWeekday[];
      readonly anchor_date: IsoDate;
    }
  | {
      readonly mode: "fixed_calendar";
      readonly interval: number;
      readonly unit: "month";
      readonly day_of_month: number;
      readonly anchor_date: IsoDate;
    }
  | {
      readonly mode: "fixed_calendar";
      readonly interval: number;
      readonly unit: "year";
      readonly month: number;
      readonly day_of_month: number;
      readonly anchor_date: IsoDate;
    };

export type RecurrenceRuleDraft =
  | {
      readonly mode: "after_completion";
      readonly interval: number;
      readonly unit: RecurrenceUnit;
    }
  | {
      readonly mode: "fixed_calendar";
      readonly interval: number;
      readonly unit: "day";
      readonly anchor_date?: IsoDate;
    }
  | {
      readonly mode: "fixed_calendar";
      readonly interval: number;
      readonly unit: "week";
      readonly weekdays: readonly RecurrenceWeekday[];
      readonly anchor_date?: IsoDate;
    }
  | {
      readonly mode: "fixed_calendar";
      readonly interval: number;
      readonly unit: "month";
      readonly day_of_month: number;
      readonly anchor_date?: IsoDate;
    }
  | {
      readonly mode: "fixed_calendar";
      readonly interval: number;
      readonly unit: "year";
      readonly month: number;
      readonly day_of_month: number;
      readonly anchor_date?: IsoDate;
    };

export interface NextRecurrenceInput {
  readonly scheduled_date: IsoDate | null;
  readonly action_date: IsoDate;
  readonly action: "complete" | "skip";
}

export type RecurringUrgency =
  "needs_schedule" | "overdue" | "due_today" | "coming_up" | "far_future";

export type RoutinesSortMode = "next_due" | "recently_done";

export interface RoutinesFilters {
  readonly query?: string;
  readonly space_id?: EntityId | null;
  readonly fixture_id?: EntityId | null;
  readonly bundle_id?: EntityId | null;
  readonly contact_id?: EntityId | null;
  readonly schedule_type?: "all" | "after_completion" | "fixed_calendar";
  readonly sort?: RoutinesSortMode;
  readonly include_retired?: boolean;
}

export interface RoutineRow {
  readonly task_id: EntityId;
  readonly title: string;
  readonly status: TaskStatus;
  readonly priority: Priority;
  readonly execution_type: ExecutionType | null;
  readonly ball_in_court: TaskBallInCourt;
  readonly recurrence: RecurrenceRule;
  readonly schedule_summary: string;
  readonly scheduled_date: IsoDate | null;
  readonly follow_up_date: IsoDate | null;
  readonly is_follow_up_overdue: boolean;
  readonly is_blocked: boolean;
  readonly primary_blocker_title: string | null;
  readonly primary_blocker_id: EntityId | null;
  readonly resolved_prerequisite_titles: readonly string[];
  readonly recurring_urgency: RecurringUrgency | null;
  readonly days_until_due: number | null;
  readonly last_completed_on: IsoDate | null;
  readonly occurrence_completion_count: number;
  readonly space_ids: readonly EntityId[];
  readonly fixture_ids: readonly EntityId[];
  readonly bundle_ids: readonly EntityId[];
  readonly contact_ids: readonly EntityId[];
}

export interface RoutinesViewModel {
  readonly today: IsoDate;
  readonly due_and_needs_schedule: readonly RoutineRow[];
  readonly coming_up: readonly RoutineRow[];
  readonly waiting_on_renovation: readonly RoutineRow[];
  readonly paused: readonly RoutineRow[];
  readonly retired: readonly RoutineRow[];
  readonly total_unfiltered_count: number;
  readonly total_unfiltered_active_count: number;
}

export interface CompleteRecurringOccurrenceOptions {
  readonly today: IsoDate;
  readonly completed_on?: IsoDate;
  readonly note?: string;
}

export interface SkipRecurringOccurrenceOptions {
  readonly today: IsoDate;
  readonly note?: string;
}

export interface RecurringCycleOutput {
  readonly graph: CasaOpsGraph;
  readonly task: Task;
  readonly action_date: IsoDate;
  readonly previous_scheduled_date: IsoDate | null;
  readonly next_scheduled_date: IsoDate;
  readonly timeline_entry_id: EntityId;
}

export interface CreateRecurringWithInitialCompletionInput extends CreateTaskInput {
  readonly recurrence: RecurrenceRule;
  readonly today: IsoDate;
  readonly completed_on?: IsoDate;
  readonly completion_note?: string;
  readonly space_ids?: readonly EntityId[];
  readonly fixture_ids?: readonly EntityId[];
  readonly bundle_ids?: readonly EntityId[];
  readonly contact_ids?: readonly EntityId[];
  readonly depends_on_ids?: readonly EntityId[];
}

export interface RevertOccurrenceOutput {
  readonly graph: CasaOpsGraph;
  readonly task: Task;
  readonly removed_entry_id: EntityId;
  readonly restored_scheduled_date: boolean;
}
