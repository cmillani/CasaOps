import { deriveCoreState } from "./derive/core";
import { computeAllTaskContactFallbacks } from "./derive/queries";
import { computeOperationalQueuesAndBadges } from "./derive/queues";
import { computeBundleRollups, computeSpaceRollups } from "./derive/rollups";
import { buildPrecedenceGraph } from "./gprec";
import { buildGraphIndex } from "./graph";
import { ok, type Result } from "./result";
import { validateIsoDate } from "./temporal";
import type { CasaOpsGraph, DerivedGraphState, DomainError, IsoDate } from "./types";

/**
 * Single-pass deterministic derived state engine for CasaOpsGraph.
 * Validates `today`, then derives core blocking/priority/blast-radius states,
 * operational queues, focus badges, explorer rollups, and task contact fallbacks.
 */
export function deriveGraphState(
  graph: CasaOpsGraph,
  today: IsoDate,
): Result<DerivedGraphState, DomainError> {
  const validatedToday = validateIsoDate(today);
  if (!validatedToday.ok) {
    return validatedToday;
  }

  const index = buildGraphIndex(graph);
  const gprec = buildPrecedenceGraph(graph, index);
  const core = deriveCoreState(graph, index, gprec, validatedToday.value);
  const { queues, focus_badges } = computeOperationalQueuesAndBadges(
    graph,
    index,
    core,
    validatedToday.value,
  );
  const space_rollups = computeSpaceRollups(graph, index, core);
  const bundle_rollups = computeBundleRollups(graph, index, core);
  const task_contact_fallbacks = computeAllTaskContactFallbacks(graph, index);

  return ok({
    today: validatedToday.value,
    gates: core.gates,
    deliverables: core.deliverables,
    tasks: core.tasks,
    queues,
    focus_badges,
    space_rollups,
    bundle_rollups,
    task_contact_fallbacks,
  });
}

export {
  buildSpaceTreeOptions,
  createFilterMatchIndex,
  expandSpaceFilterIds,
  type FilterMatchIndex,
  matchesBundleFilter,
  matchesContactFilter,
  matchesSpaceFilter,
  matchesTaskSearchQuery,
  type SpaceTreeOption,
} from "./derive/filterMatching";
export {
  computeAllTaskContactFallbacks,
  computeTaskContactFallback,
  getContactAggregatedTimeline,
  getTaskInheritedSpaceSpecs,
} from "./derive/queries";
export { sortActionableNow } from "./derive/queues";
export { getNodeLineage } from "./derive/rollups";
