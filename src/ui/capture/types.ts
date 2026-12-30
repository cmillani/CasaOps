import type {
  EntityId,
  ExecutionType,
  GateBallInCourt,
  IsoDate,
  Priority,
  RecurrenceRule,
} from "../../domain";

export type CaptureEntityType = "task" | "deliverable" | "gate" | "contact";

export type CaptureSourceView =
  | "focus_do_now"
  | "focus_waiting"
  | "focus_blocked"
  | "focus_calendar"
  | "focus_routines"
  | "space_detail"
  | "deliverable_detail"
  | "gate_detail"
  | "task_detail"
  | "bundle_detail"
  | "contact_detail"
  | "blueprint_map"
  | "other";

export interface CaptureContext {
  readonly initialEntityType?: CaptureEntityType;
  readonly defaultBallInCourt?: GateBallInCourt;
  readonly initialScheduledDate?: IsoDate | null;
  readonly initialTitle?: string;
  readonly initialRecurrence?: RecurrenceRule | null;
  readonly initialExecutionType?: ExecutionType | null;
  readonly initialPriority?: Priority;
  readonly fulfillsDeliverableId?: EntityId;
  readonly advancesGateId?: EntityId;
  readonly parentTaskId?: EntityId;
  readonly sourceTaskId?: EntityId;
  readonly parentGateId?: EntityId;
  readonly spaceId?: EntityId;
  readonly fixtureId?: EntityId;
  readonly fixtureIds?: readonly EntityId[];
  readonly bundleId?: EntityId;
  readonly contactId?: EntityId;
  readonly sourceView?: CaptureSourceView;
  readonly onSaved?: (createdId: EntityId, entityType: CaptureEntityType) => void;
}

export interface PendingContactDraft {
  readonly tempId: string;
  readonly name: string;
  readonly role_or_trade: string;
  readonly phone: string;
  readonly email: string;
  readonly notes: string;
}
