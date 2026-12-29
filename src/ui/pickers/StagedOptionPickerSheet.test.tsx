import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { StagedOptionPickerSheet } from "./StagedOptionPickerSheet";

describe("StagedOptionPickerSheet", () => {
  const options = [
    { id: "sp_1", label: "Kitchen", subtitle: "Main Floor", depth: 1 },
    { id: "sp_2", label: "Garage", depth: 0 },
  ] as const;

  it("stages selections locally, preserves pointerdown preventDefault, supports search+Enter, and commits on Link N items", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const onClose = vi.fn();

    render(
      <StagedOptionPickerSheet
        title="Select Spaces"
        searchLabel="Search spaces"
        searchPlaceholder="Search spaces..."
        emptyText="No matching spaces."
        options={options}
        initialSelectedIds={[]}
        onConfirm={onConfirm}
        onClose={onClose}
      />,
    );

    expect(screen.getByRole("button", { name: /^Link items$/i })).toBeDisabled();

    const kitchenBtn = screen.getByRole("button", { name: /Kitchen/i });
    const pointerDownEvent = new MouseEvent("pointerdown", { cancelable: true, bubbles: true });
    kitchenBtn.dispatchEvent(pointerDownEvent);
    expect(pointerDownEvent.defaultPrevented).toBe(true);

    // Search + Enter stages matching option without committing
    const searchInput = screen.getByRole("searchbox", { name: /Search spaces/i });
    fireEvent.change(searchInput, { target: { value: "Gar" } });
    fireEvent.keyDown(searchInput, { key: "Enter" });
    expect(onConfirm).not.toHaveBeenCalled();

    // Clear search and stage Kitchen too
    fireEvent.change(searchInput, { target: { value: "" } });
    await user.click(screen.getByRole("button", { name: /Kitchen/i }));
    expect(onConfirm).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /^Link 2 items$/i }));
    expect(onConfirm).toHaveBeenCalledWith(["sp_2", "sp_1"]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes immediately when clean and guards dirty Escape/backdrop with Link N items? / Discard", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const onClose = vi.fn();

    const { rerender } = render(
      <StagedOptionPickerSheet
        title="Select Spaces"
        searchLabel="Search spaces"
        searchPlaceholder="Search spaces..."
        emptyText="No matching spaces."
        options={options}
        initialSelectedIds={[]}
        onConfirm={onConfirm}
        onClose={onClose}
      />,
    );

    // Clean Escape closes immediately
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Re-render fresh, stage 1 item, then Escape -> opens dirty prompt
    rerender(
      <StagedOptionPickerSheet
        key="second"
        title="Select Spaces"
        searchLabel="Search spaces"
        searchPlaceholder="Search spaces..."
        emptyText="No matching spaces."
        options={options}
        initialSelectedIds={[]}
        onConfirm={onConfirm}
        onClose={onClose}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Kitchen/i }));
    fireEvent.keyDown(window, { key: "Escape" });
    const prompt = screen.getByRole("alertdialog", { name: /unsaved selections/i });
    expect(within(prompt).getByText(/Link 1 item\?/i)).toBeInTheDocument();

    // Second Escape cancels prompt cleanly without closing picker
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);

    // Cancel button when dirty opens prompt, then Discard closes without committing
    await user.click(screen.getByRole("button", { name: /^Cancel$/i }));
    const cancelPrompt = screen.getByRole("alertdialog", { name: /unsaved selections/i });
    await user.click(within(cancelPrompt).getByRole("button", { name: /^Discard$/i }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
