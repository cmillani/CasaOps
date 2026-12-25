import {
  buildGraphIndex,
  compareIds,
  type GraphIndex,
  getEntityTitle,
  getOwnRecordValue,
  isResolvedGate,
  isResolvedNode,
  isResolvedTask,
} from "./graph";
import type {
  BlockableEntityType,
  CasaOpsGraph,
  CycleDiagnostic,
  CycleHintCode,
  CycleStep,
  EntityId,
  PrecedenceRelation,
} from "./types";

export interface ForestCycleError {
  readonly kind: "self_reference" | "cycle";
  readonly entity_type: "space" | "task" | "gate";
  readonly node_id: EntityId;
  readonly cycle_node_ids: readonly EntityId[];
  readonly message: string;
}

export interface InheritDescendant {
  readonly task_id: EntityId;
  readonly via_path: readonly EntityId[];
}

export interface PrecedenceEdge {
  readonly from_id: EntityId;
  readonly to_id: EntityId;
  readonly relation: PrecedenceRelation;
  readonly via_path: readonly EntityId[];
}

export interface PrecedenceGraph {
  readonly nodes: readonly EntityId[];
  readonly edges: readonly PrecedenceEdge[];
  readonly outgoing: ReadonlyMap<EntityId, readonly PrecedenceEdge[]>;
  readonly incoming: ReadonlyMap<EntityId, readonly PrecedenceEdge[]>;
}

export interface ContainmentViolation {
  readonly entity_id: EntityId;
  readonly entity_type: BlockableEntityType;
  readonly child_ids: readonly EntityId[];
  readonly message: string;
}

interface ParentedEntity {
  readonly parent_id: EntityId | null;
}

function checkEntityForest(
  entityType: "space" | "task" | "gate",
  map: Readonly<Record<EntityId, ParentedEntity>>,
): ForestCycleError[] {
  const ids = Object.keys(map).sort(compareIds);
  const visited = new Set<EntityId>();
  const errors: ForestCycleError[] = [];

  for (const startId of ids) {
    if (visited.has(startId)) {
      continue;
    }

    const path: EntityId[] = [];
    const indexInPath = new Map<EntityId, number>();
    let currentId: EntityId | null = startId;

    while (currentId !== null && !visited.has(currentId)) {
      const seenIdx = indexInPath.get(currentId);
      if (seenIdx !== undefined) {
        const loop = path.slice(seenIdx);
        if (loop.length === 1) {
          errors.push({
            kind: "self_reference",
            entity_type: entityType,
            node_id: currentId,
            cycle_node_ids: [currentId, currentId],
            message: `Self-parenting detected on ${entityType} "${currentId}".`,
          });
        } else {
          let minIdx = 0;
          let minId = currentId;
          for (const [idx, candidate] of loop.entries()) {
            if (compareIds(candidate, minId) < 0) {
              minId = candidate;
              minIdx = idx;
            }
          }
          const closedLoop: EntityId[] = [...loop.slice(minIdx), ...loop.slice(0, minIdx), minId];
          errors.push({
            kind: "cycle",
            entity_type: entityType,
            node_id: minId,
            cycle_node_ids: closedLoop,
            message: `Parent cycle detected in ${entityType} forest: ${closedLoop.join(" -> ")}.`,
          });
        }
        break;
      }

      indexInPath.set(currentId, path.length);
      path.push(currentId);

      const entity: ParentedEntity | undefined = map[currentId];
      const nextParent: EntityId | null = entity?.parent_id ?? null;
      currentId = nextParent !== null && Object.hasOwn(map, nextParent) ? nextParent : null;
    }

    for (const nodeId of path) {
      visited.add(nodeId);
    }
  }

  errors.sort((a, b) => compareIds(a.node_id, b.node_id));
  return errors;
}

export function checkForestCycles(graph: CasaOpsGraph): readonly ForestCycleError[] {
  return [
    ...checkEntityForest("space", graph.spaces),
    ...checkEntityForest("task", graph.tasks),
    ...checkEntityForest("gate", graph.gates),
  ];
}

export function computeInheritDescendants(
  graph: CasaOpsGraph,
  index: GraphIndex,
  rootId: EntityId,
): readonly InheritDescendant[] {
  const isDeliverable = Object.hasOwn(graph.deliverables, rootId);
  const isTask = !isDeliverable && Object.hasOwn(graph.tasks, rootId);
  if (!isDeliverable && !isTask) {
    return [];
  }

  const visited = new Set<EntityId>([rootId]);
  const results: InheritDescendant[] = [];
  const queue: InheritDescendant[] = [];

  const initialCandidates = isDeliverable
    ? (index.fulfillsTasks.get(rootId) ?? [])
    : (index.taskChildren.get(rootId) ?? []);

  for (const taskId of [...initialCandidates].sort(compareIds)) {
    if (!Object.hasOwn(graph.tasks, taskId) || visited.has(taskId)) {
      continue;
    }
    visited.add(taskId);
    const entry: InheritDescendant = { task_id: taskId, via_path: [rootId] };
    results.push(entry);
    queue.push(entry);
  }

  for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
    const children = index.taskChildren.get(current.task_id) ?? [];
    for (const childId of [...children].sort(compareIds)) {
      if (!Object.hasOwn(graph.tasks, childId) || visited.has(childId)) {
        continue;
      }
      visited.add(childId);
      const entry: InheritDescendant = {
        task_id: childId,
        via_path: [...current.via_path, current.task_id],
      };
      results.push(entry);
      queue.push(entry);
    }
  }

  return results;
}

function comparePrecedenceEdgeByOutgoing(a: PrecedenceEdge, b: PrecedenceEdge): number {
  return (
    compareIds(a.to_id, b.to_id) ||
    compareIds(a.relation, b.relation) ||
    compareIds(a.via_path.join("/"), b.via_path.join("/"))
  );
}

function comparePrecedenceEdgeByIncoming(a: PrecedenceEdge, b: PrecedenceEdge): number {
  return (
    compareIds(a.from_id, b.from_id) ||
    compareIds(a.relation, b.relation) ||
    compareIds(a.via_path.join("/"), b.via_path.join("/"))
  );
}

function comparePrecedenceEdgeFull(a: PrecedenceEdge, b: PrecedenceEdge): number {
  return compareIds(a.from_id, b.from_id) || comparePrecedenceEdgeByOutgoing(a, b);
}

export function buildPrecedenceGraph(graph: CasaOpsGraph, index?: GraphIndex): PrecedenceGraph {
  const idx = index ?? buildGraphIndex(graph);
  const blockableSet = new Set<EntityId>(idx.blockableIds);
  const nodes = [...blockableSet].sort(compareIds);

  const outgoingMutable = new Map<EntityId, PrecedenceEdge[]>();
  const incomingMutable = new Map<EntityId, PrecedenceEdge[]>();
  for (const nodeId of nodes) {
    outgoingMutable.set(nodeId, []);
    incomingMutable.set(nodeId, []);
  }

  const edges: PrecedenceEdge[] = [];
  const seenEdgeKeys = new Set<string>();
  const inheritCache = new Map<EntityId, readonly InheritDescendant[]>();

  const addEdge = (edge: PrecedenceEdge): void => {
    const key = `${edge.from_id}\0${edge.to_id}\0${edge.relation}\0${edge.via_path.join("\0")}`;
    if (seenEdgeKeys.has(key)) {
      return;
    }
    seenEdgeKeys.add(key);
    edges.push(edge);
    outgoingMutable.get(edge.from_id)?.push(edge);
    incomingMutable.get(edge.to_id)?.push(edge);
  };

  // 1 & 2. Direct depends_on (Y -> X) and inherited_blocking (Y -> Z for Z in Inherit(X))
  for (const dep of graph.edges.depends_on) {
    if (!blockableSet.has(dep.from_id) || !blockableSet.has(dep.to_id)) {
      continue;
    }
    addEdge({
      from_id: dep.to_id,
      to_id: dep.from_id,
      relation: "depends_on",
      via_path: [],
    });

    let descendants = inheritCache.get(dep.from_id);
    if (descendants === undefined) {
      descendants = computeInheritDescendants(graph, idx, dep.from_id);
      inheritCache.set(dep.from_id, descendants);
    }
    for (const descendant of descendants) {
      addEdge({
        from_id: dep.to_id,
        to_id: descendant.task_id,
        relation: "inherited_blocking",
        via_path: descendant.via_path,
      });
    }
  }

  // 3. Task parent_of (C -> P)
  for (const task of Object.values(graph.tasks)) {
    if (task.parent_id !== null && Object.hasOwn(graph.tasks, task.parent_id)) {
      addEdge({
        from_id: task.id,
        to_id: task.parent_id,
        relation: "task_parent_of",
        via_path: [],
      });
    }
  }

  // 4. Fulfills (T -> D)
  for (const edge of graph.edges.fulfills) {
    if (
      Object.hasOwn(graph.tasks, edge.task_id) &&
      Object.hasOwn(graph.deliverables, edge.deliverable_id)
    ) {
      addEdge({
        from_id: edge.task_id,
        to_id: edge.deliverable_id,
        relation: "fulfills",
        via_path: [],
      });
    }
  }

  // 5. Gate parent_of (C -> P)
  for (const gate of Object.values(graph.gates)) {
    if (gate.parent_id !== null && Object.hasOwn(graph.gates, gate.parent_id)) {
      addEdge({
        from_id: gate.id,
        to_id: gate.parent_id,
        relation: "gate_parent_of",
        via_path: [],
      });
    }
  }

  // 6. Advances (T -> G)
  for (const edge of graph.edges.advances) {
    if (Object.hasOwn(graph.tasks, edge.task_id) && Object.hasOwn(graph.gates, edge.gate_id)) {
      addEdge({
        from_id: edge.task_id,
        to_id: edge.gate_id,
        relation: "advances",
        via_path: [],
      });
    }
  }

  edges.sort(comparePrecedenceEdgeFull);
  for (const list of outgoingMutable.values()) {
    list.sort(comparePrecedenceEdgeByOutgoing);
  }
  for (const list of incomingMutable.values()) {
    list.sort(comparePrecedenceEdgeByIncoming);
  }

  return {
    nodes,
    edges,
    outgoing: outgoingMutable,
    incoming: incomingMutable,
  };
}

function formatNodeLabel(graph: CasaOpsGraph, id: EntityId): string {
  const title = getEntityTitle(graph, id);
  return title !== null && title.length > 0 ? `"${title}" (${id})` : id;
}

function selectCycleHintCode(graph: CasaOpsGraph, steps: readonly CycleStep[]): CycleHintCode {
  for (const step of steps) {
    const firstVia = step.via_path[0];
    if (
      step.relation === "fulfills" ||
      (step.relation === "inherited_blocking" &&
        firstVia !== undefined &&
        Object.hasOwn(graph.deliverables, firstVia))
    ) {
      return "use_depends_on_instead_of_fulfills";
    }
  }

  for (const step of steps) {
    const firstVia = step.via_path[0];
    if (
      step.relation === "task_parent_of" ||
      (step.relation === "inherited_blocking" &&
        firstVia !== undefined &&
        Object.hasOwn(graph.tasks, firstVia))
    ) {
      return "use_depends_on_instead_of_parent_of";
    }
  }

  return "existing_precedence_conflict";
}

function formatCycleMessage(graph: CasaOpsGraph, steps: readonly CycleStep[]): string {
  const onlyStep = steps.length === 1 ? steps[0] : undefined;
  if (onlyStep !== undefined && onlyStep.from_id === onlyStep.to_id) {
    const nodeLabel = formatNodeLabel(graph, onlyStep.from_id);
    const viaSuffix =
      onlyStep.via_path.length > 0
        ? ` via ${onlyStep.via_path.map((id) => formatNodeLabel(graph, id)).join(" -> ")}`
        : "";
    return `Precedence cycle detected: ${nodeLabel} must resolve before itself (${onlyStep.relation}${viaSuffix}).`;
  }

  const parts: string[] = [];
  for (const [idx, step] of steps.entries()) {
    if (idx === 0) {
      parts.push(formatNodeLabel(graph, step.from_id));
    }
    const viaSuffix =
      step.via_path.length > 0
        ? ` via ${step.via_path.map((id) => formatNodeLabel(graph, id)).join(" -> ")}`
        : "";
    parts.push(`-[${step.relation}${viaSuffix}]-> ${formatNodeLabel(graph, step.to_id)}`);
  }
  return `Precedence cycle detected: ${parts.join(" ")}.`;
}

function buildCycleDiagnostic(
  graph: CasaOpsGraph,
  cycleEdges: readonly PrecedenceEdge[],
): CycleDiagnostic {
  const steps: CycleStep[] = cycleEdges.map((edge) => ({
    from_id: edge.from_id,
    to_id: edge.to_id,
    relation: edge.relation,
    via_path: edge.via_path,
  }));

  return {
    steps,
    hint_code: selectCycleHintCode(graph, steps),
    message: formatCycleMessage(graph, steps),
  };
}

export function detectPrecedenceCycle(
  graph: CasaOpsGraph,
  gprec: PrecedenceGraph,
): CycleDiagnostic | null {
  const finished = new Set<EntityId>();
  const stackIndex = new Map<EntityId, number>();
  const stackEdges: PrecedenceEdge[] = [];

  const dfs = (u: EntityId): CycleDiagnostic | null => {
    stackIndex.set(u, stackEdges.length);

    for (const edge of gprec.outgoing.get(u) ?? []) {
      const v = edge.to_id;
      if (v === u) {
        return buildCycleDiagnostic(graph, [edge]);
      }
      if (finished.has(v)) {
        continue;
      }
      const backIdx = stackIndex.get(v);
      if (backIdx !== undefined) {
        return buildCycleDiagnostic(graph, [...stackEdges.slice(backIdx), edge]);
      }

      stackEdges.push(edge);
      const found = dfs(v);
      stackEdges.pop();
      if (found !== null) {
        return found;
      }
    }

    stackIndex.delete(u);
    finished.add(u);
    return null;
  };

  for (const nodeId of gprec.nodes) {
    if (finished.has(nodeId)) {
      continue;
    }
    const found = dfs(nodeId);
    if (found !== null) {
      return found;
    }
  }

  return null;
}

export function topologicalSortPrecedence(gprec: PrecedenceGraph): readonly EntityId[] | null {
  const inDegree = new Map<EntityId, number>();
  for (const nodeId of gprec.nodes) {
    inDegree.set(nodeId, 0);
  }
  for (const edge of gprec.edges) {
    inDegree.set(edge.to_id, (inDegree.get(edge.to_id) ?? 0) + 1);
  }

  const ready: EntityId[] = [];
  for (const nodeId of gprec.nodes) {
    if (inDegree.get(nodeId) === 0) {
      ready.push(nodeId);
    }
  }
  ready.sort(compareIds);

  const ordered: EntityId[] = [];
  for (let current = ready.shift(); current !== undefined; current = ready.shift()) {
    ordered.push(current);

    let added = false;
    for (const edge of gprec.outgoing.get(current) ?? []) {
      const nextDegree = (inDegree.get(edge.to_id) ?? 0) - 1;
      inDegree.set(edge.to_id, nextDegree);
      if (nextDegree === 0) {
        ready.push(edge.to_id);
        added = true;
      }
    }
    if (added) {
      ready.sort(compareIds);
    }
  }

  return ordered.length === gprec.nodes.length ? ordered : null;
}

export function checkContainmentConsistency(
  graph: CasaOpsGraph,
  index?: GraphIndex,
): readonly ContainmentViolation[] {
  const idx = index ?? buildGraphIndex(graph);
  const violations: ContainmentViolation[] = [];

  for (const gate of Object.values(graph.gates).sort((a, b) => compareIds(a.id, b.id))) {
    if (gate.status !== "unlocked") {
      continue;
    }
    const lockedChildren = new Set<EntityId>();
    for (const childId of idx.gateChildren.get(gate.id) ?? []) {
      const childGate = getOwnRecordValue(graph.gates, childId);
      if (childGate !== undefined && !isResolvedGate(childGate)) {
        lockedChildren.add(childId);
      }
    }
    if (lockedChildren.size > 0) {
      const childIds = [...lockedChildren].sort(compareIds);
      violations.push({
        entity_id: gate.id,
        entity_type: "gate",
        child_ids: childIds,
        message: `Unlocked gate "${gate.title}" (${gate.id}) has ${childIds.length} locked child gate(s): ${childIds.join(", ")}.`,
      });
    }
  }

  for (const deliverable of Object.values(graph.deliverables).sort((a, b) =>
    compareIds(a.id, b.id),
  )) {
    if (deliverable.status !== "done") {
      continue;
    }
    const unresolvedTasks = new Set<EntityId>();
    for (const taskId of idx.fulfillsTasks.get(deliverable.id) ?? []) {
      const task = getOwnRecordValue(graph.tasks, taskId);
      if (task !== undefined && !isResolvedTask(task)) {
        unresolvedTasks.add(taskId);
      }
    }
    if (unresolvedTasks.size > 0) {
      const childIds = [...unresolvedTasks].sort(compareIds);
      violations.push({
        entity_id: deliverable.id,
        entity_type: "deliverable",
        child_ids: childIds,
        message: `Completed deliverable "${deliverable.title}" (${deliverable.id}) has ${childIds.length} unresolved fulfilling task(s): ${childIds.join(", ")}.`,
      });
    }
  }

  for (const task of Object.values(graph.tasks).sort((a, b) => compareIds(a.id, b.id))) {
    if (task.status !== "done") {
      continue;
    }
    const unresolvedChildren = new Set<EntityId>();
    for (const childId of idx.taskChildren.get(task.id) ?? []) {
      const childTask = getOwnRecordValue(graph.tasks, childId);
      if (childTask !== undefined && !isResolvedTask(childTask)) {
        unresolvedChildren.add(childId);
      }
    }
    if (unresolvedChildren.size > 0) {
      const childIds = [...unresolvedChildren].sort(compareIds);
      violations.push({
        entity_id: task.id,
        entity_type: "task",
        child_ids: childIds,
        message: `Completed task "${task.title}" (${task.id}) has ${childIds.length} unresolved child task(s): ${childIds.join(", ")}.`,
      });
    }
  }

  return violations;
}

function isBlockableId(graph: CasaOpsGraph, id: EntityId): boolean {
  return (
    Object.hasOwn(graph.gates, id) ||
    Object.hasOwn(graph.deliverables, id) ||
    Object.hasOwn(graph.tasks, id)
  );
}

export function getEffectiveUnresolvedDependencySources(
  graph: CasaOpsGraph,
  index: GraphIndex,
  nodeId: EntityId,
): readonly EntityId[] {
  if (!isBlockableId(graph, nodeId)) {
    return [];
  }

  const sources = new Set<EntityId>();
  const collectDirect = (fromId: EntityId): void => {
    for (const targetId of index.dependsOnTargets.get(fromId) ?? []) {
      if (isBlockableId(graph, targetId) && !isResolvedNode(graph, targetId)) {
        sources.add(targetId);
      }
    }
  };

  collectDirect(nodeId);

  if (Object.hasOwn(graph.tasks, nodeId)) {
    const visitedTasks = new Set<EntityId>();
    let currentTaskId: EntityId | null = nodeId;

    while (currentTaskId !== null && !visitedTasks.has(currentTaskId)) {
      visitedTasks.add(currentTaskId);

      if (currentTaskId !== nodeId) {
        collectDirect(currentTaskId);
      }

      for (const deliverableId of index.fulfillsDeliverables.get(currentTaskId) ?? []) {
        if (Object.hasOwn(graph.deliverables, deliverableId)) {
          collectDirect(deliverableId);
        }
      }

      const parentId: EntityId | null =
        getOwnRecordValue(graph.tasks, currentTaskId)?.parent_id ?? null;
      currentTaskId = parentId !== null && Object.hasOwn(graph.tasks, parentId) ? parentId : null;
    }
  }

  return [...sources].sort(compareIds);
}
