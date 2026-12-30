import { type BlockingImpactSimulationInput, simulateBlockingImpact } from "../../domain";

export type BlockingImpactPreviewInput = BlockingImpactSimulationInput;

/**
 * Formats the domain `simulateBlockingImpact` result into concise picker warning copy.
 */
export function computeBlockingImpactPreview(input: BlockingImpactPreviewInput): string | null {
  const { newlyBlockedCount } = simulateBlockingImpact(input);
  if (newlyBlockedCount <= 0) {
    return null;
  }
  return `Will block ${newlyBlockedCount} ${newlyBlockedCount === 1 ? "item" : "items"}`;
}
