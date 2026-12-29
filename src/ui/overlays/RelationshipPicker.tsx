import { AlertTriangle, Check, Search, X } from "lucide-react";
import type React from "react";
import { useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  type CandidateEdgeCheck,
  type CasaOpsGraph,
  type CycleDiagnostic,
  checkCandidateEdge,
  type EntityId,
  type EntityType,
  getEntity,
  getEntityTitle,
} from "../../domain";
import { BUNDLE_KIND_LABELS, ENTITY_TYPE_LABELS, EXECUTION_TYPE_LABELS } from "../format/labels";
import { computeBlockingImpactPreview } from "../pickers/blockingImpactPreview";
import { MultiSelectDirtyGuard, MultiSelectPickerFooter } from "../pickers/MultiSelectPickerChrome";
import { useLayer5DialogTrap } from "../pickers/useLayer5DialogTrap";
import { useStagedMultiSelect } from "../pickers/useStagedMultiSelect";
import { CycleErrorBanner } from "../precedence/CycleErrorBanner";
import { getCandidateDimReason } from "../precedence/cycleFormatting";
import { useCasaOpsApp } from "../state/context";
import styles from "./RelationshipPicker.module.css";

export type RelationshipPickerMode =
  | "blocked_by"
  | "blocks_unlocks"
  | "work_to_deliver"
  | "delivers"
  | "actions_pushing_gate"
  | "pushes"
  | "parent_of"
  | "in_space"
  | "in_bundle"
  | "bundle_members";

export interface BlockedByOverrideEdge {
  readonly deliverableId: EntityId;
  readonly taskId: EntityId;
}

export interface RelationshipPickerCommit {
  readonly candidateIds: readonly EntityId[];
  readonly blockedByOverrides: readonly BlockedByOverrideEdge[];
}

export interface RelationshipPickerProps {
  readonly entityId: EntityId;
  readonly mode: RelationshipPickerMode;
  readonly onSelectCandidate: (candidateId: EntityId | null) => Promise<boolean | undefined>;
  readonly onConfirmCandidates?: (commit: RelationshipPickerCommit) => Promise<boolean | undefined>;
  readonly onLinkAsBlockedByInstead?: (
    deliverableId: EntityId,
    taskId: EntityId,
  ) => Promise<boolean | undefined>;
  readonly onClose: () => void;
}

interface PickerCandidateItem {
  readonly id: EntityId;
  readonly title: string;
  readonly entityType: EntityType;
  readonly subtitle: string;
  readonly depth: number;
  readonly statusKind: "allowed" | "linked" | "current_parent" | "disallowed";
  readonly badgeLabel: string | null;
  readonly explanationMessage: string | null;
  readonly explanationHint: string | null;
  readonly cycle: CycleDiagnostic | null;
  readonly requiresFulfillsAdvisory: boolean;
}

interface PendingAdvisory {
  readonly candidateId: EntityId;
  readonly deliverableId: EntityId;
  readonly taskId: EntityId;
  readonly candidateTitle: string;
}

const MODE_TITLES: Record<RelationshipPickerMode, string> = {
  blocked_by: "Link prerequisite (Blocked By)",
  blocks_unlocks: "Link dependent (Blocks / Unlocks)",
  work_to_deliver: "Link task to deliver this",
  delivers: "Link deliverable",
  actions_pushing_gate: "Link action pushing this gate",
  pushes: "Link gate pushed by this task",
  parent_of: "Choose parent",
  in_space: "Link space",
  in_bundle: "Link bundle",
  bundle_members: "Add items to bundle",
};

const DISCOVERY_PARENT_EXPLANATION =
  "Research tasks expand into follow-up work instead of subtasks.";

function buildOrderedSpaces(
  graph: CasaOpsGraph,
): readonly { readonly id: EntityId; readonly title: string; readonly depth: number }[] {
  const childrenByParent = new Map<EntityId | null, EntityId[]>();
  const allSpaces = Object.values(graph.spaces).sort((a, b) => a.title.localeCompare(b.title));

  for (const space of allSpaces) {
    const parentKey =
      space.parent_id !== null && Object.hasOwn(graph.spaces, space.parent_id)
        ? space.parent_id
        : null;
    const list = childrenByParent.get(parentKey);
    if (list !== undefined) {
      list.push(space.id);
    } else {
      childrenByParent.set(parentKey, [space.id]);
    }
  }

  const ordered: { readonly id: EntityId; readonly title: string; readonly depth: number }[] = [];
  const visited = new Set<EntityId>();

  const visit = (parentId: EntityId | null, depth: number) => {
    const children = childrenByParent.get(parentId) ?? [];
    for (const spaceId of children) {
      if (visited.has(spaceId)) continue;
      visited.add(spaceId);
      const space = graph.spaces[spaceId];
      if (space === undefined) continue;
      ordered.push({ id: space.id, title: space.title, depth });
      visit(space.id, depth + 1);
    }
  };

  visit(null, 0);
  // Include any orphaned spaces safely
  for (const space of allSpaces) {
    if (!visited.has(space.id)) {
      ordered.push({ id: space.id, title: space.title, depth: 0 });
    }
  }
  return ordered;
}

function mapCheckToCandidateState(
  check: CandidateEdgeCheck,
  candidateId: EntityId,
  isParentMode: boolean,
): {
  readonly hidden: boolean;
  readonly statusKind: "allowed" | "linked" | "current_parent" | "disallowed";
  readonly badgeLabel: string | null;
  readonly explanationMessage: string | null;
  readonly explanationHint: string | null;
  readonly cycle: CycleDiagnostic | null;
} {
  const dimReason = getCandidateDimReason(check, {
    candidateId,
    parentOfRole: isParentMode ? "parent" : undefined,
    isParentPicker: isParentMode,
  });

  if (dimReason === null) {
    return {
      hidden: false,
      statusKind: "allowed",
      badgeLabel: null,
      explanationMessage: null,
      explanationHint: null,
      cycle: null,
    };
  }

  if (dimReason.hidden) {
    return {
      hidden: true,
      statusKind: "disallowed",
      badgeLabel: null,
      explanationMessage: null,
      explanationHint: null,
      cycle: null,
    };
  }

  if (dimReason.isDuplicate) {
    return {
      hidden: false,
      statusKind: isParentMode ? "current_parent" : "linked",
      badgeLabel: dimReason.subtitle,
      explanationMessage: null,
      explanationHint: null,
      cycle: null,
    };
  }

  return {
    hidden: false,
    statusKind: "disallowed",
    badgeLabel: dimReason.subtitle,
    explanationMessage: dimReason.explanationMessage,
    explanationHint: null,
    cycle: !check.allowed ? (check.cycle ?? null) : null,
  };
}

export function RelationshipPicker({
  entityId,
  mode,
  onSelectCandidate,
  onConfirmCandidates,
  onLinkAsBlockedByInstead,
  onClose,
}: RelationshipPickerProps): React.JSX.Element {
  const { graph, derived, today, errorNotice, dismissErrorNotice } = useCasaOpsApp();
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [query, setQuery] = useState("");
  const [expandedDiagnosticId, setExpandedDiagnosticId] = useState<EntityId | null>(null);
  const [pendingAdvisory, setPendingAdvisory] = useState<PendingAdvisory | null>(null);
  const [blockedByOverrideMap, setBlockedByOverrideMap] = useState<
    ReadonlyMap<EntityId, BlockedByOverrideEdge>
  >(() => new Map());
  const [isBusy, setIsBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const isMultiSelect = mode !== "parent_of";
  const initialEmptyIds = useMemo<readonly EntityId[]>(() => [], []);
  const staged = useStagedMultiSelect({
    initialSelectedIds: initialEmptyIds,
    confirmVerb: "Link",
    onClose,
  });

  const handleRequestClose = () => {
    if (isBusy) return;
    if (!isMultiSelect) {
      onClose();
      return;
    }
    staged.requestClose();
  };

  useLayer5DialogTrap({
    dialogRef,
    initialFocusRef: searchInputRef,
    onEscape: () => {
      if (pendingAdvisory !== null) {
        setPendingAdvisory(null);
        return;
      }
      if (isMultiSelect && staged.showDirtyPrompt) {
        staged.cancelDirtyPrompt();
        return;
      }
      handleRequestClose();
    },
  });

  const sourceLookup = getEntity(graph, entityId);

  const currentParentId = useMemo((): EntityId | null => {
    if (sourceLookup === null) return null;
    if (
      sourceLookup.type === "space" ||
      sourceLookup.type === "gate" ||
      sourceLookup.type === "task"
    ) {
      return sourceLookup.entity.parent_id;
    }
    return null;
  }, [sourceLookup]);

  const candidates = useMemo((): readonly PickerCandidateItem[] => {
    if (sourceLookup === null) {
      return [];
    }

    const items: PickerCandidateItem[] = [];

    if (mode === "blocked_by" || mode === "blocks_unlocks") {
      const pool: readonly {
        readonly id: EntityId;
        readonly title: string;
        readonly entityType: EntityType;
        readonly subtitle: string;
      }[] = [
        ...Object.values(graph.gates).map((g) => ({
          id: g.id,
          title: g.title,
          entityType: "gate" as const,
          subtitle: g.status === "unlocked" ? "Gate · Unlocked" : "Gate · Locked",
        })),
        ...Object.values(graph.deliverables).map((d) => ({
          id: d.id,
          title: d.title,
          entityType: "deliverable" as const,
          subtitle: "Deliverable",
        })),
        ...Object.values(graph.tasks).map((t) => ({
          id: t.id,
          title: t.title,
          entityType: "task" as const,
          subtitle: `Task · ${t.execution_type !== null ? EXECUTION_TYPE_LABELS[t.execution_type] : EXECUTION_TYPE_LABELS.tbd}`,
        })),
      ].sort((a, b) => a.title.localeCompare(b.title));

      for (const entry of pool) {
        const check = checkCandidateEdge(graph, {
          type: "depends_on",
          from_id: mode === "blocked_by" ? entityId : entry.id,
          to_id: mode === "blocked_by" ? entry.id : entityId,
        });
        const mapped = mapCheckToCandidateState(check, entry.id, false);
        if (mapped.hidden) continue;
        items.push({
          ...entry,
          depth: 0,
          statusKind: mapped.statusKind,
          badgeLabel: mapped.badgeLabel,
          explanationMessage: mapped.explanationMessage,
          explanationHint: mapped.explanationHint,
          cycle: mapped.cycle,
          requiresFulfillsAdvisory: false,
        });
      }
      return items;
    }

    if (mode === "work_to_deliver") {
      const tasks = Object.values(graph.tasks).sort((a, b) => a.title.localeCompare(b.title));
      for (const task of tasks) {
        const check = checkCandidateEdge(graph, {
          type: "fulfills",
          task_id: task.id,
          deliverable_id: entityId,
        });
        const mapped = mapCheckToCandidateState(check, task.id, false);
        if (mapped.hidden) continue;
        const isDiscoveryOrOutreach =
          task.execution_type === "discovery" || task.execution_type === "outreach";
        items.push({
          id: task.id,
          title: task.title,
          entityType: "task",
          subtitle: `Task · ${task.execution_type !== null ? EXECUTION_TYPE_LABELS[task.execution_type] : EXECUTION_TYPE_LABELS.tbd}`,
          depth: 0,
          statusKind: mapped.statusKind,
          badgeLabel: mapped.badgeLabel,
          explanationMessage: mapped.explanationMessage,
          explanationHint: mapped.explanationHint,
          cycle: mapped.cycle,
          requiresFulfillsAdvisory: mapped.statusKind === "allowed" && isDiscoveryOrOutreach,
        });
      }
      return items;
    }

    if (mode === "delivers") {
      const sourceIsDiscoveryOrOutreach =
        sourceLookup.type === "task" &&
        (sourceLookup.entity.execution_type === "discovery" ||
          sourceLookup.entity.execution_type === "outreach");
      const deliverables = Object.values(graph.deliverables).sort((a, b) =>
        a.title.localeCompare(b.title),
      );
      for (const deliv of deliverables) {
        const check = checkCandidateEdge(graph, {
          type: "fulfills",
          task_id: entityId,
          deliverable_id: deliv.id,
        });
        const mapped = mapCheckToCandidateState(check, deliv.id, false);
        if (mapped.hidden) continue;
        items.push({
          id: deliv.id,
          title: deliv.title,
          entityType: "deliverable",
          subtitle: "Deliverable",
          depth: 0,
          statusKind: mapped.statusKind,
          badgeLabel: mapped.badgeLabel,
          explanationMessage: mapped.explanationMessage,
          explanationHint: mapped.explanationHint,
          cycle: mapped.cycle,
          requiresFulfillsAdvisory: mapped.statusKind === "allowed" && sourceIsDiscoveryOrOutreach,
        });
      }
      return items;
    }

    if (mode === "actions_pushing_gate") {
      const tasks = Object.values(graph.tasks).sort((a, b) => a.title.localeCompare(b.title));
      for (const task of tasks) {
        const check = checkCandidateEdge(graph, {
          type: "advances",
          task_id: task.id,
          gate_id: entityId,
        });
        const mapped = mapCheckToCandidateState(check, task.id, false);
        if (mapped.hidden) continue;
        items.push({
          id: task.id,
          title: task.title,
          entityType: "task",
          subtitle: `Task · ${task.execution_type !== null ? EXECUTION_TYPE_LABELS[task.execution_type] : EXECUTION_TYPE_LABELS.tbd}`,
          depth: 0,
          statusKind: mapped.statusKind,
          badgeLabel: mapped.badgeLabel,
          explanationMessage: mapped.explanationMessage,
          explanationHint: mapped.explanationHint,
          cycle: mapped.cycle,
          requiresFulfillsAdvisory: false,
        });
      }
      return items;
    }

    if (mode === "pushes") {
      // Prioritize locked gates before unlocked gates
      const gates = Object.values(graph.gates).sort((a, b) => {
        if (a.status !== b.status) {
          return a.status === "locked" ? -1 : 1;
        }
        return a.title.localeCompare(b.title);
      });
      for (const gate of gates) {
        const check = checkCandidateEdge(graph, {
          type: "advances",
          task_id: entityId,
          gate_id: gate.id,
        });
        const mapped = mapCheckToCandidateState(check, gate.id, false);
        if (mapped.hidden) continue;
        items.push({
          id: gate.id,
          title: gate.title,
          entityType: "gate",
          subtitle: gate.status === "locked" ? "Gate · Locked" : "Gate · Unlocked",
          depth: 0,
          statusKind: mapped.statusKind,
          badgeLabel: mapped.badgeLabel,
          explanationMessage: mapped.explanationMessage,
          explanationHint: mapped.explanationHint,
          cycle: mapped.cycle,
          requiresFulfillsAdvisory: false,
        });
      }
      return items;
    }

    if (mode === "parent_of") {
      if (sourceLookup.type === "space") {
        const orderedSpaces = buildOrderedSpaces(graph);
        for (const sp of orderedSpaces) {
          const check = checkCandidateEdge(graph, {
            type: "parent_of",
            child_id: entityId,
            parent_id: sp.id,
          });
          const mapped = mapCheckToCandidateState(check, sp.id, true);
          if (mapped.hidden) continue;
          items.push({
            id: sp.id,
            title: sp.title,
            entityType: "space",
            subtitle: "Space",
            depth: sp.depth,
            statusKind: mapped.statusKind,
            badgeLabel: mapped.badgeLabel,
            explanationMessage: mapped.explanationMessage,
            explanationHint: mapped.explanationHint,
            cycle: mapped.cycle,
            requiresFulfillsAdvisory: false,
          });
        }
        return items;
      }

      if (sourceLookup.type === "gate") {
        const gates = Object.values(graph.gates).sort((a, b) => a.title.localeCompare(b.title));
        for (const gate of gates) {
          const check = checkCandidateEdge(graph, {
            type: "parent_of",
            child_id: entityId,
            parent_id: gate.id,
          });
          const mapped = mapCheckToCandidateState(check, gate.id, true);
          if (mapped.hidden) continue;
          items.push({
            id: gate.id,
            title: gate.title,
            entityType: "gate",
            subtitle: gate.status === "locked" ? "Gate · Locked" : "Gate · Unlocked",
            depth: 0,
            statusKind: mapped.statusKind,
            badgeLabel: mapped.badgeLabel,
            explanationMessage: mapped.explanationMessage,
            explanationHint: mapped.explanationHint,
            cycle: mapped.cycle,
            requiresFulfillsAdvisory: false,
          });
        }
        return items;
      }

      if (sourceLookup.type === "task") {
        const tasks = Object.values(graph.tasks).sort((a, b) => a.title.localeCompare(b.title));
        for (const task of tasks) {
          const check = checkCandidateEdge(graph, {
            type: "parent_of",
            child_id: entityId,
            parent_id: task.id,
          });
          const mapped = mapCheckToCandidateState(check, task.id, true);
          if (mapped.hidden) continue;

          // UI-only guardrail: dim discovery tasks as parent candidates
          if (mapped.statusKind === "allowed" && task.execution_type === "discovery") {
            items.push({
              id: task.id,
              title: task.title,
              entityType: "task",
              subtitle: "Task · Discovery",
              depth: 0,
              statusKind: "disallowed",
              badgeLabel: "Research task",
              explanationMessage: DISCOVERY_PARENT_EXPLANATION,
              explanationHint: "Link follow-up work via Blocks / Unlocks instead of subtasks.",
              cycle: null,
              requiresFulfillsAdvisory: false,
            });
            continue;
          }

          items.push({
            id: task.id,
            title: task.title,
            entityType: "task",
            subtitle: `Task · ${task.execution_type !== null ? EXECUTION_TYPE_LABELS[task.execution_type] : EXECUTION_TYPE_LABELS.tbd}`,
            depth: 0,
            statusKind: mapped.statusKind,
            badgeLabel: mapped.badgeLabel,
            explanationMessage: mapped.explanationMessage,
            explanationHint: mapped.explanationHint,
            cycle: mapped.cycle,
            requiresFulfillsAdvisory: false,
          });
        }
        return items;
      }

      return items;
    }

    if (mode === "in_space") {
      const linkedSpaceIds = new Set(
        graph.edges.in_space
          .filter((edge) => edge.entity_id === entityId)
          .map((edge) => edge.space_id),
      );
      const orderedSpaces = buildOrderedSpaces(graph);
      for (const sp of orderedSpaces) {
        const isLinked = linkedSpaceIds.has(sp.id);
        items.push({
          id: sp.id,
          title: sp.title,
          entityType: "space",
          subtitle: "Space",
          depth: sp.depth,
          statusKind: isLinked ? "linked" : "allowed",
          badgeLabel: isLinked ? "Linked" : null,
          explanationMessage: null,
          explanationHint: null,
          cycle: null,
          requiresFulfillsAdvisory: false,
        });
      }
      return items;
    }

    if (mode === "in_bundle") {
      const linkedBundleIds = new Set(
        graph.edges.in_bundle
          .filter((edge) => edge.entity_id === entityId)
          .map((edge) => edge.bundle_id),
      );
      const bundles = Object.values(graph.bundles).sort((a, b) => a.title.localeCompare(b.title));
      for (const bundle of bundles) {
        const isLinked = linkedBundleIds.has(bundle.id);
        items.push({
          id: bundle.id,
          title: bundle.title,
          entityType: "bundle",
          subtitle: BUNDLE_KIND_LABELS[bundle.kind],
          depth: 0,
          statusKind: isLinked ? "linked" : "allowed",
          badgeLabel: isLinked ? "Linked" : null,
          explanationMessage: null,
          explanationHint: null,
          cycle: null,
          requiresFulfillsAdvisory: false,
        });
      }
      return items;
    }

    // mode === "bundle_members": Deliverables and Tasks only (strictly excludes Gates)
    const existingMemberIds = new Set(
      graph.edges.in_bundle
        .filter((edge) => edge.bundle_id === entityId)
        .map((edge) => edge.entity_id),
    );
    const memberPool = [
      ...Object.values(graph.deliverables).map((d) => ({
        id: d.id,
        title: d.title,
        entityType: "deliverable" as const,
        subtitle: "Deliverable",
      })),
      ...Object.values(graph.tasks).map((t) => ({
        id: t.id,
        title: t.title,
        entityType: "task" as const,
        subtitle: `Task · ${t.execution_type !== null ? EXECUTION_TYPE_LABELS[t.execution_type] : EXECUTION_TYPE_LABELS.tbd}`,
      })),
    ].sort((a, b) => a.title.localeCompare(b.title));

    for (const member of memberPool) {
      const isLinked = existingMemberIds.has(member.id);
      items.push({
        ...member,
        depth: 0,
        statusKind: isLinked ? "linked" : "allowed",
        badgeLabel: isLinked ? "Linked" : null,
        explanationMessage: null,
        explanationHint: null,
        cycle: null,
        requiresFulfillsAdvisory: false,
      });
    }
    return items;
  }, [graph, entityId, mode, sourceLookup]);

  const trimmedQuery = query.trim().toLowerCase();
  const filteredCandidates = useMemo(() => {
    if (trimmedQuery === "") {
      return candidates;
    }
    return candidates.filter(
      (item) =>
        item.title.toLowerCase().includes(trimmedQuery) ||
        item.subtitle.toLowerCase().includes(trimmedQuery) ||
        ENTITY_TYPE_LABELS[item.entityType].toLowerCase().includes(trimmedQuery),
    );
  }, [candidates, trimmedQuery]);

  const pendingBlockedByCheck = useMemo((): CandidateEdgeCheck | null => {
    if (pendingAdvisory === null) {
      return null;
    }
    return checkCandidateEdge(graph, {
      type: "depends_on",
      from_id: pendingAdvisory.deliverableId,
      to_id: pendingAdvisory.taskId,
    });
  }, [graph, pendingAdvisory]);

  const impactPreview = useMemo(() => {
    if (mode !== "blocked_by" && mode !== "blocks_unlocks") {
      return null;
    }
    return computeBlockingImpactPreview({
      graph,
      derived,
      today,
      mode,
      subjectId: entityId,
      stagedIds: staged.stagedIds,
    });
  }, [graph, derived, today, mode, entityId, staged.stagedIds]);

  const handleCandidateClick = async (item: PickerCandidateItem) => {
    if (isBusy) return;

    if (item.statusKind === "linked" || item.statusKind === "current_parent") {
      return;
    }

    if (item.statusKind === "disallowed") {
      setExpandedDiagnosticId((prev) => (prev === item.id ? null : item.id));
      return;
    }

    if (isMultiSelect) {
      setLocalError(null);
      if (staged.stagedSet.has(item.id)) {
        staged.unstageId(item.id);
        setBlockedByOverrideMap((prev) => {
          if (!prev.has(item.id)) return prev;
          const next = new Map(prev);
          next.delete(item.id);
          return next;
        });
        return;
      }

      if (item.requiresFulfillsAdvisory) {
        const deliverableId = mode === "work_to_deliver" ? entityId : item.id;
        const taskId = mode === "work_to_deliver" ? item.id : entityId;
        setPendingAdvisory({
          candidateId: item.id,
          deliverableId,
          taskId,
          candidateTitle: item.title,
        });
        return;
      }

      staged.stageId(item.id);
      return;
    }

    // Single-select mode (parent_of): link and close immediately
    setIsBusy(true);
    setLocalError(null);
    try {
      const res = await onSelectCandidate(item.id);
      if (res === false) {
        setLocalError("Could not link item. Please check requirements or retry.");
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Failed to link item. Please try again.");
    } finally {
      setIsBusy(false);
    }
  };

  const handleSelectTopLevel = async () => {
    if (isBusy || currentParentId === null) return;
    setIsBusy(true);
    setLocalError(null);
    try {
      const res = await onSelectCandidate(null);
      if (res === false) {
        setLocalError("Could not set parent. Please try again.");
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Failed to set parent. Please try again.");
    } finally {
      setIsBusy(false);
    }
  };

  const handleLinkAsBlockedByInstead = () => {
    if (
      isBusy ||
      pendingAdvisory === null ||
      pendingBlockedByCheck === null ||
      !pendingBlockedByCheck.allowed
    ) {
      return;
    }
    const { candidateId, deliverableId, taskId } = pendingAdvisory;
    setBlockedByOverrideMap((prev) => {
      const next = new Map(prev);
      next.set(candidateId, { deliverableId, taskId });
      return next;
    });
    staged.stageId(candidateId);
    setPendingAdvisory(null);
  };

  const handleKeepAsDeliveryStep = () => {
    if (isBusy || pendingAdvisory === null) {
      return;
    }
    const { candidateId } = pendingAdvisory;
    setBlockedByOverrideMap((prev) => {
      if (!prev.has(candidateId)) return prev;
      const next = new Map(prev);
      next.delete(candidateId);
      return next;
    });
    staged.stageId(candidateId);
    setPendingAdvisory(null);
  };

  const handleConfirmMultiSelect = async () => {
    if (isBusy || !staged.isDirty) return;

    const normalCandidateIds: EntityId[] = [];
    const blockedByOverrides: BlockedByOverrideEdge[] = [];
    for (const id of staged.stagedIds) {
      const override = blockedByOverrideMap.get(id);
      if (override !== undefined) {
        blockedByOverrides.push(override);
      } else {
        normalCandidateIds.push(id);
      }
    }

    setIsBusy(true);
    setLocalError(null);
    try {
      if (onConfirmCandidates !== undefined) {
        const res = await onConfirmCandidates({
          candidateIds: normalCandidateIds,
          blockedByOverrides,
        });
        if (res === false) {
          setLocalError("Could not link selected items. Please check requirements or retry.");
          staged.cancelDirtyPrompt();
        } else {
          onClose();
        }
        return;
      }

      // Backwards-compatible fallback when caller provides only single-item callbacks
      for (const id of normalCandidateIds) {
        const res = await onSelectCandidate(id);
        if (res === false) {
          setLocalError("Could not link item. Please check requirements or retry.");
          staged.cancelDirtyPrompt();
          return;
        }
      }
      for (const override of blockedByOverrides) {
        if (onLinkAsBlockedByInstead !== undefined) {
          const res = await onLinkAsBlockedByInstead(override.deliverableId, override.taskId);
          if (res === false) {
            setLocalError("Could not link prerequisite. Please try again.");
            staged.cancelDirtyPrompt();
            return;
          }
        }
      }
      onClose();
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : "Failed to link selected items. Please try again.",
      );
      staged.cancelDirtyPrompt();
    } finally {
      setIsBusy(false);
    }
  };

  const sourceTitle = getEntityTitle(graph, entityId) ?? entityId;
  const advisoryBlockedByCycle =
    pendingBlockedByCheck !== null &&
    !pendingBlockedByCheck.allowed &&
    pendingBlockedByCheck.cycle !== undefined
      ? pendingBlockedByCheck.cycle
      : null;
  const advisoryBlockedByReason =
    pendingAdvisory !== null &&
    pendingBlockedByCheck !== null &&
    !pendingBlockedByCheck.allowed &&
    advisoryBlockedByCycle === null
      ? (getCandidateDimReason(pendingBlockedByCheck, {
          candidateId: pendingAdvisory.taskId,
        })?.explanationMessage ?? "Cannot link as Blocked By.")
      : null;

  const actionBadgeLabel =
    mode === "parent_of" ? "+ Select" : mode === "bundle_members" ? "+ Add" : "+ Link";
  const displayedError = errorNotice ?? localError;

  const dialogTree = (
    <div className={styles.backdrop}>
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        className={styles.backdropScrim}
        onClick={handleRequestClose}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-description={`${MODE_TITLES[mode]} for ${sourceTitle}`}
        tabIndex={-1}
        className={styles.picker}
      >
        <div className={styles.header}>
          <h4 id={titleId} className={styles.title}>
            {MODE_TITLES[mode]}
          </h4>
          <button
            type="button"
            className={styles.closeButton}
            aria-label="Close picker"
            onPointerDown={(event) => event.preventDefault()}
            onClick={handleRequestClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {isMultiSelect && staged.showDirtyPrompt && (
          <MultiSelectDirtyGuard
            promptTitle={staged.dirtyPromptTitle}
            confirmLabel={staged.confirmLabel}
            isBusy={isBusy}
            onConfirm={() => void handleConfirmMultiSelect()}
            onDiscard={staged.discardAndClose}
            onKeepSelecting={staged.cancelDirtyPrompt}
          />
        )}

        {displayedError !== null && (
          <div className={styles.errorBanner} role="alert">
            <AlertTriangle size={15} aria-hidden="true" className={styles.errorIcon} />
            <span className={styles.errorMessage}>{displayedError}</span>
            <button
              type="button"
              className={styles.errorDismissButton}
              aria-label="Dismiss error"
              onClick={() => {
                if (localError !== null) setLocalError(null);
                if (errorNotice !== null) dismissErrorNotice();
              }}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        )}

        {mode === "actions_pushing_gate" && (
          <p className={styles.helperNote}>
            Advancing actions stay unblocked while this gate is locked and won&apos;t auto-unlock
            it.
          </p>
        )}

        {mode === "in_bundle" && (
          <p className={styles.helperNote}>Bundles group related items without blocking them.</p>
        )}

        <div className={styles.searchRow}>
          <Search size={15} aria-hidden="true" className={styles.searchIcon} />
          <input
            ref={searchInputRef}
            type="search"
            aria-label="Filter candidates"
            className={styles.searchInput}
            placeholder="Search items..."
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              if (localError !== null) setLocalError(null);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") {
                event.preventDefault();
                const firstAllowed = filteredCandidates.find((c) => c.statusKind === "allowed");
                if (firstAllowed !== undefined) {
                  void handleCandidateClick(firstAllowed);
                }
              }
            }}
          />
        </div>

        {pendingAdvisory !== null && (
          <div className={styles.advisoryCard} role="status">
            <p className={styles.advisoryTitle}>Consider linking as a prerequisite instead</p>
            <p className={styles.advisoryText}>
              Research and quote outreach usually run before a deliverable rather than completing
              it.
            </p>
            {advisoryBlockedByCycle !== null && (
              <CycleErrorBanner cycle={advisoryBlockedByCycle} graph={graph} compact />
            )}
            {advisoryBlockedByReason !== null && (
              <p className={styles.advisoryText}>{advisoryBlockedByReason}</p>
            )}
            <div className={styles.advisoryActions}>
              <button
                type="button"
                className={styles.primaryButton}
                disabled={
                  isBusy ||
                  (onConfirmCandidates === undefined && onLinkAsBlockedByInstead === undefined) ||
                  pendingBlockedByCheck === null ||
                  !pendingBlockedByCheck.allowed
                }
                onPointerDown={(event) => event.preventDefault()}
                onClick={handleLinkAsBlockedByInstead}
              >
                Link as Blocked By instead
              </button>
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={isBusy}
                onPointerDown={(event) => event.preventDefault()}
                onClick={handleKeepAsDeliveryStep}
              >
                Keep as delivery step
              </button>
              <button
                type="button"
                className={styles.secondaryButton}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => setPendingAdvisory(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        <div className={styles.scrollArea}>
          {mode === "parent_of" && (
            <button
              type="button"
              className={`${styles.candidateButton} ${currentParentId === null ? styles.candidateDimmed : ""}`}
              aria-disabled={currentParentId === null ? "true" : undefined}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => void handleSelectTopLevel()}
            >
              <span className={styles.candidateMain}>
                <span className={styles.candidateTitle}>None (Top-level)</span>
              </span>
              <span className={styles.candidateMeta}>
                {currentParentId === null ? (
                  <span className={styles.badge}>Current</span>
                ) : (
                  <span className={styles.actionBadge}>+ Select</span>
                )}
              </span>
            </button>
          )}

          {filteredCandidates.length === 0 ? (
            <p className={styles.emptyText}>No matching items found.</p>
          ) : (
            <ul className={styles.list}>
              {filteredCandidates.map((item) => {
                const isDimmed = item.statusKind !== "allowed";
                const isStaged = isMultiSelect && !isDimmed && staged.stagedSet.has(item.id);
                const isBlockedByOverride = isStaged && blockedByOverrideMap.has(item.id);
                const isExpanded =
                  expandedDiagnosticId === item.id && item.statusKind === "disallowed";
                const indentPx = Math.min(item.depth, 4) * 14;

                return (
                  <li key={item.id} className={styles.listItem}>
                    <button
                      type="button"
                      className={`${styles.candidateButton} ${
                        isStaged ? styles.candidateSelected : ""
                      } ${isDimmed ? styles.candidateDimmed : ""}`}
                      style={indentPx > 0 ? { paddingLeft: `${12 + indentPx}px` } : undefined}
                      aria-disabled={isDimmed ? "true" : undefined}
                      aria-expanded={item.statusKind === "disallowed" ? isExpanded : undefined}
                      aria-pressed={isMultiSelect && !isDimmed ? isStaged : undefined}
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={() => void handleCandidateClick(item)}
                    >
                      <span className={styles.candidateMain}>
                        <span className={styles.candidateTitle}>{item.title}</span>
                        <span className={styles.candidateSub}>{item.subtitle}</span>
                      </span>
                      <span className={styles.candidateMeta}>
                        {item.statusKind === "allowed" &&
                          (isStaged ? (
                            <span className={styles.selectedBadge}>
                              <Check size={12} aria-hidden="true" />
                              <span>{isBlockedByOverride ? "As Blocked By" : "Selected"}</span>
                            </span>
                          ) : (
                            <span className={styles.actionBadge}>{actionBadgeLabel}</span>
                          ))}
                        {item.badgeLabel !== null &&
                          (item.statusKind === "disallowed" ? (
                            <span className={styles.warningBadge}>
                              <AlertTriangle size={12} aria-hidden="true" />
                              <span>{item.badgeLabel}</span>
                            </span>
                          ) : (
                            <span className={styles.badge}>{item.badgeLabel}</span>
                          ))}
                      </span>
                    </button>
                    {isExpanded &&
                      (item.cycle !== null ? (
                        <CycleErrorBanner cycle={item.cycle} graph={graph} compact />
                      ) : (
                        item.explanationMessage !== null && (
                          <div className={styles.diagnosticCard} role="note">
                            <p className={styles.diagnosticMessage}>{item.explanationMessage}</p>
                            {item.explanationHint !== null && (
                              <p className={styles.diagnosticHint}>{item.explanationHint}</p>
                            )}
                          </div>
                        )
                      ))}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {isMultiSelect && (
          <MultiSelectPickerFooter
            confirmLabel={staged.confirmLabel}
            isDirty={staged.isDirty}
            isBusy={isBusy}
            impactPreview={impactPreview}
            onConfirm={() => void handleConfirmMultiSelect()}
            onCancel={handleRequestClose}
          />
        )}
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(dialogTree, document.body) : dialogTree;
}
