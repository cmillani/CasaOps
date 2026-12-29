import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addHasContact,
  addInBundle,
  addTimelineNote,
  type CasaOpsGraph,
  createBundle,
  createContact,
  createDeliverable,
  createEmptyGraph,
  createFixture,
  createGate,
  createSpace,
  createTask,
  deriveGraphState,
  type EntityId,
  type EntityType,
  type IsoTimestamp,
  type MutationContext,
  type TimelineEntry,
} from "../../domain";
import {
  CasaOpsAppContext,
  type CasaOpsAppContextValue,
  type RestoredTimelineDraft,
} from "../state/context";
import {
  ActivityTimelineSection,
  type ActivityTimelineSectionProps,
} from "./ActivityTimelineSection";

function unwrap<T>(result: { readonly ok: true; readonly value: T } | { readonly ok: false }): T {
  if (!result.ok) {
    throw new Error("Expected domain mutation to succeed in test fixture");
  }
  return result.value;
}

function makeCtx(prefix: string, now: IsoTimestamp): MutationContext {
  let seq = 0;
  return {
    now,
    nextId: () => {
      seq += 1;
      return `${prefix}_${seq}`;
    },
  };
}

function mockMatchMedia(isDesktop: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: isDesktop && query.includes("768px"),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function createMockAppContext(
  graph: CasaOpsGraph,
  overrides: Partial<CasaOpsAppContextValue> = {},
): CasaOpsAppContextValue {
  const nowIso: IsoTimestamp = "2026-04-10T12:00:00Z";
  const base = {
    graph,
    derived: deriveGraphState(graph, "2026-04-10"),
    today: "2026-04-10" as const,
    clock: () => nowIso,
    idGenerator: () => "gen_1",
    errorNotice: null,
    addNoteToEntity: vi.fn().mockResolvedValue(true),
    pushInspectEntity: vi.fn(),
    restoredTimelineDraft: null as RestoredTimelineDraft | null,
    clearRestoredTimelineDraft: vi.fn(),
  };

  return {
    ...base,
    ...overrides,
  } as CasaOpsAppContextValue;
}

function renderTimeline(props: ActivityTimelineSectionProps, ctxValue: CasaOpsAppContextValue) {
  return render(
    <CasaOpsAppContext.Provider value={ctxValue}>
      <ActivityTimelineSection {...props} />
    </CasaOpsAppContext.Provider>,
  );
}

function buildAllSixEntitiesGraph(): {
  graph: CasaOpsGraph;
  ids: Record<EntityType, { id: EntityId; title: string }>;
} {
  let graph = createEmptyGraph();
  const ctx = makeCtx("e", "2026-04-10T10:00:00Z");

  const space = unwrap(createSpace(graph, { title: "Guest Bath" }, ctx));
  graph = space.graph;
  const gate = unwrap(
    createGate(graph, { title: "City Permit", priority: "P1", ball_in_court: "external" }, ctx),
  );
  graph = gate.graph;
  const deliv = unwrap(createDeliverable(graph, { title: "Tile Shower", priority: "P1" }, ctx));
  graph = deliv.graph;
  const task = unwrap(
    createTask(
      graph,
      { title: "Request Tile Quote", priority: "P2", execution_type: "outreach" },
      ctx,
    ),
  );
  graph = task.graph;
  const bundle = unwrap(
    createBundle(graph, { title: "Bath Plumbing Combo", kind: "vendor_quote" }, ctx),
  );
  graph = bundle.graph;
  const contact = unwrap(
    createContact(graph, { name: "Northstar Plumbing", role_or_trade: "Plumber" }, ctx),
  );
  graph = contact.graph;
  const fixture = unwrap(
    createFixture(
      graph,
      { title: "Main Sink", kind: "plumbing_fixture", space_id: space.entity.id },
      ctx,
    ),
  );
  graph = fixture.graph;

  return {
    graph,
    ids: {
      space: { id: space.entity.id, title: space.entity.title },
      gate: { id: gate.entity.id, title: gate.entity.title },
      deliverable: { id: deliv.entity.id, title: deliv.entity.title },
      task: { id: task.entity.id, title: task.entity.title },
      bundle: { id: bundle.entity.id, title: bundle.entity.title },
      contact: { id: contact.entity.id, title: contact.entity.name },
      fixture: { id: fixture.entity.id, title: fixture.entity.title },
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ActivityTimelineSection — composer, shortcuts, undo restore, drafts & pagination (AC-7)", () => {
  it("renders entity-specific placeholders, permanence cues, and posts notes across all 6 entity types", async () => {
    mockMatchMedia(true);
    const { graph, ids } = buildAllSixEntitiesGraph();

    const expectations: readonly {
      type: EntityType;
      placeholder: string;
      permanence: string;
    }[] = [
      {
        type: "space",
        placeholder: "Add an update, measurement note, or comment…",
        permanence: "Notes lock after Undo — post a follow-up note to correct later.",
      },
      {
        type: "gate",
        placeholder: "Log an approval update, ticket reply, or status check…",
        permanence: "Notes lock after Undo — post a follow-up note to correct later.",
      },
      {
        type: "deliverable",
        placeholder: "Add an update, measurement note, or comment…",
        permanence: "Notes lock after Undo — post a follow-up note to correct later.",
      },
      {
        type: "task",
        placeholder: "Add an update, measurement note, or comment…",
        permanence: "Notes lock after Undo — post a follow-up note to correct later.",
      },
      {
        type: "bundle",
        placeholder: "Add an update, measurement note, or comment…",
        permanence: "Notes lock after Undo — post a follow-up note to correct later.",
      },
      {
        type: "contact",
        placeholder: "Log a call, quote, message, or note for Northstar Plumbing…",
        permanence:
          "Posts a direct note on Northstar Plumbing. Notes lock after Undo — post a follow-up note to correct later.",
      },
    ];

    for (const item of expectations) {
      const addNoteToEntity = vi.fn().mockResolvedValue(true);
      const ctxValue = createMockAppContext(graph, { addNoteToEntity });
      const { unmount } = renderTimeline(
        {
          entityId: ids[item.type].id,
          entityType: item.type,
          entityTitle: ids[item.type].title,
        },
        ctxValue,
      );

      const textarea = screen.getByPlaceholderText(item.placeholder);
      expect(screen.getByText(item.permanence)).toBeInTheDocument();

      const postButton = screen.getByRole("button", { name: "Post" });
      expect(postButton).toBeDisabled();

      // Whitespace-only remains disabled
      fireEvent.change(textarea, { target: { value: "   \n\t  " } });
      expect(postButton).toBeDisabled();

      // Valid text enables Post and submits trimmed text with source: "timeline"
      fireEvent.change(textarea, { target: { value: "  Confirmed dimensions  " } });
      expect(postButton).toBeEnabled();
      fireEvent.click(postButton);

      await waitFor(() => {
        expect(addNoteToEntity).toHaveBeenCalledWith(ids[item.type].id, "Confirmed dimensions", {
          source: "timeline",
        });
      });

      expect((textarea as HTMLTextAreaElement).value).toBe("");
      unmount();
    }
  });

  it("supports Cmd/Ctrl+Enter on desktop, newline on mobile, and Escape blurs composer without bubbling to drawer", async () => {
    mockMatchMedia(true);
    const { graph, ids } = buildAllSixEntitiesGraph();
    const addNoteToEntity = vi.fn().mockResolvedValue(true);
    const ctxValue = createMockAppContext(graph, { addNoteToEntity });

    const parentKeyDown = vi.fn();
    const { unmount } = render(
      <div role="dialog" onKeyDown={parentKeyDown}>
        <CasaOpsAppContext.Provider value={ctxValue}>
          <ActivityTimelineSection
            entityId={ids.task.id}
            entityType="task"
            entityTitle={ids.task.title}
          />
        </CasaOpsAppContext.Provider>
      </div>,
    );

    const textarea = screen.getByRole("textbox");
    textarea.focus();
    expect(document.activeElement).toBe(textarea);

    // Escape blurs composer and stops propagation so drawer stays open
    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(document.activeElement).not.toBe(textarea);
    expect(parentKeyDown).not.toHaveBeenCalled();

    // Plain Enter does not submit
    fireEvent.change(textarea, { target: { value: "Line 1" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(addNoteToEntity).not.toHaveBeenCalled();

    // Ctrl+Enter submits on desktop
    fireEvent.keyDown(textarea, { key: "Enter", ctrlKey: true });
    await waitFor(() => {
      expect(addNoteToEntity).toHaveBeenCalledWith(ids.task.id, "Line 1", { source: "timeline" });
    });

    unmount();

    // Mobile (< 768px): Ctrl+Enter does not auto-submit
    mockMatchMedia(false);
    const mobileAdd = vi.fn().mockResolvedValue(true);
    renderTimeline(
      { entityId: ids.task.id, entityType: "task", entityTitle: ids.task.title },
      createMockAppContext(graph, { addNoteToEntity: mobileAdd }),
    );
    const mobileTextarea = screen.getByRole("textbox");
    fireEvent.change(mobileTextarea, { target: { value: "Mobile draft" } });
    fireEvent.keyDown(mobileTextarea, { key: "Enter", ctrlKey: true });
    expect(mobileAdd).not.toHaveBeenCalled();
  });

  it("preserves draft text across SNAPSHOT_UPDATED and entityId back-stack push/pop, notifying dirty callbacks", () => {
    mockMatchMedia(true);
    const { graph, ids } = buildAllSixEntitiesGraph();
    const onDirtyChange = vi.fn();
    const onDraftTextChange = vi.fn();
    const ctx1 = createMockAppContext(graph);

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={ctx1}>
        <ActivityTimelineSection
          entityId={ids.task.id}
          entityType="task"
          entityTitle={ids.task.title}
          onDirtyChange={onDirtyChange}
          onDraftTextChange={onDraftTextChange}
        />
      </CasaOpsAppContext.Provider>,
    );

    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "Draft quote notes" } });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    expect(onDraftTextChange).toHaveBeenLastCalledWith("Draft quote notes");

    // Simulate SNAPSHOT_UPDATED with a new graph reference
    const syncedGraph: CasaOpsGraph = { ...graph, timeline: [...graph.timeline] };
    rerender(
      <CasaOpsAppContext.Provider value={createMockAppContext(syncedGraph)}>
        <ActivityTimelineSection
          entityId={ids.task.id}
          entityType="task"
          entityTitle={ids.task.title}
          onDirtyChange={onDirtyChange}
          onDraftTextChange={onDraftTextChange}
        />
      </CasaOpsAppContext.Provider>,
    );
    expect(textarea.value).toBe("Draft quote notes");

    // Push linked entity onto drawer back-stack
    rerender(
      <CasaOpsAppContext.Provider value={createMockAppContext(syncedGraph)}>
        <ActivityTimelineSection
          entityId={ids.gate.id}
          entityType="gate"
          entityTitle={ids.gate.title}
          onDirtyChange={onDirtyChange}
          onDraftTextChange={onDraftTextChange}
        />
      </CasaOpsAppContext.Provider>,
    );
    expect(textarea.value).toBe("");
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    expect(onDraftTextChange).toHaveBeenLastCalledWith("");

    // Pop back to original task -> draft restored!
    rerender(
      <CasaOpsAppContext.Provider value={createMockAppContext(syncedGraph)}>
        <ActivityTimelineSection
          entityId={ids.task.id}
          entityType="task"
          entityTitle={ids.task.title}
          onDirtyChange={onDirtyChange}
          onDraftTextChange={onDraftTextChange}
        />
      </CasaOpsAppContext.Provider>,
    );
    expect(textarea.value).toBe("Draft quote notes");
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    expect(onDraftTextChange).toHaveBeenLastCalledWith("Draft quote notes");
  });

  it("restores undone note text into focused composer and clears restoredTimelineDraft", async () => {
    mockMatchMedia(true);
    const { graph, ids } = buildAllSixEntitiesGraph();
    const clearRestoredTimelineDraft = vi.fn();

    const ctxValue = createMockAppContext(graph, {
      restoredTimelineDraft: {
        entityId: ids.task.id,
        text: "Typo to fix fast",
        seq: 1,
      },
      clearRestoredTimelineDraft,
    });

    renderTimeline(
      { entityId: ids.task.id, entityType: "task", entityTitle: ids.task.title },
      ctxValue,
    );

    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await waitFor(() => {
      expect(textarea.value).toBe("Typo to fix fast");
    });
    expect(document.activeElement).toBe(textarea);
    expect(clearRestoredTimelineDraft).toHaveBeenCalledTimes(1);
  });

  it("surfaces inline error without clearing typed text if posting fails", async () => {
    mockMatchMedia(true);
    const { graph, ids } = buildAllSixEntitiesGraph();
    const addNoteToEntity = vi.fn().mockResolvedValue(false);
    const ctxValue = createMockAppContext(graph, {
      addNoteToEntity,
      errorNotice: "Note text cannot be empty.",
    });

    renderTimeline(
      { entityId: ids.task.id, entityType: "task", entityTitle: ids.task.title },
      ctxValue,
    );

    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "Keep this text" } });
    fireEvent.click(screen.getByRole("button", { name: "Post" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Note text cannot be empty.");
    });
    expect(textarea.value).toBe("Keep this text");
  });

  it("reads asynchronous DomainError errorNotice updates after addNoteToEntity returns false and clears on edit or entity switch", async () => {
    mockMatchMedia(true);
    const { graph, ids } = buildAllSixEntitiesGraph();

    let resolveSubmit: ((ok: boolean) => void) | undefined;
    const addNoteToEntity = vi.fn().mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveSubmit = resolve;
        }),
    );

    const { rerender } = render(
      <CasaOpsAppContext.Provider
        value={createMockAppContext(graph, { addNoteToEntity, errorNotice: null })}
      >
        <ActivityTimelineSection
          entityId={ids.task.id}
          entityType="task"
          entityTitle={ids.task.title}
        />
      </CasaOpsAppContext.Provider>,
    );

    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "Pending async failure" } });
    fireEvent.click(screen.getByRole("button", { name: "Post" }));

    // Simulate CasaOpsAppProvider updating errorNotice asynchronously while commit fails
    rerender(
      <CasaOpsAppContext.Provider
        value={createMockAppContext(graph, {
          addNoteToEntity,
          errorNotice: "Entity was deleted before saving note.",
        })}
      >
        <ActivityTimelineSection
          entityId={ids.task.id}
          entityType="task"
          entityTitle={ids.task.title}
        />
      </CasaOpsAppContext.Provider>,
    );

    resolveSubmit?.(false);

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Entity was deleted before saving note.");
    });
    expect(textarea.value).toBe("Pending async failure");

    // Subsequent draft edit clears the inline error
    fireEvent.change(textarea, { target: { value: "Edited after failure" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // Trigger failure again, then switch entity to verify error clears on entity switch
    const failingAgain = vi.fn().mockResolvedValue(false);
    rerender(
      <CasaOpsAppContext.Provider
        value={createMockAppContext(graph, {
          addNoteToEntity: failingAgain,
          errorNotice: "Entity was deleted before saving note.",
        })}
      >
        <ActivityTimelineSection
          entityId={ids.task.id}
          entityType="task"
          entityTitle={ids.task.title}
        />
      </CasaOpsAppContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Entity was deleted before saving note.");
    });

    rerender(
      <CasaOpsAppContext.Provider
        value={createMockAppContext(graph, {
          addNoteToEntity: failingAgain,
          errorNotice: "Entity was deleted before saving note.",
        })}
      >
        <ActivityTimelineSection
          entityId={ids.gate.id}
          entityType="gate"
          entityTitle={ids.gate.title}
        />
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("renders zero edit/delete buttons, paginates beyond 20 entries, and supports All / Notes only filter", () => {
    mockMatchMedia(true);
    const { graph: baseGraph, ids } = buildAllSixEntitiesGraph();

    const entries: TimelineEntry[] = [];
    for (let i = 1; i <= 24; i += 1) {
      const minute = String(i).padStart(2, "0");
      entries.push({
        id: `tl_note_${i}`,
        entity_id: ids.task.id,
        created_at: `2026-04-10T10:${minute}:00Z`,
        kind: "note",
        text: `Timeline note #${i}`,
      });
    }
    entries.push({
      id: "tl_sys_latest",
      entity_id: ids.task.id,
      created_at: "2026-04-10T11:50:00Z",
      kind: "system",
      event: {
        type: "status_changed",
        from_status: "todo",
        to_status: "in_progress",
      },
    });

    const graph: CasaOpsGraph = { ...baseGraph, timeline: entries };
    const ctxValue = createMockAppContext(graph);

    renderTimeline(
      {
        entityId: ids.task.id,
        entityType: "task",
        entityTitle: ids.task.title,
        composerAccessorySlot: <span data-testid="composer-slot">Slot</span>,
        entryFooterSlot: (entryId) => <span data-testid={`footer-${entryId}`}>Footer</span>,
      },
      ctxValue,
    );

    // Zero edit/delete buttons
    expect(screen.queryByRole("button", { name: /edit/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /delete/i })).not.toBeInTheDocument();

    // Slots rendered
    expect(screen.getByTestId("composer-slot")).toBeInTheDocument();
    expect(screen.getByTestId("footer-tl_sys_latest")).toBeInTheDocument();

    // 25 total entries -> shows newest 20 and button for 5 more
    expect(screen.getByText("Status changed from To Do to In Progress")).toBeInTheDocument();
    expect(screen.getByText("Timeline note #24")).toBeInTheDocument();
    expect(screen.getByText("Timeline note #6")).toBeInTheDocument();
    expect(screen.queryByText("Timeline note #5")).not.toBeInTheDocument();

    const showOlderBtn = screen.getByRole("button", { name: "Show older updates (5 more)" });
    fireEvent.click(showOlderBtn);
    expect(screen.getByText("Timeline note #1")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Show older updates/i })).not.toBeInTheDocument();

    // Filter to Notes only -> hides system event and resets pagination to 20 (24 notes -> 4 more)
    fireEvent.click(screen.getByRole("button", { name: "Notes only" }));
    expect(screen.queryByText("Status changed from To Do to In Progress")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show older updates (4 more)" })).toBeInTheDocument();
  });

  it("hides All / Notes only filter pill when only notes exist", () => {
    mockMatchMedia(true);
    const { graph: baseGraph, ids } = buildAllSixEntitiesGraph();
    const noted = unwrap(
      addTimelineNote(baseGraph, ids.task.id, "Only a note", makeCtx("n", "2026-04-10T11:00:00Z")),
    );

    renderTimeline(
      { entityId: ids.task.id, entityType: "task", entityTitle: ids.task.title },
      createMockAppContext(noted.graph),
    );

    expect(screen.queryByRole("button", { name: "Notes only" })).not.toBeInTheDocument();
  });
});

describe("ActivityTimelineSection — Contact aggregation, chips, timestamps & empty states (AC-8)", () => {
  it("renders Contact All Linked Activity vs Direct Notes Only with source chips, scope captions, and Notes only filter", () => {
    mockMatchMedia(true);
    let graph = createEmptyGraph();
    const ctx = makeCtx("c", "2026-04-10T09:00:00Z");

    const contact = unwrap(createContact(graph, { name: "Ridgeway Glazing" }, ctx));
    graph = contact.graph;
    const linkedTask = unwrap(
      createTask(
        graph,
        { title: "Request Glazing Quotes", priority: "P1", execution_type: "outreach" },
        ctx,
      ),
    );
    graph = linkedTask.graph;
    const bundle = unwrap(
      createBundle(graph, { title: "Glazing Combo", kind: "vendor_quote" }, ctx),
    );
    graph = bundle.graph;
    const rejectedBundle = unwrap(
      createBundle(graph, { title: "Rejected Combo", kind: "vendor_quote" }, ctx),
    );
    graph = rejectedBundle.graph;
    const bundleOnlyTask = unwrap(
      createTask(
        graph,
        { title: "Bundle Inherited Only Task", priority: "P2", execution_type: "vendor" },
        ctx,
      ),
    );
    graph = bundleOnlyTask.graph;

    graph = unwrap(addHasContact(graph, linkedTask.entity.id, contact.entity.id)).graph;
    graph = unwrap(addHasContact(graph, bundle.entity.id, contact.entity.id, "selected")).graph;
    graph = unwrap(
      addHasContact(graph, rejectedBundle.entity.id, contact.entity.id, "rejected"),
    ).graph;
    graph = unwrap(addInBundle(graph, bundleOnlyTask.entity.id, bundle.entity.id)).graph;

    const timeline: TimelineEntry[] = [
      {
        id: "tl_direct",
        entity_id: contact.entity.id,
        created_at: "2026-04-10T11:55:00Z",
        kind: "note",
        text: "Spoke with estimator about lead time.",
      },
      {
        id: "tl_linked_sys",
        entity_id: linkedTask.entity.id,
        created_at: "2026-04-10T11:40:00Z",
        kind: "system",
        event: {
          type: "status_changed",
          from_status: "todo",
          to_status: "in_progress",
        },
      },
      {
        id: "tl_bundle_note",
        entity_id: bundle.entity.id,
        created_at: "2026-04-10T11:30:00Z",
        kind: "note",
        text: "Bundle quote PDF received.",
      },
      {
        id: "tl_rejected_note",
        entity_id: rejectedBundle.entity.id,
        created_at: "2026-04-10T11:20:00Z",
        kind: "note",
        text: "Should be excluded from rejected bundle.",
      },
      {
        id: "tl_inherited_only",
        entity_id: bundleOnlyTask.entity.id,
        created_at: "2026-04-10T11:10:00Z",
        kind: "note",
        text: "Should be excluded because only bundle-inherited.",
      },
    ];
    graph = { ...graph, timeline };

    const pushInspectEntity = vi.fn();
    renderTimeline(
      {
        entityId: contact.entity.id,
        entityType: "contact",
        entityTitle: contact.entity.name,
      },
      createMockAppContext(graph, { pushInspectEntity }),
    );

    // Tablist defaults to All Linked Activity
    const allTab = screen.getByRole("tab", { name: "All Linked Activity" });
    const directTab = screen.getByRole("tab", { name: "Direct Notes Only" });
    expect(allTab).toHaveAttribute("aria-selected", "true");
    expect(directTab).toHaveAttribute("aria-selected", "false");

    // Verbatim scope caption for All Linked Activity
    expect(screen.getByText(/Directly linked items only — open any/i)).toBeInTheDocument();
    expect(screen.getByText(/Pin to contact/i)).toBeInTheDocument();

    // Includes direct + directly linked task + non-rejected bundle; excludes rejected & bundle-only
    expect(screen.getByText("Spoke with estimator about lead time.")).toBeInTheDocument();
    expect(screen.getByText("Direct note")).toBeInTheDocument();
    expect(screen.getByText("Status changed from To Do to In Progress")).toBeInTheDocument();
    expect(screen.getByText("Bundle quote PDF received.")).toBeInTheDocument();
    expect(screen.queryByText("Should be excluded from rejected bundle.")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Should be excluded because only bundle-inherited."),
    ).not.toBeInTheDocument();

    // Clicking source attribution chip pushes source entity onto drawer back-stack
    fireEvent.click(screen.getByRole("button", { name: "Task · Request Glazing Quotes" }));
    expect(pushInspectEntity).toHaveBeenCalledWith(linkedTask.entity.id);

    // Notes only filter works on Contact All Linked Activity
    fireEvent.click(screen.getByRole("button", { name: "Notes only" }));
    expect(screen.queryByText("Status changed from To Do to In Progress")).not.toBeInTheDocument();
    expect(screen.getByText("Spoke with estimator about lead time.")).toBeInTheDocument();
    expect(screen.getByText("Bundle quote PDF received.")).toBeInTheDocument();

    // Switch to Direct Notes Only
    fireEvent.click(directTab);
    expect(directTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Notes saved directly on Ridgeway Glazing only.")).toBeInTheDocument();
    expect(screen.getByText("Spoke with estimator about lead time.")).toBeInTheDocument();
    expect(screen.queryByText("Bundle quote PDF received.")).not.toBeInTheDocument();
  });

  it("renders Contact empty states with 1-tap switch buttons", () => {
    mockMatchMedia(true);
    let graph = createEmptyGraph();
    const ctx = makeCtx("ce", "2026-04-10T09:00:00Z");

    const contact = unwrap(createContact(graph, { name: "Summit Electric" }, ctx));
    graph = contact.graph;
    const task = unwrap(
      createTask(
        graph,
        { title: "Check Panel Capacity", priority: "P1", execution_type: "vendor" },
        ctx,
      ),
    );
    graph = task.graph;
    graph = unwrap(addHasContact(graph, task.entity.id, contact.entity.id)).graph;

    // 1. Contact with 0 updates total
    const { rerender } = render(
      <CasaOpsAppContext.Provider value={createMockAppContext(graph)}>
        <ActivityTimelineSection
          entityId={contact.entity.id}
          entityType="contact"
          entityTitle={contact.entity.name}
        />
      </CasaOpsAppContext.Provider>,
    );
    expect(
      screen.getByText("No updates yet — log a call, quote, or note above."),
    ).toBeInTheDocument();

    // 2. Add 2 linked updates, 0 direct notes -> switch to Direct Notes Only -> 1-tap switch back
    const withLinkedUpdates: CasaOpsGraph = {
      ...graph,
      timeline: [
        {
          id: "tl_l1",
          entity_id: task.entity.id,
          created_at: "2026-04-10T11:00:00Z",
          kind: "note",
          text: "Linked note 1",
        },
        {
          id: "tl_l2",
          entity_id: task.entity.id,
          created_at: "2026-04-10T11:30:00Z",
          kind: "system",
          event: { type: "status_changed", from_status: "todo", to_status: "in_progress" },
        },
      ],
    };

    rerender(
      <CasaOpsAppContext.Provider value={createMockAppContext(withLinkedUpdates)}>
        <ActivityTimelineSection
          entityId={contact.entity.id}
          entityType="contact"
          entityTitle={contact.entity.name}
        />
      </CasaOpsAppContext.Provider>,
    );

    fireEvent.click(screen.getByRole("tab", { name: "Direct Notes Only" }));
    expect(screen.getByText("No direct notes on Summit Electric yet.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "View 2 updates from linked items" }));
    expect(screen.getByRole("tab", { name: "All Linked Activity" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByText("Linked note 1")).toBeInTheDocument();
  });

  it("renders discovery_expanded inline +K more chip expansion, muted deleted count, and <time> precision", () => {
    mockMatchMedia(true);
    let graph = createEmptyGraph();
    const ctx = makeCtx("dx", "2026-04-10T09:00:00Z");

    const discovery = unwrap(
      createTask(
        graph,
        { title: "Scope Kitchen Lighting", priority: "P1", execution_type: "discovery" },
        ctx,
      ),
    );
    graph = discovery.graph;

    const spawnedIds: EntityId[] = [];
    for (const title of [
      "Pick Recessed Cans",
      "Order Dimmer Switches",
      "Book Electrician",
      "Patch Ceiling",
    ]) {
      const t = unwrap(createTask(graph, { title, priority: "P2", execution_type: "diy" }, ctx));
      graph = t.graph;
      spawnedIds.push(t.entity.id);
    }

    graph = {
      ...graph,
      timeline: [
        {
          id: "tl_exp",
          entity_id: discovery.entity.id,
          created_at: "2026-04-10T11:55:00Z",
          kind: "system",
          event: {
            type: "discovery_expanded",
            spawned_ids: [...spawnedIds, "deleted_spawn_x"],
          },
        },
      ],
    };

    const pushInspectEntity = vi.fn();
    renderTimeline(
      {
        entityId: discovery.entity.id,
        entityType: "task",
        entityTitle: discovery.entity.title,
      },
      createMockAppContext(graph, { pushInspectEntity }),
    );

    // <time> element has exact ISO dateTime and title
    const timeEl = screen.getByText("5m ago");
    expect(timeEl.tagName).toBe("TIME");
    expect(timeEl).toHaveAttribute("datetime", "2026-04-10T11:55:00Z");
    expect(timeEl).toHaveAttribute("title", "2026-04-10T11:55:00Z");

    // 3 visible chips + "+1 more" + "(1 deleted)"
    expect(screen.getByRole("button", { name: "Pick Recessed Cans" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Order Dimmer Switches" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Book Electrician" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Patch Ceiling" })).not.toBeInTheDocument();
    expect(screen.getByText("(1 deleted)")).toBeInTheDocument();

    // Expand "+1 more" inline and click the 4th chip
    fireEvent.click(screen.getByRole("button", { name: "+1 more" }));
    const fourthChip = screen.getByRole("button", { name: "Patch Ceiling" });
    fireEvent.click(fourthChip);
    expect(pushInspectEntity).toHaveBeenCalledWith(spawnedIds[3]);
  });

  it("renders Notes only empty state with switch to All button if last note disappears while filtered", () => {
    mockMatchMedia(true);
    const { graph: baseGraph, ids } = buildAllSixEntitiesGraph();

    const withBoth: CasaOpsGraph = {
      ...baseGraph,
      timeline: [
        {
          id: "tl_n1",
          entity_id: ids.task.id,
          created_at: "2026-04-10T11:50:00Z",
          kind: "note",
          text: "Temporary note",
        },
        {
          id: "tl_s1",
          entity_id: ids.task.id,
          created_at: "2026-04-10T11:40:00Z",
          kind: "system",
          event: { type: "status_changed", from_status: "todo", to_status: "in_progress" },
        },
        {
          id: "tl_s2",
          entity_id: ids.task.id,
          created_at: "2026-04-10T11:45:00Z",
          kind: "system",
          event: { type: "ball_in_court_flipped", from_owner: "me", to_owner: "external" },
        },
      ],
    };

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={createMockAppContext(withBoth)}>
        <ActivityTimelineSection
          entityId={ids.task.id}
          entityType="task"
          entityTitle={ids.task.title}
        />
      </CasaOpsAppContext.Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Notes only" }));
    expect(screen.getByText("Temporary note")).toBeInTheDocument();

    // Simulate Undo removing the note while still on Notes only
    const onlySystem: CasaOpsGraph = {
      ...baseGraph,
      timeline: withBoth.timeline.filter((e) => e.kind === "system"),
    };
    rerender(
      <CasaOpsAppContext.Provider value={createMockAppContext(onlySystem)}>
        <ActivityTimelineSection
          entityId={ids.task.id}
          entityType="task"
          entityTitle={ids.task.title}
        />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByText(/No written notes yet/i)).toBeInTheDocument();
    expect(screen.getByText(/2 status updates/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "switch to All" }));
    expect(screen.getByText("Status changed from To Do to In Progress")).toBeInTheDocument();
  });

  it("renders companion note above same-timestamp system event and opens live chips via pushInspectEntity", () => {
    mockMatchMedia(true);
    const { graph: baseGraph, ids } = buildAllSixEntitiesGraph();
    const graph: CasaOpsGraph = {
      ...baseGraph,
      timeline: [
        {
          id: "tl_sys",
          entity_id: ids.task.id,
          created_at: "2026-04-10T11:00:00Z",
          kind: "system",
          event: {
            type: "prerequisite_canceled",
            prerequisite_id: ids.gate.id,
            prerequisite_title: ids.gate.title,
          },
        },
        {
          id: "tl_companion",
          entity_id: ids.task.id,
          created_at: "2026-04-10T11:00:00Z",
          kind: "note",
          text: "Companion note at identical timestamp",
        },
      ],
    };

    const pushInspectEntity = vi.fn();
    renderTimeline(
      { entityId: ids.task.id, entityType: "task", entityTitle: ids.task.title },
      createMockAppContext(graph, { pushInspectEntity }),
    );

    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("Companion note at identical timestamp");
    expect(items[1]).toHaveTextContent(
      'Prerequisite "City Permit" was canceled — verify whether scope or dependencies changed',
    );

    fireEvent.click(screen.getByRole("button", { name: "City Permit" }));
    expect(pushInspectEntity).toHaveBeenCalledWith(ids.gate.id);
  });

  it("handles rejected addNoteToEntity errors and Meta+Enter submit on desktop", async () => {
    mockMatchMedia(true);
    const { graph, ids } = buildAllSixEntitiesGraph();
    const addNoteToEntity = vi.fn().mockRejectedValue(new Error("Storage unavailable"));

    renderTimeline(
      { entityId: ids.task.id, entityType: "task", entityTitle: ids.task.title },
      createMockAppContext(graph, { addNoteToEntity }),
    );

    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "Retry this note" } });
    fireEvent.keyDown(textarea, { key: "Enter", metaKey: true });

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Storage unavailable");
    });
    expect(textarea.value).toBe("Retry this note");
  });
});
