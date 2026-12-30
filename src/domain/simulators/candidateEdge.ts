import { buildPrecedenceGraph, checkForestCycles, detectPrecedenceCycle } from "../gprec";
import {
  type EntityLookup,
  getEntity,
  isBlockableType,
  isResolvedGate,
  isResolvedTask,
} from "../graph";
import { checkCandidateEdgeRecurrenceAndTargets } from "../mutations/recurrenceGuards";
import type {
  CandidateEdge,
  CandidateEdgeCheck,
  CandidateEdgeDirectionHint,
  CasaOpsGraph,
  CycleDiagnostic,
  Deliverable,
  EntityId,
  Gate,
  Space,
  Task,
} from "../types";

type ValidatedParentOfCandidate =
  | {
      readonly type: "parent_of";
      readonly edge: Extract<CandidateEdge, { readonly type: "parent_of" }>;
      readonly forestType: "space";
      readonly child: Space;
      readonly parent: Space;
    }
  | {
      readonly type: "parent_of";
      readonly edge: Extract<CandidateEdge, { readonly type: "parent_of" }>;
      readonly forestType: "task";
      readonly child: Task;
      readonly parent: Task;
    }
  | {
      readonly type: "parent_of";
      readonly edge: Extract<CandidateEdge, { readonly type: "parent_of" }>;
      readonly forestType: "gate";
      readonly child: Gate;
      readonly parent: Gate;
    };

type ValidatedCandidate =
  | {
      readonly type: "depends_on";
      readonly edge: Extract<CandidateEdge, { readonly type: "depends_on" }>;
    }
  | {
      readonly type: "fulfills";
      readonly edge: Extract<CandidateEdge, { readonly type: "fulfills" }>;
      readonly task: Task;
      readonly deliverable: Deliverable;
    }
  | {
      readonly type: "advances";
      readonly edge: Extract<CandidateEdge, { readonly type: "advances" }>;
    }
  | ValidatedParentOfCandidate;

function getEndpoints(candidateEdge: CandidateEdge): {
  readonly subjectId: EntityId;
  readonly targetId: EntityId;
} {
  switch (candidateEdge.type) {
    case "depends_on":
      return { subjectId: candidateEdge.from_id, targetId: candidateEdge.to_id };
    case "fulfills":
      return { subjectId: candidateEdge.task_id, targetId: candidateEdge.deliverable_id };
    case "advances":
      return { subjectId: candidateEdge.task_id, targetId: candidateEdge.gate_id };
    case "parent_of":
      return { subjectId: candidateEdge.child_id, targetId: candidateEdge.parent_id };
  }
}

function validateEndpoints(
  candidateEdge: CandidateEdge,
  subject: EntityLookup,
  target: EntityLookup,
):
  | { readonly ok: true; readonly value: ValidatedCandidate }
  | { readonly ok: false; readonly message: string } {
  switch (candidateEdge.type) {
    case "depends_on":
      if (!isBlockableType(subject.type) || !isBlockableType(target.type)) {
        return {
          ok: false,
          message: `depends_on requires blockable endpoints (gate, deliverable, or task), got ${subject.type} -> ${target.type}.`,
        };
      }
      return { ok: true, value: { type: "depends_on", edge: candidateEdge } };
    case "fulfills":
      if (subject.type !== "task" || target.type !== "deliverable") {
        return {
          ok: false,
          message: `fulfills requires task -> deliverable endpoints, got ${subject.type} -> ${target.type}.`,
        };
      }
      return {
        ok: true,
        value: {
          type: "fulfills",
          edge: candidateEdge,
          task: subject.entity,
          deliverable: target.entity,
        },
      };
    case "advances":
      if (subject.type !== "task" || target.type !== "gate") {
        return {
          ok: false,
          message: `advances requires task -> gate endpoints, got ${subject.type} -> ${target.type}.`,
        };
      }
      return { ok: true, value: { type: "advances", edge: candidateEdge } };
    case "parent_of":
      if (subject.type === "space" && target.type === "space") {
        return {
          ok: true,
          value: {
            type: "parent_of",
            edge: candidateEdge,
            forestType: "space",
            child: subject.entity,
            parent: target.entity,
          },
        };
      }
      if (subject.type === "task" && target.type === "task") {
        return {
          ok: true,
          value: {
            type: "parent_of",
            edge: candidateEdge,
            forestType: "task",
            child: subject.entity,
            parent: target.entity,
          },
        };
      }
      if (subject.type === "gate" && target.type === "gate") {
        return {
          ok: true,
          value: {
            type: "parent_of",
            edge: candidateEdge,
            forestType: "gate",
            child: subject.entity,
            parent: target.entity,
          },
        };
      }
      return {
        ok: false,
        message: `parent_of requires matching forest endpoints (space, task, or gate), got ${subject.type} -> ${target.type}.`,
      };
  }
}

function isDuplicateCandidateEdge(graph: CasaOpsGraph, candidate: ValidatedCandidate): boolean {
  switch (candidate.type) {
    case "depends_on": {
      const { from_id, to_id } = candidate.edge;
      return graph.edges.depends_on.some(
        (edge) => edge.from_id === from_id && edge.to_id === to_id,
      );
    }
    case "fulfills": {
      const { task_id, deliverable_id } = candidate.edge;
      return graph.edges.fulfills.some(
        (edge) => edge.task_id === task_id && edge.deliverable_id === deliverable_id,
      );
    }
    case "advances": {
      const { task_id, gate_id } = candidate.edge;
      return graph.edges.advances.some(
        (edge) => edge.task_id === task_id && edge.gate_id === gate_id,
      );
    }
    case "parent_of":
      return candidate.child.parent_id === candidate.edge.parent_id;
  }
}

function simulateParentOfGraph(
  graph: CasaOpsGraph,
  candidate: ValidatedParentOfCandidate,
): CasaOpsGraph {
  const { child_id, parent_id } = candidate.edge;
  switch (candidate.forestType) {
    case "space":
      return {
        ...graph,
        spaces: {
          ...graph.spaces,
          [child_id]: {
            ...candidate.child,
            parent_id,
          },
        },
      };
    case "task":
      return {
        ...graph,
        tasks: {
          ...graph.tasks,
          [child_id]: {
            ...candidate.child,
            parent_id,
          },
        },
      };
    case "gate":
      return {
        ...graph,
        gates: {
          ...graph.gates,
          [child_id]: {
            ...candidate.child,
            parent_id,
          },
        },
      };
  }
}

function simulateCandidateGraph(graph: CasaOpsGraph, candidate: ValidatedCandidate): CasaOpsGraph {
  switch (candidate.type) {
    case "depends_on":
      return {
        ...graph,
        edges: {
          ...graph.edges,
          depends_on: [
            ...graph.edges.depends_on,
            { from_id: candidate.edge.from_id, to_id: candidate.edge.to_id },
          ],
        },
      };
    case "fulfills":
      return {
        ...graph,
        edges: {
          ...graph.edges,
          fulfills: [
            ...graph.edges.fulfills,
            { task_id: candidate.edge.task_id, deliverable_id: candidate.edge.deliverable_id },
          ],
        },
      };
    case "advances":
      return {
        ...graph,
        edges: {
          ...graph.edges,
          advances: [
            ...graph.edges.advances,
            { task_id: candidate.edge.task_id, gate_id: candidate.edge.gate_id },
          ],
        },
      };
    case "parent_of":
      return simulateParentOfGraph(graph, candidate);
  }
}

function classifyPrecedenceCycle(
  candidate: ValidatedCandidate,
  cycle: CycleDiagnostic,
): {
  readonly direction_hint: CandidateEdgeDirectionHint;
  readonly precedence_pair: {
    readonly earlier_id: EntityId;
    readonly later_id: EntityId;
  };
} {
  switch (candidate.type) {
    case "depends_on":
      return {
        direction_hint: "already_blocks_target",
        precedence_pair: {
          earlier_id: candidate.edge.from_id,
          later_id: candidate.edge.to_id,
        },
      };
    case "advances":
      return {
        direction_hint: "waits_on_target",
        precedence_pair: {
          earlier_id: candidate.edge.gate_id,
          later_id: candidate.edge.task_id,
        },
      };
    case "fulfills": {
      const { task_id, deliverable_id } = candidate.edge;
      const usesFulfillsHop = cycle.steps.some(
        (step) =>
          step.from_id === task_id && step.to_id === deliverable_id && step.relation === "fulfills",
      );
      if (usesFulfillsHop) {
        return {
          direction_hint: "waits_on_target",
          precedence_pair: {
            earlier_id: deliverable_id,
            later_id: task_id,
          },
        };
      }
      return {
        direction_hint: "already_blocks_target",
        precedence_pair: {
          earlier_id: task_id,
          later_id: deliverable_id,
        },
      };
    }
    case "parent_of": {
      const { child_id, parent_id } = candidate.edge;
      if (candidate.forestType === "gate") {
        return {
          direction_hint: "waits_on_target",
          precedence_pair: {
            earlier_id: parent_id,
            later_id: child_id,
          },
        };
      }
      const usesParentHop = cycle.steps.some(
        (step) =>
          step.from_id === child_id &&
          step.to_id === parent_id &&
          step.relation === "task_parent_of",
      );
      if (usesParentHop) {
        return {
          direction_hint: "waits_on_target",
          precedence_pair: {
            earlier_id: parent_id,
            later_id: child_id,
          },
        };
      }
      return {
        direction_hint: "already_blocks_target",
        precedence_pair: {
          earlier_id: child_id,
          later_id: parent_id,
        },
      };
    }
  }
}

function checkContainmentConsistencyForCandidate(candidate: ValidatedCandidate): string | null {
  if (candidate.type === "fulfills") {
    if (candidate.deliverable.status === "done" && !isResolvedTask(candidate.task)) {
      return `Cannot attach unresolved task "${candidate.task.title}" (${candidate.task.id}) to completed deliverable "${candidate.deliverable.title}" (${candidate.deliverable.id}).`;
    }
    return null;
  }

  if (candidate.type === "parent_of") {
    if (
      candidate.forestType === "task" &&
      candidate.parent.status === "done" &&
      !isResolvedTask(candidate.child)
    ) {
      return `Cannot attach unresolved task "${candidate.child.title}" (${candidate.child.id}) under completed parent task "${candidate.parent.title}" (${candidate.parent.id}).`;
    }
    if (
      candidate.forestType === "gate" &&
      candidate.parent.status === "unlocked" &&
      !isResolvedGate(candidate.child)
    ) {
      return `Cannot attach locked gate "${candidate.child.title}" (${candidate.child.id}) under unlocked parent gate "${candidate.parent.title}" (${candidate.parent.id}).`;
    }
  }

  return null;
}

/**
 * Pure proactive edge validator matching exact post-mutation behavior of
 * addDependency, addFulfills, addAdvances, and setParent.
 */
export function checkCandidateEdge(
  graph: CasaOpsGraph,
  candidateEdge: CandidateEdge,
): CandidateEdgeCheck {
  const { subjectId, targetId } = getEndpoints(candidateEdge);

  // Step 1: Existence & endpoint type compatibility
  const subject = getEntity(graph, subjectId);
  if (subject === null) {
    return {
      allowed: false,
      code: "ENTITY_NOT_FOUND",
      direction_hint: "invalid_endpoint",
      message: `Entity "${subjectId}" does not exist in the graph.`,
    };
  }
  const target = getEntity(graph, targetId);
  if (target === null) {
    return {
      allowed: false,
      code: "ENTITY_NOT_FOUND",
      direction_hint: "invalid_endpoint",
      message: `Entity "${targetId}" does not exist in the graph.`,
    };
  }

  const endpointCheck = validateEndpoints(candidateEdge, subject, target);
  if (!endpointCheck.ok) {
    return {
      allowed: false,
      code: "INVALID_EDGE_ENDPOINT",
      direction_hint: "invalid_endpoint",
      message: endpointCheck.message,
    };
  }
  const validated = endpointCheck.value;

  // Step 2: Self-reference
  if (subjectId === targetId) {
    return {
      allowed: false,
      code: "SELF_REFERENCE",
      direction_hint: "self_reference",
      message: `Cannot link "${subjectId}" to itself via ${candidateEdge.type}.`,
    };
  }

  // Step 3: Duplicate edge / same existing parent
  if (isDuplicateCandidateEdge(graph, validated)) {
    return {
      allowed: false,
      code: "DUPLICATE_EDGE",
      direction_hint: "duplicate",
      message: `Relationship ${candidateEdge.type}(${subjectId}, ${targetId}) already exists.`,
    };
  }

  // Step 3.5: Recurring task sink invariants & TARGETS/FULFILLS mutual exclusion
  const recurringOrTargetsConflict = checkCandidateEdgeRecurrenceAndTargets(
    graph,
    candidateEdge,
    subject,
    target,
  );
  if (recurringOrTargetsConflict !== null) {
    return recurringOrTargetsConflict;
  }

  const simulatedGraph = simulateCandidateGraph(graph, validated);

  // Step 4: Forest acyclicity on parent_of
  if (validated.type === "parent_of") {
    const forestCycles = checkForestCycles(simulatedGraph);
    const matchingCycle = forestCycles.find(
      (cycle) =>
        cycle.entity_type === validated.forestType &&
        cycle.cycle_node_ids.includes(validated.edge.child_id),
    );
    if (matchingCycle !== undefined) {
      return {
        allowed: false,
        code: "FOREST_CYCLE",
        direction_hint: "already_ancestor",
        message: matchingCycle.message,
        cycle_node_ids: matchingCycle.cycle_node_ids,
      };
    }

    // Space is not in G_prec and has no containment completion status
    if (validated.forestType === "space") {
      return { allowed: true };
    }
  }

  // Step 5: G_prec acyclicity (checked before containment)
  const simGprec = buildPrecedenceGraph(simulatedGraph);
  const cycle = detectPrecedenceCycle(simulatedGraph, simGprec);
  if (cycle !== null) {
    const { direction_hint, precedence_pair } = classifyPrecedenceCycle(validated, cycle);
    return {
      allowed: false,
      code: "G_PREC_CYCLE",
      direction_hint,
      message: cycle.message,
      cycle,
      precedence_pair,
    };
  }

  // Step 6: Containment consistency on fulfills / parent_of
  const containmentError = checkContainmentConsistencyForCandidate(validated);
  if (containmentError !== null) {
    return {
      allowed: false,
      code: "CONTAINMENT_INCONSISTENCY",
      direction_hint: "target_already_resolved",
      message: containmentError,
    };
  }

  // Step 7: Allowed
  return { allowed: true };
}
