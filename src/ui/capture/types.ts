import type { EntityId, GateBallInCourt, IsoDate } from "../../domain";

export type CaptureEntityType = "task" | "deliverable" | "gate" | "contact";

export const CAPTURE_ENTITY_TABS: readonly {
  readonly id: CaptureEntityType;
  readonly label: string;
  readonly hint: string;
}[] = [
  { id: "task", label: "Task", hint: "A concrete action to do, buy, ask, or research" },
  {
    id: "deliverable",
    label: "Deliverable",
    hint: "A physical outcome or installation to exist in the house",
  },
  {
    id: "gate",
    label: "Gate",
    hint: "An external blocker, approval, or future calendar unlock date",
  },
  { id: "contact", label: "Contact", hint: "A vendor, contractor, utility provider, or helper" },
];

export type CaptureSourceView =
  | "focus_do_now"
  | "focus_waiting"
  | "focus_blocked"
  | "focus_calendar"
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
  readonly fulfillsDeliverableId?: EntityId;
  readonly advancesGateId?: EntityId;
  readonly parentTaskId?: EntityId;
  readonly sourceTaskId?: EntityId;
  readonly parentGateId?: EntityId;
  readonly spaceId?: EntityId;
  readonly fixtureId?: EntityId;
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

export type PendingDismissIntent =
  | { readonly kind: "close" }
  | { readonly kind: "open_entity"; readonly entityId: EntityId; readonly label: string };

export interface SavedInlineBanner {
  readonly createdId: EntityId;
  readonly createdTitle: string;
  readonly singleNewContactId: EntityId | null;
  readonly singleNewContactName: string | null;
}
