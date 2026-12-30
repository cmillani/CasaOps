import { describe, expect, it } from "vitest";
import type { CasaOpsPayloadSummary } from "../../storage";
import {
  countPayloadSummaryEntities,
  formatPayloadSummaryParts,
  formatPayloadSummaryWithTotal,
} from "./payloadSummary";

function makeSummary(overrides: Partial<CasaOpsPayloadSummary> = {}): CasaOpsPayloadSummary {
  return {
    spaces: 0,
    gates: 0,
    deliverables: 0,
    tasks: 0,
    bundles: 0,
    contacts: 0,
    edges: 0,
    timeline_entries: 0,
    reference_specs: 0,
    cancellation_reviews: 0,
    ...overrides,
  };
}

const SAMPLE: CasaOpsPayloadSummary = makeSummary({
  spaces: 2,
  gates: 1,
  deliverables: 3,
  tasks: 4,
  bundles: 1,
  contacts: 2,
});

describe("payloadSummary formatters", () => {
  it("sums all 6 entity categories", () => {
    expect(countPayloadSummaryEntities(SAMPLE)).toBe(13);
    expect(countPayloadSummaryEntities(makeSummary())).toBe(0);
  });

  it("formats breakdown parts with optional singularization and other count", () => {
    expect(formatPayloadSummaryParts(SAMPLE)).toBe("4 tasks, 2 spaces, 2 contacts, 5 other");
    expect(
      formatPayloadSummaryParts(
        makeSummary({
          spaces: 1,
          tasks: 1,
          contacts: 1,
        }),
      ),
    ).toBe("1 task, 1 space, 1 contact");
    expect(
      formatPayloadSummaryParts(
        makeSummary({
          spaces: 1,
          tasks: 1,
          contacts: 1,
        }),
        { singularize: false },
      ),
    ).toBe("1 tasks, 1 spaces, 1 contacts");
  });

  it("formats total with parentheses or colon separators", () => {
    expect(formatPayloadSummaryWithTotal(SAMPLE, "parentheses")).toBe(
      "13 items (4 tasks, 2 spaces, 2 contacts, 5 other)",
    );
    expect(formatPayloadSummaryWithTotal(SAMPLE, "colon")).toBe(
      "13 items: 4 tasks, 2 spaces, 2 contacts, 5 other",
    );
    expect(
      formatPayloadSummaryWithTotal(
        makeSummary({
          tasks: 1,
        }),
      ),
    ).toBe("1 item (1 task, 0 spaces, 0 contacts)");
  });
});
