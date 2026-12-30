import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type CasaOpsGraph, createEmptyGraph, deriveGraphState } from "../../domain";
import { DEFAULT_NOW, DEFAULT_TODAY } from "../../test/domainFixtures";
import { createMockAppContext, mockViewport } from "../../test/uiTestHelpers";
import { CasaOpsAppContext } from "../state/context";
import { QuickContactSheet } from "./QuickContactSheet";

function buildContactGraph(): CasaOpsGraph {
  const graph = createEmptyGraph();
  const ts = DEFAULT_NOW;

  return {
    ...graph,
    bundles: {
      bn_elec: {
        id: "bn_elec",
        title: "Electrical Quote",
        description: "",
        kind: "vendor_quote",
        notes: "",
        created_at: ts,
        updated_at: ts,
      },
      bn_plumb: {
        id: "bn_plumb",
        title: "Plumbing Bids",
        description: "",
        kind: "vendor_quote",
        notes: "",
        created_at: ts,
        updated_at: ts,
      },
    },
    contacts: {
      ct_alex: {
        id: "ct_alex",
        name: "Alex Rivera",
        role_or_trade: "Electrician",
        phone: "+1 (555) 234-5678",
        email: "alex@example.test",
        notes: "",
        created_at: ts,
        updated_at: ts,
      },
      ct_pat: {
        id: "ct_pat",
        name: "Pat Kim",
        role_or_trade: "Plumber",
        phone: "+1 (555) 876-5432",
        email: "",
        notes: "",
        created_at: ts,
        updated_at: ts,
      },
      ct_sam: {
        id: "ct_sam",
        name: "Sam Lee",
        role_or_trade: "Plumber",
        phone: "",
        email: "sam@example.test",
        notes: "",
        created_at: ts,
        updated_at: ts,
      },
      ct_empty: {
        id: "ct_empty",
        name: "Jordan Taylor",
        role_or_trade: "Inspector",
        phone: "",
        email: "",
        notes: "",
        created_at: ts,
        updated_at: ts,
      },
    },
    tasks: {
      tk_inherited: {
        id: "tk_inherited",
        title: "Confirm panel capacity",
        status: "todo",
        priority: "P1",
        execution_type: "outreach",
        ball_in_court: "external",
        parent_id: null,
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
      tk_multi: {
        id: "tk_multi",
        title: "Compare rough-in quotes",
        status: "todo",
        priority: "P2",
        execution_type: "outreach",
        ball_in_court: "me",
        parent_id: null,
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
      tk_no_channel: {
        id: "tk_no_channel",
        title: "Schedule walkthrough",
        status: "todo",
        priority: "P2",
        execution_type: "outreach",
        ball_in_court: "external",
        parent_id: null,
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
      tk_none: {
        id: "tk_none",
        title: "Find drywall crew",
        status: "todo",
        priority: "P2",
        execution_type: "outreach",
        ball_in_court: "external",
        parent_id: null,
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
    },
    edges: {
      depends_on: [],
      advances: [],
      fulfills: [],
      in_space: [],
      in_bundle: [
        { entity_id: "tk_inherited", bundle_id: "bn_elec" },
        { entity_id: "tk_multi", bundle_id: "bn_plumb" },
      ],
      has_contact: [
        { entity_id: "bn_elec", contact_id: "ct_alex", role: "selected" },
        { entity_id: "bn_plumb", contact_id: "ct_pat", role: "candidate" },
        { entity_id: "bn_plumb", contact_id: "ct_sam", role: "candidate" },
        { entity_id: "tk_no_channel", contact_id: "ct_empty", role: null },
      ],
      targets: [],
    },
  };
}

describe("QuickContactSheet", () => {
  let restoreViewport: (() => void) | null = null;

  afterEach(() => {
    restoreViewport?.();
    restoreViewport = null;
  });

  it("renders mobile bottom sheet with safe links, keeps sheet open on Save to this task, and closes on channel click", async () => {
    restoreViewport = mockViewport("mobile");
    const graph = buildContactGraph();
    const linkContactToEntity = vi.fn(async () => true);
    const onClose = vi.fn();
    const ctx = createMockAppContext({ graph, linkContactToEntity });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <QuickContactSheet
          target={{ entityId: "tk_inherited", entityType: "task" }}
          onClose={onClose}
        />
      </CasaOpsAppContext.Provider>,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("data-presentation", "bottom-sheet");
    expect(screen.getByText("Alex Rivera")).toBeInTheDocument();
    expect(screen.getByText("Electrician")).toBeInTheDocument();
    expect(screen.getByText(/From Electrical Quote/)).toBeInTheDocument();

    const whatsappLink = screen.getByRole("link", { name: "WhatsApp" });
    expect(whatsappLink).toHaveAttribute("href", "https://wa.me/15552345678");
    expect(whatsappLink).toHaveAttribute("target", "_blank");
    expect(whatsappLink).toHaveAttribute("rel", "noopener noreferrer");

    const callLink = screen.getByRole("link", { name: "Call" });
    expect(callLink).toHaveAttribute("href", "tel:+15552345678");

    const emailLink = screen.getByRole("link", { name: "Email" });
    expect(emailLink).toHaveAttribute("href", "mailto:alex@example.test");

    // Save to this task keeps the sheet open and updates badge to Saved to task
    fireEvent.click(screen.getByRole("button", { name: "Save to this task" }));
    expect(linkContactToEntity).toHaveBeenCalledWith("tk_inherited", "ct_alex");
    await waitFor(() => {
      expect(screen.getByText("Saved to task")).toBeInTheDocument();
    });
    expect(onClose).not.toHaveBeenCalled();

    // Launching WhatsApp closes the sheet cleanly
    fireEvent.click(whatsappLink);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("renders desktop popover for multiple candidates with Open Bundle link and Escape close", () => {
    restoreViewport = mockViewport("desktop");
    const graph = buildContactGraph();
    const inspectEntity = vi.fn();
    const onClose = vi.fn();
    const ctx = createMockAppContext({ graph, inspectEntity });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <QuickContactSheet
          target={{ entityId: "tk_multi", entityType: "task" }}
          onClose={onClose}
        />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByRole("dialog")).toHaveAttribute("data-presentation", "popover");
    expect(screen.getByText("Pat Kim")).toBeInTheDocument();
    expect(screen.getByText("Sam Lee")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Open Plumbing Bids/i }));
    expect(inspectEntity).toHaveBeenCalledWith("bn_plumb");
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("renders 0-channel fallback and Assign contact fallback when no contacts exist", () => {
    restoreViewport = mockViewport("mobile");
    const graph = buildContactGraph();
    const inspectEntity = vi.fn();
    const onClose = vi.fn();
    const ctx = createMockAppContext({ graph, inspectEntity });

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <QuickContactSheet
          target={{ entityId: "tk_no_channel", entityType: "task" }}
          onClose={onClose}
        />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByText("No phone or email saved for Jordan Taylor")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Open Jordan Taylor/i }));
    expect(inspectEntity).toHaveBeenCalledWith("ct_empty");

    rerender(
      <CasaOpsAppContext.Provider value={ctx}>
        <QuickContactSheet target={{ entityId: "tk_none", entityType: "task" }} onClose={onClose} />
      </CasaOpsAppContext.Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Assign contact" }));
    expect(inspectEntity).toHaveBeenCalledWith("tk_none", "contacts");
  });

  it("returns null when target is null", () => {
    const ctx = createMockAppContext();
    const { container } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <QuickContactSheet target={null} onClose={vi.fn()} />
      </CasaOpsAppContext.Provider>,
    );
    expect(container.firstChild).toBeNull();
  });

  it("retains Saved to task badge and remaining candidates when linkContactToEntity mutates graph and recomputes derived state", async () => {
    restoreViewport = mockViewport("mobile");
    const onClose = vi.fn();

    function StatefulQuickContactHarness() {
      const [graph, setGraph] = useState<CasaOpsGraph>(() => buildContactGraph());
      const derivedRes = deriveGraphState(graph, DEFAULT_TODAY);
      if (!derivedRes.ok) {
        throw new Error(derivedRes.error.message);
      }

      const ctx = createMockAppContext({
        graph,
        derived: derivedRes.value,
        today: DEFAULT_TODAY,
        linkContactToEntity: async (entityId, contactId) => {
          setGraph((prev) => ({
            ...prev,
            edges: {
              ...prev.edges,
              has_contact: [
                ...prev.edges.has_contact,
                { entity_id: entityId, contact_id: contactId, role: null },
              ],
            },
          }));
          return true;
        },
      });

      return (
        <CasaOpsAppContext.Provider value={ctx}>
          <QuickContactSheet
            target={{ entityId: "tk_multi", entityType: "task" }}
            onClose={onClose}
          />
        </CasaOpsAppContext.Provider>
      );
    }

    render(<StatefulQuickContactHarness />);

    expect(screen.getByText("Pat Kim")).toBeInTheDocument();
    expect(screen.getByText("Sam Lee")).toBeInTheDocument();

    const saveButtons = screen.getAllByRole("button", { name: "Save to this task" });
    expect(saveButtons).toHaveLength(2);
    const firstSave = saveButtons[0];
    expect(firstSave).toBeDefined();
    if (firstSave !== undefined) {
      fireEvent.click(firstSave);
    }

    await waitFor(() => {
      expect(screen.getByText("Saved to task")).toBeInTheDocument();
    });
    // Remaining candidate stays visible and sheet remains open
    expect(screen.getByText("Pat Kim")).toBeInTheDocument();
    expect(screen.getByText("Sam Lee")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Save to this task" })).toHaveLength(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("attributes each contact to its owning bundle across multiple bundles", () => {
    restoreViewport = mockViewport("desktop");
    const base = buildContactGraph();
    const multiBundleGraph: CasaOpsGraph = {
      ...base,
      edges: {
        ...base.edges,
        in_bundle: [
          { entity_id: "tk_inherited", bundle_id: "bn_elec" },
          { entity_id: "tk_inherited", bundle_id: "bn_plumb" },
        ],
        has_contact: [
          { entity_id: "bn_elec", contact_id: "ct_alex", role: "selected" },
          { entity_id: "bn_plumb", contact_id: "ct_pat", role: "selected" },
        ],
      },
    };
    const ctx = createMockAppContext({ graph: multiBundleGraph });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <QuickContactSheet
          target={{ entityId: "tk_inherited", entityType: "task" }}
          onClose={vi.fn()}
        />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByText(/From Electrical Quote/)).toBeInTheDocument();
    expect(screen.getByText(/From Plumbing Bids/)).toBeInTheDocument();
  });
});
