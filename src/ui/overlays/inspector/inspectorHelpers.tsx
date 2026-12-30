import { Mail, MessageCircle, Phone } from "lucide-react";
import type React from "react";
import {
  type BundleContactRole,
  type BundleKind,
  type CasaOpsGraph,
  type Contact,
  type DerivedGraphState,
  type EntityId,
  type ExecutionType,
  type GateBallInCourt,
  getEntityTitle,
  type Priority,
} from "../../../domain";
import { buildContactChannels } from "../../format/contacts";
import { describeBlockingReasons } from "../../format/labels";
import styles from "../EntityInspectionDrawer.module.css";

export interface TextDraftState {
  readonly baseline: string;
  readonly draft: string;
}

export interface ContactDraftValues {
  readonly role_or_trade: string;
  readonly phone: string;
  readonly email: string;
  readonly notes: string;
}

export interface ContactDraftState {
  readonly baseline: ContactDraftValues;
  readonly draft: ContactDraftValues;
}

export type ContactWorkBucket =
  "overdue" | "waiting" | "my_turn" | "locked_gates" | "blocked_paused";

export interface ContactRowHoldState {
  readonly sourceBucket: ContactWorkBucket;
  readonly expectedBallInCourt: GateBallInCourt;
}

export interface ContactWorkItem {
  readonly id: EntityId;
  readonly entityType: "task" | "gate";
  readonly title: string;
  readonly ballInCourt: GateBallInCourt;
  readonly followUpDate: string | null;
  readonly viaBundleTitle: string | null;
  readonly blockerSummary: string | null;
  readonly isPaused: boolean;
  readonly unlockDate: string | null;
  readonly holdsCount: number;
  readonly naturalBucket: ContactWorkBucket;
}

export type EntityChipRenderer = (
  targetId: EntityId,
  extraBadge?: string,
  keyPrefix?: string,
  onUnlink?: () => void,
) => React.JSX.Element;

export const CONTACT_ROW_HOLD_MS = 4000;

export const CONTACT_BUCKET_LABELS: Record<ContactWorkBucket, string> = {
  overdue: "Overdue",
  waiting: "Waiting on Them",
  my_turn: "My Turn",
  locked_gates: "Locked Gates",
  blocked_paused: "Blocked & Paused",
};

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export function formatMonthDay(isoDate: string): string {
  const parts = isoDate.split("-");
  const monthIndex = Number(parts[1]) - 1;
  const day = Number(parts[2]);
  const monthName = SHORT_MONTHS[monthIndex];
  if (monthName === undefined || !Number.isFinite(day)) {
    return isoDate;
  }
  return `${monthName} ${day}`;
}

export function getTaskCompleteDisabledReason(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  taskId: EntityId,
): string | null {
  const task = graph.tasks[taskId];
  const derivedTask = derived.tasks[taskId];
  if (task === undefined || derivedTask === undefined) {
    return null;
  }
  if (task.status === "deferred") {
    return "Paused (deferred) — resume first";
  }
  const reasons: string[] = [];
  if (derivedTask.is_blocked) {
    reasons.push(describeBlockingReasons(derivedTask.blocking_reasons, 0));
  }
  if (derivedTask.is_effectively_deferred) {
    const causes = derivedTask.deferred_via_ids
      .map((id) => getEntityTitle(graph, id) ?? id)
      .join(", ");
    reasons.push(`Paused via ${causes}`);
  }
  const activeOpenChildCount = Math.max(
    0,
    derivedTask.unresolved_child_count - derivedTask.deferred_child_ids.length,
  );
  if (activeOpenChildCount > 0) {
    reasons.push(
      `${activeOpenChildCount} open ${activeOpenChildCount === 1 ? "subtask" : "subtasks"}`,
    );
  }
  if (derivedTask.deferred_child_ids.length > 0) {
    reasons.push(
      `${derivedTask.deferred_child_ids.length} paused ${derivedTask.deferred_child_ids.length === 1 ? "subtask" : "subtasks"}`,
    );
  }
  return reasons.length > 0 ? reasons.join(" · ") : null;
}

export const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const PRIORITIES: readonly Priority[] = ["P0", "P1", "P2", "P3"];

export const EXECUTION_TYPES: readonly ExecutionType[] = [
  "diy",
  "outreach",
  "purchase",
  "vendor",
  "coordination",
  "discovery",
];

export const BUNDLE_KINDS: readonly BundleKind[] = [
  "vendor_quote",
  "work_window",
  "purchase_batch",
];

export const BUNDLE_ROLES: readonly BundleContactRole[] = ["selected", "candidate", "rejected"];

export const PRIORITY_RANK: Record<Priority, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };

export function priorityClassName(priority: Priority): string {
  switch (priority) {
    case "P0":
      return styles.priorityP0 ?? "";
    case "P1":
      return styles.priorityP1 ?? "";
    case "P2":
      return styles.priorityP2 ?? "";
    case "P3":
      return styles.priorityP3 ?? "";
  }
}

export function resolveRootDeferredIds(
  derived: DerivedGraphState,
  candidateIds: readonly EntityId[],
): EntityId[] {
  const roots = new Set<EntityId>();
  for (const id of candidateIds) {
    const taskState = derived.tasks[id];
    if (taskState !== undefined && taskState.deferred_via_ids.length > 0) {
      for (const viaId of taskState.deferred_via_ids) {
        roots.add(viaId);
      }
    } else {
      roots.add(id);
    }
  }
  return Array.from(roots);
}

export function diffIsoDays(laterIso: string, earlierIso: string): number {
  const diffMs = Date.parse(`${laterIso}T00:00:00Z`) - Date.parse(`${earlierIso}T00:00:00Z`);
  if (Number.isNaN(diffMs)) return 0;
  return Math.max(0, Math.round(diffMs / 86_400_000));
}

export function isContactDraftDifferent(a: ContactDraftValues, b: ContactDraftValues): boolean {
  return (
    a.role_or_trade !== b.role_or_trade ||
    a.phone !== b.phone ||
    a.email !== b.email ||
    a.notes !== b.notes
  );
}

export function ContactChannelButtons({
  contact,
}: {
  readonly contact: Contact;
}): React.JSX.Element {
  const channels = buildContactChannels(contact);
  if (channels.whatsappHref === null && channels.telHref === null && channels.mailtoHref === null) {
    return <span className={styles.mutedText}>No phone or email saved</span>;
  }
  return (
    <div className={styles.channelRow}>
      {channels.whatsappHref !== null && (
        <a
          href={channels.whatsappHref}
          target="_blank"
          rel="noopener noreferrer"
          className={styles.channelLink}
        >
          <MessageCircle size={14} aria-hidden="true" />
          <span>WhatsApp</span>
        </a>
      )}
      {channels.telHref !== null && (
        <a href={channels.telHref} className={styles.channelLink}>
          <Phone size={14} aria-hidden="true" />
          <span>Call</span>
        </a>
      )}
      {channels.mailtoHref !== null && (
        <a href={channels.mailtoHref} className={styles.channelLink}>
          <Mail size={14} aria-hidden="true" />
          <span>Email</span>
        </a>
      )}
    </div>
  );
}
