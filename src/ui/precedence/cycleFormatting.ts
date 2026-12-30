import {
  type CandidateEdgeCheck,
  type CasaOpsGraph,
  type CycleDiagnostic,
  type CycleHintCode,
  type CycleStep,
  type EntityId,
  getEntityTitle,
} from "../../domain";

export interface FormatCycleOptions {
  readonly graph: CasaOpsGraph;
  readonly labelOverrides?: Readonly<Record<EntityId, string>>;
}

export interface FormattedCycleStep {
  readonly fromLabel: string;
  readonly connectorPhrase: string;
  readonly toLabel: string;
}

export interface FormattedCycleDiagnostic {
  readonly headline: string;
  readonly steps: readonly FormattedCycleStep[];
  readonly tip: string;
}

export type ParentOfCandidateRole = "parent" | "child";

export interface CandidateDimContext {
  readonly candidateId: EntityId;
  readonly parentOfRole?: ParentOfCandidateRole;
  readonly isParentPicker?: boolean;
}

export interface CandidateDimReason {
  readonly hidden: boolean;
  readonly isDuplicate: boolean;
  readonly subtitle: string;
  readonly explanationMessage: string;
}

export const CYCLE_HEADLINE = "Can't add this link — it would create a circular wait.";

export const CYCLE_HINT_TIPS: Readonly<Record<CycleHintCode, string>> = {
  use_depends_on_instead_of_fulfills:
    "Tip: Keep research or quoting as a prerequisite for the deliverable (Prerequisite for / listed under the deliverable's Blocked By), not as a delivery step (Delivers).",
  use_depends_on_instead_of_parent_of:
    "Tip: Create follow-up execution as a separate task that waits on this one (Blocked By) instead of nesting it as a subtask.",
  existing_precedence_conflict:
    "Tip: Remove or reverse one of the existing links in this loop before connecting these items.",
};

const UNTITLED_FALLBACK = "Untitled item";

function resolveEntityLabel(
  entityId: EntityId,
  graph: CasaOpsGraph,
  labelOverrides?: Readonly<Record<EntityId, string>>,
): string {
  const override = labelOverrides?.[entityId];
  if (override !== undefined) {
    const trimmed = override.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }

  const title = getEntityTitle(graph, entityId);
  if (title !== null) {
    const trimmed = title.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }

  return UNTITLED_FALLBACK;
}

function formatConnectorPhrase(
  step: CycleStep,
  graph: CasaOpsGraph,
  labelOverrides?: Readonly<Record<EntityId, string>>,
): string {
  switch (step.relation) {
    case "depends_on":
      return "must finish before";
    case "inherited_blocking": {
      if (step.via_path.length === 0) {
        return "blocks a parent item, which holds back";
      }
      const viaLabels = step.via_path
        .map((id) => resolveEntityLabel(id, graph, labelOverrides))
        .join(" → ");
      return `blocks ${viaLabels}, which holds back`;
    }
    case "fulfills":
      return "is a delivery step for";
    case "task_parent_of":
      return "is a subtask of";
    case "gate_parent_of":
      return "is a sub-gate of";
    case "advances":
      return "pushes";
  }
}

export function formatCycleDiagnostic(
  cycle: CycleDiagnostic,
  options: FormatCycleOptions,
): FormattedCycleDiagnostic {
  const { graph, labelOverrides } = options;
  return {
    headline: CYCLE_HEADLINE,
    steps: cycle.steps.map((step) => ({
      fromLabel: resolveEntityLabel(step.from_id, graph, labelOverrides),
      connectorPhrase: formatConnectorPhrase(step, graph, labelOverrides),
      toLabel: resolveEntityLabel(step.to_id, graph, labelOverrides),
    })),
    tip: CYCLE_HINT_TIPS[cycle.hint_code],
  };
}

export function getCandidateDimReason(
  check: CandidateEdgeCheck,
  context: CandidateDimContext,
): CandidateDimReason | null {
  if (check.allowed) {
    return null;
  }

  switch (check.code) {
    case "SELF_REFERENCE":
      return {
        hidden: true,
        isDuplicate: false,
        subtitle: "",
        explanationMessage: "An item cannot link to itself.",
      };

    case "DUPLICATE_EDGE": {
      const isParent = context.isParentPicker === true;
      return {
        hidden: false,
        isDuplicate: true,
        subtitle: isParent ? "Current parent" : "Already linked",
        explanationMessage: isParent
          ? "This item is already the current parent."
          : "This link already exists.",
      };
    }

    case "G_PREC_CYCLE": {
      const { precedence_pair } = check;
      let candidateAlreadyBlocks: boolean;
      if (precedence_pair !== undefined) {
        if (precedence_pair.earlier_id === context.candidateId) {
          candidateAlreadyBlocks = true;
        } else if (precedence_pair.later_id === context.candidateId) {
          candidateAlreadyBlocks = false;
        } else {
          candidateAlreadyBlocks = check.direction_hint === "already_blocks_target";
        }
      } else {
        candidateAlreadyBlocks = check.direction_hint === "already_blocks_target";
      }

      if (candidateAlreadyBlocks) {
        return {
          hidden: false,
          isDuplicate: false,
          subtitle: "Would create loop — already blocks this item",
          explanationMessage:
            "Linking here would create a circular wait because this item already blocks the current item.",
        };
      }

      return {
        hidden: false,
        isDuplicate: false,
        subtitle: "Would create loop — waits on this item",
        explanationMessage:
          "Linking here would create a circular wait because this item already waits on the current item.",
      };
    }

    case "FOREST_CYCLE": {
      if (context.parentOfRole === "child") {
        return {
          hidden: false,
          isDuplicate: false,
          subtitle: "Would create loop — already contains this item",
          explanationMessage:
            "Cannot attach this item as a child because it already contains the current item in the hierarchy.",
        };
      }

      return {
        hidden: false,
        isDuplicate: false,
        subtitle: "Would create loop — already under this item",
        explanationMessage:
          "Cannot move under this item because it is already nested inside the current item.",
      };
    }

    case "CONTAINMENT_INCONSISTENCY":
      return {
        hidden: false,
        isDuplicate: false,
        subtitle: "Already completed — reopen first to attach new work",
        explanationMessage:
          "This item is already completed. Reopen it first before attaching new work.",
      };

    case "ENTITY_NOT_FOUND":
    case "INVALID_EDGE_ENDPOINT":
      return {
        hidden: false,
        isDuplicate: false,
        subtitle: "Cannot link this item",
        explanationMessage: "These two item types cannot be linked in this relationship.",
      };

    case "RECURRING_TASK_GRAPH_CONFLICT":
      return {
        hidden: false,
        isDuplicate: false,
        subtitle: "Recurring routines stay standalone",
        explanationMessage: check.message,
      };
  }
}
