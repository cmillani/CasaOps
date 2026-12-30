import type React from "react";
import {
  type CasaOpsGraph,
  checkCandidateEdge,
  compareIds,
  compareStringsDeterministic,
  type EntityId,
  getEntityTitle,
  getOwnRecordValue,
  isResolvedDeliverable,
  isResolvedGate,
  isResolvedTask,
} from "../../domain";
import type { PrecedenceCandidateOption } from "../precedence/PrecedenceCandidatePicker";
import type { CaptureContext } from "../state/context";
import { type CaptureDraft, makeInheritedKey } from "./quickCaptureLogic";

import type { CaptureEntityType } from "./types";

export type ActiveLayer5Picker = "contact" | "space" | "fixture" | "bundle" | "blocked_by" | null;
export type ActiveInlinePopover = "priority" | "type" | "scheduled" | "repeat" | null;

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

export function buildCaptureFixtureOptions(graph: CasaOpsGraph) {
  return Object.values(graph.fixtures)
    .map((fixture) => ({
      id: fixture.id,
      title: fixture.title,
      spaceTitle: getOwnRecordValue(graph.spaces, fixture.space_id)?.title ?? null,
    }))
    .sort((a, b) => compareStringsDeterministic(a.title, b.title) || compareIds(a.id, b.id));
}

export interface CaptureContextChip {
  readonly key: string;
  readonly label: string;
  readonly removable?: boolean;
  readonly onRemove: () => void;
}

function getCaptureEntityStatusLabel(
  graph: CasaOpsGraph,
  entityType: "gate" | "deliverable" | "task",
  id: EntityId,
): string {
  if (entityType === "gate") {
    const gate = getOwnRecordValue(graph.gates, id);
    return gate?.status === "unlocked" ? "Unlocked" : "Locked";
  }
  if (entityType === "deliverable") {
    const deliv = getOwnRecordValue(graph.deliverables, id);
    switch (deliv?.status) {
      case "done":
        return "Done";
      case "in_progress":
        return "In Progress";
      case "deferred":
        return "Paused";
      case "canceled":
        return "Canceled";
      default:
        return "Planned";
    }
  }
  const task = getOwnRecordValue(graph.tasks, id);
  switch (task?.status) {
    case "done":
      return "Done";
    case "in_progress":
      return "In Progress";
    case "deferred":
      return "Paused";
    case "canceled":
      return "Canceled";
    default:
      return "To Do";
  }
}

export function getResolvedParentWarning(graph: CasaOpsGraph, draft: CaptureDraft): string | null {
  if (draft.entityType === "task") {
    if (draft.fulfillsDeliverableId !== null) {
      const deliv = getOwnRecordValue(graph.deliverables, draft.fulfillsDeliverableId);
      if (deliv !== undefined && deliv.status === "done") {
        return `"${deliv.title}" is already marked Done — unlink it or reopen "${deliv.title}" first.`;
      }
    }
    if (draft.parentTaskId !== null) {
      const parentTask = getOwnRecordValue(graph.tasks, draft.parentTaskId);
      if (parentTask !== undefined && parentTask.status === "done") {
        return `"${parentTask.title}" is already marked Done — unlink it or reopen "${parentTask.title}" first.`;
      }
    }
  }
  if (draft.entityType === "gate" && draft.parentGateId !== null) {
    const parentGate = getOwnRecordValue(graph.gates, draft.parentGateId);
    if (parentGate !== undefined && parentGate.status === "unlocked") {
      return `"${parentGate.title}" is already marked Unlocked — unlink it or reopen "${parentGate.title}" first.`;
    }
  }
  return null;
}

export function buildBlockedByOptions(
  graph: CasaOpsGraph,
  previewGraph: CasaOpsGraph,
  draftEntityId: EntityId,
  blockedByIds: readonly EntityId[],
): readonly PrecedenceCandidateOption[] {
  const options: PrecedenceCandidateOption[] = [];

  for (const gate of Object.values(graph.gates)) {
    options.push({
      id: gate.id,
      entityType: "gate",
      title: gate.title,
      statusLabel: getCaptureEntityStatusLabel(graph, "gate", gate.id),
      isResolved: isResolvedGate(gate),
      badgeText: "Gate",
      check: checkCandidateEdge(previewGraph, {
        type: "depends_on",
        from_id: draftEntityId,
        to_id: gate.id,
      }),
      isSelected: blockedByIds.includes(gate.id),
    });
  }

  for (const deliverable of Object.values(graph.deliverables)) {
    options.push({
      id: deliverable.id,
      entityType: "deliverable",
      title: deliverable.title,
      statusLabel: getCaptureEntityStatusLabel(graph, "deliverable", deliverable.id),
      isResolved: isResolvedDeliverable(deliverable),
      badgeText: "Deliverable",
      check: checkCandidateEdge(previewGraph, {
        type: "depends_on",
        from_id: draftEntityId,
        to_id: deliverable.id,
      }),
      isSelected: blockedByIds.includes(deliverable.id),
    });
  }

  for (const task of Object.values(graph.tasks)) {
    options.push({
      id: task.id,
      entityType: "task",
      title: task.title,
      statusLabel: getCaptureEntityStatusLabel(graph, "task", task.id),
      isResolved: isResolvedTask(task),
      badgeText: "Task",
      check: checkCandidateEdge(previewGraph, {
        type: "depends_on",
        from_id: draftEntityId,
        to_id: task.id,
      }),
      isSelected: blockedByIds.includes(task.id),
    });
  }

  options.sort((a, b) => {
    const cmp = compareStringsDeterministic(a.title, b.title);
    return cmp !== 0 ? cmp : compareIds(a.id, b.id);
  });
  return options;
}

export function buildCaptureContextChips(
  graph: CasaOpsGraph,
  draft: CaptureDraft,
  captureContext: CaptureContext,
  setDraft: React.Dispatch<React.SetStateAction<CaptureDraft>>,
): readonly CaptureContextChip[] {
  const chips: CaptureContextChip[] = [];

  if (draft.entityType === "task" || draft.entityType === "deliverable") {
    for (const spaceId of draft.spaceIds) {
      const title = getEntityTitle(graph, spaceId);
      if (title === null) continue;
      chips.push({
        key: `space:${spaceId}`,
        label: `Location: ${title}`,
        onRemove: () => {
          setDraft((prev) => ({
            ...prev,
            spaceIds: prev.spaceIds.filter((id) => id !== spaceId),
            removedInheritedKeys:
              captureContext.spaceId === spaceId
                ? [...prev.removedInheritedKeys, makeInheritedKey("space", spaceId)]
                : prev.removedInheritedKeys,
          }));
        },
      });
    }

    for (const bundleId of draft.bundleIds) {
      const title = getEntityTitle(graph, bundleId);
      if (title === null) continue;
      chips.push({
        key: `bundle:${bundleId}`,
        label: `Bundle: ${title}`,
        onRemove: () => {
          setDraft((prev) => ({
            ...prev,
            bundleIds: prev.bundleIds.filter((id) => id !== bundleId),
            removedInheritedKeys:
              captureContext.bundleId === bundleId
                ? [...prev.removedInheritedKeys, makeInheritedKey("bundle", bundleId)]
                : prev.removedInheritedKeys,
          }));
        },
      });
    }
  }

  if (draft.entityType === "task") {
    if (draft.fulfillsDeliverableId === null) {
      const inheritedFixtureSpaceIds = new Set<EntityId>();
      for (const fixtureId of draft.fixtureIds) {
        const fixture = getOwnRecordValue(graph.fixtures, fixtureId);
        if (fixture === undefined) continue;
        const spaceTitle = getOwnRecordValue(graph.spaces, fixture.space_id)?.title ?? null;
        const displayLabel =
          spaceTitle !== null
            ? `Fixture: ${fixture.title} · ${spaceTitle}`
            : `Fixture: ${fixture.title}`;
        chips.push({
          key: `fixture:${fixtureId}`,
          label: displayLabel,
          onRemove: () => {
            setDraft((prev) => ({
              ...prev,
              fixtureIds: prev.fixtureIds.filter((id) => id !== fixtureId),
              removedInheritedKeys: captureContext.fixtureIds?.includes(fixtureId)
                ? [...prev.removedInheritedKeys, makeInheritedKey("fixture", fixtureId)]
                : prev.removedInheritedKeys,
            }));
          },
        });
        if (!draft.spaceIds.includes(fixture.space_id)) {
          inheritedFixtureSpaceIds.add(fixture.space_id);
        }
      }
      for (const inheritedSpaceId of inheritedFixtureSpaceIds) {
        const spaceTitle = getOwnRecordValue(graph.spaces, inheritedSpaceId)?.title;
        if (spaceTitle === undefined) continue;
        chips.push({
          key: `fixture-room:${inheritedSpaceId}`,
          label: `Room: ${spaceTitle} (via fixture)`,
          removable: false,
          onRemove: () => undefined,
        });
      }
    }

    if (draft.recurrence === null && draft.fulfillsDeliverableId !== null) {
      const delivId = draft.fulfillsDeliverableId;
      const title = getEntityTitle(graph, delivId);
      if (title !== null) {
        chips.push({
          key: `fulfills:${delivId}`,
          label: `Delivers: ${title}`,
          onRemove: () => {
            setDraft((prev) => ({
              ...prev,
              fulfillsDeliverableId: null,
              removedInheritedKeys:
                captureContext.fulfillsDeliverableId === delivId
                  ? [...prev.removedInheritedKeys, makeInheritedKey("fulfills", delivId)]
                  : prev.removedInheritedKeys,
            }));
          },
        });
      }
    }

    if (draft.recurrence === null && draft.prerequisiteForDeliverableId !== null) {
      const delivId = draft.prerequisiteForDeliverableId;
      const title = getEntityTitle(graph, delivId);
      if (title !== null) {
        chips.push({
          key: `prereq:${delivId}`,
          label: `Prerequisite for: ${title}`,
          onRemove: () => {
            setDraft((prev) => ({
              ...prev,
              prerequisiteForDeliverableId: null,
              removedInheritedKeys:
                captureContext.fulfillsDeliverableId === delivId
                  ? [...prev.removedInheritedKeys, makeInheritedKey("fulfills", delivId)]
                  : prev.removedInheritedKeys,
            }));
          },
        });
      }
    }

    if (draft.recurrence === null && draft.advancesGateId !== null) {
      const gateId = draft.advancesGateId;
      const title = getEntityTitle(graph, gateId);
      if (title !== null) {
        chips.push({
          key: `advances:${gateId}`,
          label: `Pushes: ${title}`,
          onRemove: () => {
            setDraft((prev) => ({
              ...prev,
              advancesGateId: null,
              removedInheritedKeys:
                captureContext.advancesGateId === gateId
                  ? [...prev.removedInheritedKeys, makeInheritedKey("advances", gateId)]
                  : prev.removedInheritedKeys,
            }));
          },
        });
      }
    }

    if (draft.recurrence === null && draft.parentTaskId !== null) {
      const parentId = draft.parentTaskId;
      const title = getEntityTitle(graph, parentId);
      if (title !== null) {
        chips.push({
          key: `parentTask:${parentId}`,
          label: `Part of: ${title}`,
          onRemove: () => {
            setDraft((prev) => ({
              ...prev,
              parentTaskId: null,
              removedInheritedKeys:
                captureContext.parentTaskId === parentId
                  ? [...prev.removedInheritedKeys, makeInheritedKey("parentTask", parentId)]
                  : prev.removedInheritedKeys,
            }));
          },
        });
      }
    }
  }

  if (draft.entityType === "gate" && draft.parentGateId !== null) {
    const parentId = draft.parentGateId;
    const title = getEntityTitle(graph, parentId);
    if (title !== null) {
      chips.push({
        key: `parentGate:${parentId}`,
        label: `Part of: ${title}`,
        onRemove: () => {
          setDraft((prev) => ({
            ...prev,
            parentGateId: null,
            removedInheritedKeys:
              captureContext.parentGateId === parentId
                ? [...prev.removedInheritedKeys, makeInheritedKey("parentGate", parentId)]
                : prev.removedInheritedKeys,
          }));
        },
      });
    }
  }

  if (draft.entityType === "task" || draft.entityType === "gate") {
    for (const contactId of draft.contactIds) {
      const name = getEntityTitle(graph, contactId);
      if (name === null) continue;
      chips.push({
        key: `contact:${contactId}`,
        label: `Contact: ${name}`,
        onRemove: () => {
          setDraft((prev) => ({
            ...prev,
            contactIds: prev.contactIds.filter((id) => id !== contactId),
            removedInheritedKeys:
              captureContext.contactId === contactId
                ? [...prev.removedInheritedKeys, makeInheritedKey("contact", contactId)]
                : prev.removedInheritedKeys,
          }));
        },
      });
    }
  }

  if (draft.entityType === "contact") {
    if (draft.sourceTaskId !== null) {
      const taskId = draft.sourceTaskId;
      const title = getEntityTitle(graph, taskId);
      if (title !== null) {
        chips.push({
          key: `sourceTask:${taskId}`,
          label: `Linked to: ${title}`,
          onRemove: () => {
            setDraft((prev) => ({
              ...prev,
              sourceTaskId: null,
              removedInheritedKeys: [
                ...prev.removedInheritedKeys,
                makeInheritedKey("sourceTask", taskId),
              ],
            }));
          },
        });
      }
    }

    const gateTargetId = draft.advancesGateId ?? draft.parentGateId;
    if (gateTargetId !== null) {
      const title = getEntityTitle(graph, gateTargetId);
      if (title !== null) {
        chips.push({
          key: `contactGate:${gateTargetId}`,
          label: `Linked to: ${title}`,
          onRemove: () => {
            setDraft((prev) => ({
              ...prev,
              advancesGateId: prev.advancesGateId === gateTargetId ? null : prev.advancesGateId,
              parentGateId: prev.parentGateId === gateTargetId ? null : prev.parentGateId,
              removedInheritedKeys: [
                ...prev.removedInheritedKeys,
                makeInheritedKey("advances", gateTargetId),
                makeInheritedKey("parentGate", gateTargetId),
              ],
            }));
          },
        });
      }
    }

    for (const bundleId of draft.bundleIds) {
      const title = getEntityTitle(graph, bundleId);
      if (title === null) continue;
      chips.push({
        key: `contactBundle:${bundleId}`,
        label: `Candidate for: ${title}`,
        onRemove: () => {
          setDraft((prev) => ({
            ...prev,
            bundleIds: prev.bundleIds.filter((id) => id !== bundleId),
            removedInheritedKeys:
              captureContext.bundleId === bundleId
                ? [...prev.removedInheritedKeys, makeInheritedKey("bundle", bundleId)]
                : prev.removedInheritedKeys,
          }));
        },
      });
    }
  }

  return chips;
}
