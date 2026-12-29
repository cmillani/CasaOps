import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createBundle,
  createContact,
  createDeliverable,
  createEmptyGraph,
  createGate,
  createSpace,
  createTask,
} from "../../domain";
import { createMockAppContext, mockViewport } from "../../test/uiTestHelpers";
import { EXPLORE_PERSPECTIVE_META } from "../format/labels";
import type { ExplorePerspective } from "../routing/hashRouter";
import { CasaOpsAppContext, type CasaOpsAppContextValue } from "../state/context";
import { ExploreHub } from "./ExploreHub";

const NOW = "2026-04-10T10:00:00Z";
let restoreViewport: (() => void) | null = null;

afterEach(() => {
  cleanup();
  restoreViewport?.();
  restoreViewport = null;
});

function buildNonEmptyGraph() {
  let graph = createEmptyGraph();
  const s = createSpace(graph, { title: "Living Room" }, { now: NOW, nextId: () => "space_1" });
  if (!s.ok) throw new Error(s.error.message);
  graph = s.value.graph;

  const g = createGate(graph, { title: "City Permit" }, { now: NOW, nextId: () => "gate_1" });
  if (!g.ok) throw new Error(g.error.message);
  graph = g.value.graph;

  const d = createDeliverable(
    graph,
    { title: "Painted Walls" },
    { now: NOW, nextId: () => "deliv_1" },
  );
  if (!d.ok) throw new Error(d.error.message);
  graph = d.value.graph;

  const t = createTask(graph, { title: "Buy paint" }, { now: NOW, nextId: () => "task_1" });
  if (!t.ok) throw new Error(t.error.message);
  graph = t.value.graph;

  const b = createBundle(
    graph,
    { title: "Paint Batch", kind: "purchase_batch" },
    { now: NOW, nextId: () => "bundle_1" },
  );
  if (!b.ok) throw new Error(b.error.message);
  graph = b.value.graph;

  const c = createContact(graph, { name: "Sam Painter" }, { now: NOW, nextId: () => "contact_1" });
  if (!c.ok) throw new Error(c.error.message);
  graph = c.value.graph;

  return graph;
}

function renderHub(overrides: Partial<CasaOpsAppContextValue> = {}) {
  const ctx = createMockAppContext({
    route: {
      pillar: "explore",
      focusMode: "queues",
      focusSegment: "do-now",
      calendarStart: null,
      explorePerspective: "spaces",
      inspectId: null,
      graphFocusId: null,
      graphMode: null,
    },
    ...overrides,
  });
  const utils = render(
    <CasaOpsAppContext.Provider value={ctx}>
      <ExploreHub />
    </CasaOpsAppContext.Provider>,
  );
  return { ctx, ...utils };
}

describe("ExploreHub (AC-1)", () => {
  it("renders mobile 3x2 segmented grid in exact order with counts and switches perspectives", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("mobile");
    const navigateExplorePerspective = vi.fn();

    renderHub({
      graph: buildNonEmptyGraph(),
      isEmpty: false,
      navigateExplorePerspective,
    });

    const tablist = screen.getByRole("tablist", { name: /Explore entity types/i });
    expect(tablist).toBeInTheDocument();

    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs).toHaveLength(6);
    expect(tabs.map((t) => t.textContent?.replace(/\d+/g, "").trim())).toEqual([
      "Spaces",
      "Gates",
      "Deliverables",
      "Tasks",
      "Bundles",
      "Contacts",
    ]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(tabs[1]).toHaveAttribute("aria-selected", "false");

    const bundlesTab = tabs[4];
    expect(bundlesTab).toBeDefined();
    if (bundlesTab !== undefined) {
      await user.click(bundlesTab);
    }
    expect(navigateExplorePerspective).toHaveBeenCalledWith("bundles");
  });

  it("hides mobile 3x2 tab bar on desktop while keeping persistent 1-line plain-language hint visible", () => {
    restoreViewport = mockViewport("desktop");

    renderHub({
      graph: buildNonEmptyGraph(),
      isEmpty: false,
      route: {
        pillar: "explore",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
    });

    expect(
      screen.queryByRole("tablist", { name: /Explore entity types/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(EXPLORE_PERSPECTIVE_META.spaces.hint)).toBeInTheDocument();
    expect(screen.getByText("Living Room")).toBeInTheDocument();
  });

  it("renders calm empty-household onboarding card when isEmpty is true and wires creation, import, and sample actions", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const openCreateModal = vi.fn();
    const openCapture = vi.fn();
    const openImportModal = vi.fn();
    const loadSampleHousehold = vi.fn(async () => true);

    const { unmount } = renderHub({
      graph: createEmptyGraph(),
      isEmpty: true,
      route: {
        pillar: "explore",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
      openCreateModal,
      openCapture,
      openImportModal,
      loadSampleHousehold,
    });

    expect(screen.getByText(EXPLORE_PERSPECTIVE_META.spaces.hint)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /\+ New Space/i }));
    expect(openCreateModal).toHaveBeenCalledWith({ kind: "space", parentSpaceId: null });

    await user.click(screen.getByRole("button", { name: /Import JSON Backup/i }));
    expect(openImportModal).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Load Sample Household/i }));
    expect(loadSampleHousehold).toHaveBeenCalledTimes(1);
    unmount();

    // Verify capture-delegated perspective (gates) calls openCapture
    renderHub({
      graph: createEmptyGraph(),
      isEmpty: true,
      route: {
        pillar: "explore",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "gates",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
      openCapture,
    });
    expect(screen.getByText(EXPLORE_PERSPECTIVE_META.gates.hint)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /\+ New Gate/i }));
    expect(openCapture).toHaveBeenCalledWith({ initialEntityType: "gate" });
  });

  it.each<ExplorePerspective>(["spaces", "gates", "deliverables", "tasks", "bundles", "contacts"])(
    "renders canonical persistent hint exactly once for perspective %s when populated",
    (perspective) => {
      restoreViewport = mockViewport("desktop");
      renderHub({
        graph: buildNonEmptyGraph(),
        isEmpty: false,
        route: {
          pillar: "explore",
          focusMode: "queues",
          focusSegment: "do-now",
          calendarStart: null,
          explorePerspective: perspective,
          inspectId: null,
          graphFocusId: null,
          graphMode: null,
        },
      });

      expect(screen.getAllByText(EXPLORE_PERSPECTIVE_META[perspective].hint)).toHaveLength(1);
    },
  );

  it.each<{
    readonly perspective: ExplorePerspective;
    readonly buttonLabel: RegExp;
    readonly expectCreateModal?: { readonly kind: "bundle" | "contact" };
    readonly expectCapture?: { readonly initialEntityType: "deliverable" | "task" };
  }>([
    {
      perspective: "bundles",
      buttonLabel: /\+ New Bundle/i,
      expectCreateModal: { kind: "bundle" },
    },
    {
      perspective: "contacts",
      buttonLabel: /\+ New Contact/i,
      expectCreateModal: { kind: "contact" },
    },
    {
      perspective: "deliverables",
      buttonLabel: /\+ New Deliverable/i,
      expectCapture: { initialEntityType: "deliverable" },
    },
    {
      perspective: "tasks",
      buttonLabel: /\+ New Task/i,
      expectCapture: { initialEntityType: "task" },
    },
  ])(
    "delegates empty-household creation button cleanly for $perspective",
    async ({ perspective, buttonLabel, expectCreateModal, expectCapture }) => {
      const user = userEvent.setup();
      restoreViewport = mockViewport("desktop");
      const openCreateModal = vi.fn();
      const openCapture = vi.fn();

      renderHub({
        graph: createEmptyGraph(),
        isEmpty: true,
        route: {
          pillar: "explore",
          focusMode: "queues",
          focusSegment: "do-now",
          calendarStart: null,
          explorePerspective: perspective,
          inspectId: null,
          graphFocusId: null,
          graphMode: null,
        },
        openCreateModal,
        openCapture,
      });

      await user.click(screen.getByRole("button", { name: buttonLabel }));
      if (expectCreateModal !== undefined) {
        expect(openCreateModal).toHaveBeenCalledWith(expectCreateModal);
      }
      if (expectCapture !== undefined) {
        expect(openCapture).toHaveBeenCalledWith(expectCapture);
      }
    },
  );
});
