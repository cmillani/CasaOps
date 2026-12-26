import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addHasContact,
  addInBundle,
  type CasaOpsGraph,
  createBundle,
  createContact,
  createEmptyGraph,
  createGate,
  createTask,
  type EntityId,
} from "../../domain";
import { createMockAppContext, mockViewport } from "../../test/uiTestHelpers";
import { CasaOpsAppContext, type CasaOpsAppContextValue } from "../state/context";
import { ContactHubView } from "./ContactHubView";
import { DEFAULT_EXPLORE_SESSION_STATE, type ExploreUiSessionState } from "./sessionState";

const NOW = "2026-06-15T10:00:00Z";
const TODAY = "2026-06-15";

function unwrap<T>(res: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!res.ok) {
    throw new Error(`Fixture mutation failed: ${res.error.message}`);
  }
  return res.value;
}

function buildContactTestGraph(): {
  graph: CasaOpsGraph;
  ids: Record<string, EntityId>;
} {
  const ctx = { now: NOW };
  let graph = createEmptyGraph();

  // Contact 1: Dana Plumber (has 1 direct overdue task + 1 inherited_selected overdue task + 1 locked gate + 1 non-rejected bundle)
  graph = unwrap(
    createContact(
      graph,
      {
        id: "c_dana",
        name: "Dana Pipe",
        role_or_trade: "Plumber",
        phone: "+1 (555) 234-5678",
        email: "dana@example.com",
        notes: "Fast turnaround",
      },
      ctx,
    ),
  ).graph;

  // Contact 2: Ben SingleCandidate (1 inherited_single_candidate waiting task, 0 phone/email)
  graph = unwrap(
    createContact(
      graph,
      {
        id: "c_ben",
        name: "Ben Tile",
        role_or_trade: "Tiler",
        phone: "",
        email: "",
        notes: "Referred by neighbor",
      },
      ctx,
    ),
  ).graph;

  // Contacts 3 & 4: Two competing candidates in a multi-candidate bundle -> MUST NOT count overdue/waiting!
  graph = unwrap(
    createContact(
      graph,
      {
        id: "c_comp_a",
        name: "Alpha Painter",
        role_or_trade: "Painter",
        phone: "+1 555 888 0001",
      },
      ctx,
    ),
  ).graph;
  graph = unwrap(
    createContact(
      graph,
      {
        id: "c_comp_b",
        name: "Beta Painter",
        role_or_trade: "",
        email: "beta@example.com",
      },
      ctx,
    ),
  ).graph;

  // Bundle 1 (selected Dana, rejected Beta)
  graph = unwrap(
    createBundle(graph, { id: "bnd_plumb", title: "Bath Plumbing", kind: "vendor_quote" }, ctx),
  ).graph;
  graph = unwrap(addHasContact(graph, "bnd_plumb", "c_dana", "selected")).graph;
  graph = unwrap(addHasContact(graph, "bnd_plumb", "c_comp_b", "rejected")).graph;

  // Direct overdue task on Dana (my turn)
  graph = unwrap(
    createTask(
      graph,
      {
        id: "t_dana_direct",
        title: "Confirm pipe rough-in",
        ball_in_court: "me",
        follow_up_date: "2026-06-14",
      },
      ctx,
    ),
  ).graph;
  graph = unwrap(addHasContact(graph, "t_dana_direct", "c_dana", null)).graph;

  // Bundle-inherited selected overdue task on Dana (waiting)
  graph = unwrap(
    createTask(
      graph,
      {
        id: "t_dana_inherited",
        title: "Await revised plumbing quote",
        ball_in_court: "external",
        follow_up_date: "2026-06-15",
      },
      ctx,
    ),
  ).graph;
  graph = unwrap(addInBundle(graph, "t_dana_inherited", "bnd_plumb")).graph;

  // Locked gate linked to Dana
  graph = unwrap(
    createGate(
      graph,
      { id: "gt_plumb", title: "Plumbing Sign-Off", status: "locked", ball_in_court: "external" },
      ctx,
    ),
  ).graph;
  graph = unwrap(addHasContact(graph, "gt_plumb", "c_dana", null)).graph;

  // Bundle 2 (single candidate Ben)
  graph = unwrap(
    createBundle(graph, { id: "bnd_tile", title: "Bath Tile Quote", kind: "vendor_quote" }, ctx),
  ).graph;
  graph = unwrap(addHasContact(graph, "bnd_tile", "c_ben", "candidate")).graph;
  graph = unwrap(
    createTask(
      graph,
      {
        id: "t_ben_inherited",
        title: "Check tile availability",
        ball_in_court: "external",
        follow_up_date: "2026-06-20",
      },
      ctx,
    ),
  ).graph;
  graph = unwrap(addInBundle(graph, "t_ben_inherited", "bnd_tile")).graph;

  // Bundle 3 (multiple candidates: Alpha & Beta -> MUST BE EXCLUDED from directory task counters!)
  graph = unwrap(
    createBundle(graph, { id: "bnd_paint", title: "Paint Bids", kind: "vendor_quote" }, ctx),
  ).graph;
  graph = unwrap(addHasContact(graph, "bnd_paint", "c_comp_a", "candidate")).graph;
  graph = unwrap(addHasContact(graph, "bnd_paint", "c_comp_b", "candidate")).graph;
  graph = unwrap(
    createTask(
      graph,
      {
        id: "t_paint_multi",
        title: "Chase exterior paint bids",
        ball_in_court: "external",
        follow_up_date: "2026-06-10",
      },
      ctx,
    ),
  ).graph;
  graph = unwrap(addInBundle(graph, "t_paint_multi", "bnd_paint")).graph;

  return {
    graph,
    ids: {
      cDana: "c_dana",
      cBen: "c_ben",
      cCompA: "c_comp_a",
      cCompB: "c_comp_b",
    },
  };
}

function renderWithState(
  initialOverrides: Partial<CasaOpsAppContextValue> = {},
  initialSession: ExploreUiSessionState = DEFAULT_EXPLORE_SESSION_STATE,
) {
  function Harness() {
    const [exploreSession, setExploreSession] = useState<ExploreUiSessionState>(initialSession);
    const ctx = createMockAppContext({
      today: TODAY,
      ...initialOverrides,
      exploreSession,
      updateExploreSession: (updater) => {
        setExploreSession((prev) => updater(prev));
      },
    });
    return (
      <CasaOpsAppContext.Provider value={ctx}>
        <ContactHubView />
      </CasaOpsAppContext.Provider>
    );
  }

  return render(<Harness />);
}

describe("ContactHubView (AC-8)", () => {
  let restoreViewport: (() => void) | null = null;

  afterEach(() => {
    restoreViewport?.();
    restoreViewport = null;
  });

  it("computes counters from direct + inherited_selected + inherited_single_candidate while strictly excluding multiple_candidates, and sorts deterministically", () => {
    restoreViewport = mockViewport("desktop");
    const { graph } = buildContactTestGraph();

    renderWithState({ graph });

    const cards = screen.getAllByRole("article");
    const names = cards.map((card) => within(card).getByRole("heading", { level: 3 }).textContent);

    // Deterministic order:
    // 1. Dana Pipe (2 overdue -> overdue desc first)
    // 2. Ben Tile (0 overdue, 1 waiting active item)
    // 3. Alpha Painter (0 overdue, 0 active waiting/my-turn/gates -> alphabetical)
    // 4. Beta Painter (0 overdue, 0 active waiting/my-turn/gates -> alphabetical)
    expect(names).toEqual(["Dana Pipe", "Ben Tile", "Alpha Painter", "Beta Painter"]);

    const [danaCard, benCard, alphaCard, betaCard] = cards;
    if (
      danaCard === undefined ||
      benCard === undefined ||
      alphaCard === undefined ||
      betaCard === undefined
    ) {
      throw new Error("Expected 4 contact cards");
    }

    // Dana counters: 2 overdue (1 direct + 1 inherited_selected), 2 waiting (inherited task + locked gate), 1 my turn, 1 gate, 1 bundle
    expect(within(danaCard).getByText("2 overdue")).toBeInTheDocument();
    expect(within(danaCard).getByText("2 waiting")).toBeInTheDocument();
    expect(within(danaCard).getByText("1 my turn")).toBeInTheDocument();
    expect(within(danaCard).getByText("1 gate")).toBeInTheDocument();
    expect(within(danaCard).getByText("1 bundle")).toBeInTheDocument();

    // Ben counters: 1 waiting (inherited_single_candidate), 1 bundle, 0 overdue
    expect(within(benCard).queryByText(/overdue/i)).not.toBeInTheDocument();
    expect(within(benCard).getByText("1 waiting")).toBeInTheDocument();
    expect(within(benCard).getByText("1 bundle")).toBeInTheDocument();

    // Alpha & Beta MUST NOT count the overdue/waiting multi-candidate task!
    // Beta also must NOT count the rejected Bath Plumbing bundle (only 1 non-rejected Paint Bids bundle).
    expect(within(alphaCard).queryByText(/overdue/i)).not.toBeInTheDocument();
    expect(within(alphaCard).queryByText(/waiting/i)).not.toBeInTheDocument();
    expect(within(alphaCard).getByText("1 bundle")).toBeInTheDocument();

    expect(within(betaCard).queryByText(/overdue/i)).not.toBeInTheDocument();
    expect(within(betaCard).queryByText(/waiting/i)).not.toBeInTheDocument();
    expect(within(betaCard).getByText("No trade set")).toBeInTheDocument();
    expect(within(betaCard).getByText("1 bundle")).toBeInTheDocument();
  });

  it("renders sanitized WhatsApp / Call / Email links with stopPropagation and Add phone/email fallback", () => {
    restoreViewport = mockViewport("mobile");
    const { graph, ids } = buildContactTestGraph();
    const inspectEntity = vi.fn();

    renderWithState({ graph, inspectEntity });

    const [danaCard, benCard] = screen.getAllByRole("article");
    if (danaCard === undefined || benCard === undefined) {
      throw new Error("Expected contact cards");
    }

    // Dana has sanitized WhatsApp, Call, Email
    const waLink = within(danaCard).getByRole("link", { name: /whatsapp dana pipe/i });
    expect(waLink).toHaveAttribute("href", "https://wa.me/15552345678");
    expect(waLink).toHaveAttribute("rel", "noopener noreferrer");

    const callLink = within(danaCard).getByRole("link", { name: /call dana pipe/i });
    expect(callLink).toHaveAttribute("href", "tel:+15552345678");

    const emailLink = within(danaCard).getByRole("link", { name: /email dana pipe/i });
    expect(emailLink).toHaveAttribute("href", "mailto:dana@example.com");

    // Clicking outreach link does NOT trigger inspectEntity
    fireEvent.click(waLink);
    expect(inspectEntity).not.toHaveBeenCalled();

    // Ben has 0 channels -> "Add phone/email" button opens Contact Detail
    const addChannelBtn = within(benCard).getByRole("button", { name: /add phone\/email/i });
    fireEvent.click(addChannelBtn);
    expect(inspectEntity).toHaveBeenCalledWith(ids.cBen);

    // Clicking card body opens Contact Detail
    inspectEntity.mockClear();
    fireEvent.click(within(danaCard).getByRole("button", { name: /dana pipe/i }));
    expect(inspectEntity).toHaveBeenCalledWith(ids.cDana);
  });

  it("filters by search (name, trade, notes), Overdue follow-ups, Has active items, and Role / Trade selector", () => {
    restoreViewport = mockViewport("desktop");
    const { graph } = buildContactTestGraph();

    renderWithState({ graph });

    // Overdue follow-ups filter -> only Dana
    fireEvent.click(screen.getByRole("button", { name: /overdue follow-ups/i }));
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.getByText("Dana Pipe")).toBeInTheDocument();

    // Toggle off Overdue, toggle on Has active items -> Dana + Ben
    fireEvent.click(screen.getByRole("button", { name: /overdue follow-ups/i }));
    fireEvent.click(screen.getByRole("button", { name: /has active items/i }));
    expect(screen.getAllByRole("article")).toHaveLength(2);
    expect(screen.getByText("Dana Pipe")).toBeInTheDocument();
    expect(screen.getByText("Ben Tile")).toBeInTheDocument();

    // Clear filters -> back to 4
    fireEvent.click(screen.getByRole("button", { name: /clear/i }));
    expect(screen.getAllByRole("article")).toHaveLength(4);

    // Role / Trade selector
    const tradeSelect = screen.getByLabelText(/role \/ trade/i);
    fireEvent.change(tradeSelect, { target: { value: "Painter" } });
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.getByText("Alpha Painter")).toBeInTheDocument();

    // Reset trade, search by notes ("neighbor" -> Ben Tile)
    fireEvent.change(tradeSelect, { target: { value: "" } });
    const searchInput = screen.getByRole("searchbox", { name: /search contacts/i });
    fireEvent.change(searchInput, { target: { value: "neighbor" } });
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.getByText("Ben Tile")).toBeInTheDocument();

    // Zero matches -> calm empty state + Clear filters
    fireEvent.change(searchInput, { target: { value: "zzzzzz" } });
    expect(screen.getByText(/no contacts match your current filters/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /clear filters/i }));
    expect(screen.getAllByRole("article")).toHaveLength(4);
  });

  it("renders empty-household onboarding, perspective-empty state, and quiet contact card with No active items", () => {
    restoreViewport = mockViewport("desktop");
    const openCreateModal = vi.fn();

    const { unmount } = renderWithState({
      graph: createEmptyGraph(),
      isEmpty: true,
      openCreateModal,
    });

    const newContactButtons = screen.getAllByRole("button", { name: /\+ new contact/i });
    const firstBtn = newContactButtons[0];
    if (firstBtn === undefined) {
      throw new Error("Expected + New Contact button");
    }
    fireEvent.click(firstBtn);
    expect(openCreateModal).toHaveBeenCalledWith({ kind: "contact" });
    unmount();

    // Non-empty household with 0 contacts
    const taskOnly = unwrap(
      createTask(createEmptyGraph(), { id: "t_solo", title: "Buy hinges" }, { now: NOW }),
    ).graph;
    const { unmount: unmount2 } = renderWithState({ graph: taskOnly, isEmpty: false });
    expect(screen.getByText(/no contacts yet/i)).toBeInTheDocument();
    unmount2();

    // Contact with 0 links shows "No active items"
    const quietGraph = unwrap(
      createContact(createEmptyGraph(), { id: "c_quiet", name: "Sam Quiet" }, { now: NOW }),
    ).graph;
    renderWithState({ graph: quietGraph });
    expect(screen.getByText("No active items")).toBeInTheDocument();
  });
});
