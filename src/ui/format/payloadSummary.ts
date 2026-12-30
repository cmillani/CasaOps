import type { CasaOpsPayloadSummary } from "../../storage";

/**
 * Sums the 6 core household entity counts in a CasaOpsPayloadSummary.
 */
export function countPayloadSummaryEntities(summary: CasaOpsPayloadSummary): number {
  return (
    summary.spaces +
    summary.gates +
    summary.deliverables +
    summary.tasks +
    summary.bundles +
    summary.contacts
  );
}

/**
 * Formats the primary entity breakdown (`N tasks, M spaces, K contacts[, X other]`).
 */
export function formatPayloadSummaryParts(
  summary: CasaOpsPayloadSummary,
  options?: { readonly singularize?: boolean },
): string {
  const total = countPayloadSummaryEntities(summary);
  const singularize = options?.singularize ?? true;
  const taskNoun = singularize && summary.tasks === 1 ? "task" : "tasks";
  const spaceNoun = singularize && summary.spaces === 1 ? "space" : "spaces";
  const contactNoun = singularize && summary.contacts === 1 ? "contact" : "contacts";
  const other = total - (summary.tasks + summary.spaces + summary.contacts);
  const base = `${summary.tasks} ${taskNoun}, ${summary.spaces} ${spaceNoun}, ${summary.contacts} ${contactNoun}`;
  return other > 0 ? `${base}, ${other} other` : base;
}

/**
 * Formats a total entity count with its breakdown using either parentheses (`5 items (...)`)
 * or colon (`5 items: ...`) separator.
 */
export function formatPayloadSummaryWithTotal(
  summary: CasaOpsPayloadSummary,
  separator: "parentheses" | "colon" = "parentheses",
  options?: { readonly singularize?: boolean },
): string {
  const total = countPayloadSummaryEntities(summary);
  const itemNoun = total === 1 ? "item" : "items";
  const parts = formatPayloadSummaryParts(summary, options);
  return separator === "colon"
    ? `${total} ${itemNoun}: ${parts}`
    : `${total} ${itemNoun} (${parts})`;
}
