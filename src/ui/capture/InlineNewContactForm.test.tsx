import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Contact } from "../../domain";
import { InlineNewContactForm } from "./InlineNewContactForm";
import type { PendingContactDraft } from "./types";

const EXISTING_CONTACTS: readonly Contact[] = [
  {
    id: "ct_alex",
    name: "Alex Rivera",
    role_or_trade: "Electrician",
    phone: "555-0101",
    email: "alex@example.test",
    notes: "Prefers text",
    created_at: "2026-10-01T10:00:00.000Z",
    updated_at: "2026-10-01T10:00:00.000Z",
  },
  {
    id: "ct_sam",
    name: "Sam Patel",
    role_or_trade: "Plumber",
    phone: "555-0102",
    email: "sam@example.test",
    notes: "",
    created_at: "2026-10-01T10:00:00.000Z",
    updated_at: "2026-10-01T10:00:00.000Z",
  },
];

describe("InlineNewContactForm (AC-4)", () => {
  it("auto-focuses Name, validates required Name, and stages all 5 fields with nextTempId", async () => {
    const user = userEvent.setup();
    const onSaveDraft = vi.fn();
    const onSelectExisting = vi.fn();
    const onCancel = vi.fn();
    const onDirtyChange = vi.fn();
    const nextTempId = vi.fn(() => "temp_ct_1");

    render(
      <InlineNewContactForm
        targetLabel="Task"
        existingContacts={EXISTING_CONTACTS}
        nextTempId={nextTempId}
        onSaveDraft={onSaveDraft}
        onSelectExisting={onSelectExisting}
        onCancel={onCancel}
        onDirtyChange={onDirtyChange}
      />,
    );

    const nameInput = screen.getByLabelText(/name/i);
    expect(nameInput).toHaveFocus();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);

    // Submitting with empty/whitespace name shows alert error and blocks submit
    await user.type(nameInput, "   ");
    await user.click(screen.getByRole("button", { name: /add to task/i }));

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(/name is required/i);
    expect(nameInput).toHaveAttribute("aria-describedby", expect.stringContaining(alert.id));
    expect(onSaveDraft).not.toHaveBeenCalled();
    expect(nameInput).toHaveFocus();

    // Fill all 5 fields and submit
    await user.clear(nameInput);
    await user.type(nameInput, "  Jordan Lee  ");
    await user.type(screen.getByLabelText(/role \/ trade/i), "  Tile Installer ");
    await user.type(screen.getByLabelText(/phone/i), " 555-0199 ");
    await user.type(screen.getByLabelText(/email/i), " jordan@example.test ");
    await user.type(screen.getByLabelText(/notes/i), " Gate code 4412, quoted $800 ");

    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    await user.click(screen.getByRole("button", { name: /add to task/i }));

    expect(nextTempId).toHaveBeenCalledTimes(1);
    expect(onSaveDraft).toHaveBeenCalledWith({
      tempId: "temp_ct_1",
      name: "Jordan Lee",
      role_or_trade: "Tile Installer",
      phone: "555-0199",
      email: "jordan@example.test",
      notes: "Gate code 4412, quoted $800",
    });
  });

  it("supports tap-to-edit via initialDraft, preserving tempId without calling nextTempId", async () => {
    const user = userEvent.setup();
    const initialDraft: PendingContactDraft = {
      tempId: "temp_ct_existing",
      name: "Casey Morgan",
      role_or_trade: "Painter",
      phone: "555-0140",
      email: "",
      notes: "Hallway touch-up",
    };
    const onSaveDraft = vi.fn();
    const onDirtyChange = vi.fn();
    const nextTempId = vi.fn(() => "temp_ct_unused");

    render(
      <InlineNewContactForm
        targetLabel="Gate"
        existingContacts={EXISTING_CONTACTS}
        initialDraft={initialDraft}
        nextTempId={nextTempId}
        onSaveDraft={onSaveDraft}
        onSelectExisting={vi.fn()}
        onCancel={vi.fn()}
        onDirtyChange={onDirtyChange}
      />,
    );

    const nameInput = screen.getByLabelText(/name/i);
    expect(nameInput).toHaveValue("Casey Morgan");
    expect(screen.getByLabelText(/role \/ trade/i)).toHaveValue("Painter");
    expect(screen.getByLabelText(/phone/i)).toHaveValue("555-0140");
    expect(screen.getByLabelText(/notes/i)).toHaveValue("Hallway touch-up");
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);

    await user.type(screen.getByLabelText(/email/i), "casey@example.test");
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    await user.click(screen.getByRole("button", { name: /save contact/i }));

    expect(nextTempId).not.toHaveBeenCalled();
    expect(onSaveDraft).toHaveBeenCalledWith({
      tempId: "temp_ct_existing",
      name: "Casey Morgan",
      role_or_trade: "Painter",
      phone: "555-0140",
      email: "casey@example.test",
      notes: "Hallway touch-up",
    });
  });

  it("shows non-blocking duplicate-name nudge with Select existing, while still allowing save", async () => {
    const user = userEvent.setup();
    const onSaveDraft = vi.fn();
    const onSelectExisting = vi.fn();

    render(
      <InlineNewContactForm
        targetLabel="Gate"
        existingContacts={EXISTING_CONTACTS}
        nextTempId={() => "temp_ct_2"}
        onSaveDraft={onSaveDraft}
        onSelectExisting={onSelectExisting}
        onCancel={vi.fn()}
      />,
    );

    const nameInput = screen.getByLabelText(/name/i);
    await user.type(nameInput, "  alex rivera ");

    expect(screen.getByText(/Alex Rivera/i)).toBeInTheDocument();
    expect(screen.getByText(/already in your Contacts/i)).toBeInTheDocument();

    // Clicking "Select existing" invokes onSelectExisting with the matching contact ID
    await user.click(screen.getByRole("button", { name: /select existing/i }));
    expect(onSelectExisting).toHaveBeenCalledWith("ct_alex");
    expect(onSaveDraft).not.toHaveBeenCalled();

    // Still non-blocking: submitting with duplicate name succeeds
    await user.click(screen.getByRole("button", { name: /add to gate/i }));
    expect(onSaveDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        tempId: "temp_ct_2",
        name: "alex rivera",
      }),
    );
  });

  it("closes immediately on Cancel or Escape when clean, stopping Escape propagation to Layer 4", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    const parentReactKeyDown = vi.fn();
    const parentWindowKeyDown = vi.fn();
    window.addEventListener("keydown", parentWindowKeyDown);

    try {
      const { rerender } = render(
        <div role="dialog" aria-label="Layer 4 Drawer" onKeyDown={parentReactKeyDown}>
          <InlineNewContactForm
            targetLabel="Task"
            existingContacts={EXISTING_CONTACTS}
            nextTempId={() => "temp_ct_3"}
            onSaveDraft={vi.fn()}
            onSelectExisting={vi.fn()}
            onCancel={onCancel}
          />
        </div>,
      );

      await user.keyboard("{Escape}");
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(parentReactKeyDown).not.toHaveBeenCalled();
      expect(parentWindowKeyDown).not.toHaveBeenCalled();

      rerender(
        <div role="dialog" aria-label="Layer 4 Drawer" onKeyDown={parentReactKeyDown}>
          <InlineNewContactForm
            targetLabel="Task"
            existingContacts={EXISTING_CONTACTS}
            nextTempId={() => "temp_ct_3"}
            onSaveDraft={vi.fn()}
            onSelectExisting={vi.fn()}
            onCancel={onCancel}
          />
        </div>,
      );

      await user.click(screen.getByRole("button", { name: /^cancel$/i }));
      expect(onCancel).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener("keydown", parentWindowKeyDown);
    }
  });

  it("enforces Layer 5 scoped dirty guard on Escape, Cancel, and close button without leaking Escape to Layer 4", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    const parentReactEscape = vi.fn();
    const parentWindowEscape = vi.fn();
    const handleWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        parentWindowEscape(event);
      }
    };
    window.addEventListener("keydown", handleWindowKeyDown);

    try {
      render(
        <div
          role="dialog"
          aria-label="Layer 4 Drawer"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              parentReactEscape(event);
            }
          }}
        >
          <InlineNewContactForm
            targetLabel="Task"
            existingContacts={EXISTING_CONTACTS}
            nextTempId={() => "temp_ct_4"}
            onSaveDraft={vi.fn()}
            onSelectExisting={vi.fn()}
            onCancel={onCancel}
          />
        </div>,
      );

      // Type into Notes to make form dirty
      await user.type(screen.getByLabelText(/notes/i), "Call after 2pm");

      // Press Escape -> shows scoped dirty confirmation, does NOT call onCancel or bubble to Layer 4
      await user.keyboard("{Escape}");
      expect(screen.getByText("Discard unsaved contact?")).toBeInTheDocument();
      expect(onCancel).not.toHaveBeenCalled();
      expect(parentReactEscape).not.toHaveBeenCalled();
      expect(parentWindowEscape).not.toHaveBeenCalled();

      // Clicking "Keep Editing" dismisses prompt and keeps typed notes
      await user.click(screen.getByRole("button", { name: "Keep Editing" }));
      expect(screen.queryByText("Discard unsaved contact?")).not.toBeInTheDocument();
      expect(screen.getByLabelText(/notes/i)).toHaveValue("Call after 2pm");
      expect(onCancel).not.toHaveBeenCalled();

      // Clicking close button triggers the same scoped dirty prompt
      await user.click(screen.getByRole("button", { name: /close new contact form/i }));
      expect(screen.getByText("Discard unsaved contact?")).toBeInTheDocument();

      // Pressing Escape while dirty prompt is visible dismisses prompt (keeps editing) without leaking
      await user.keyboard("{Escape}");
      expect(screen.queryByText("Discard unsaved contact?")).not.toBeInTheDocument();
      expect(onCancel).not.toHaveBeenCalled();
      expect(parentReactEscape).not.toHaveBeenCalled();
      expect(parentWindowEscape).not.toHaveBeenCalled();

      // Clicking Cancel -> Discard Contact invokes onCancel
      await user.click(screen.getByRole("button", { name: /^cancel$/i }));
      expect(screen.getByText("Discard unsaved contact?")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Discard Contact" }));
      expect(onCancel).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("keydown", handleWindowKeyDown);
    }
  });
});
