import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { formatStagedMultiSelectLabels, useStagedMultiSelect } from "./useStagedMultiSelect";

describe("formatStagedMultiSelectLabels", () => {
  it("formats zero, add, remove, and mixed change counts accurately", () => {
    expect(formatStagedMultiSelectLabels(0, 0)).toEqual({
      confirmLabel: "Link items",
      dirtyPromptTitle: "Link items?",
    });
    expect(formatStagedMultiSelectLabels(1, 0)).toEqual({
      confirmLabel: "Link 1 item",
      dirtyPromptTitle: "Link 1 item?",
    });
    expect(formatStagedMultiSelectLabels(3, 0)).toEqual({
      confirmLabel: "Link 3 items",
      dirtyPromptTitle: "Link 3 items?",
    });
    expect(formatStagedMultiSelectLabels(0, 1)).toEqual({
      confirmLabel: "Remove 1 item",
      dirtyPromptTitle: "Remove 1 item?",
    });
    expect(formatStagedMultiSelectLabels(0, 2)).toEqual({
      confirmLabel: "Remove 2 items",
      dirtyPromptTitle: "Remove 2 items?",
    });
    expect(formatStagedMultiSelectLabels(1, 1)).toEqual({
      confirmLabel: "Apply 2 changes",
      dirtyPromptTitle: "Apply 2 changes?",
    });
    expect(formatStagedMultiSelectLabels(2, 0, "Add")).toEqual({
      confirmLabel: "Add 2 items",
      dirtyPromptTitle: "Add 2 items?",
    });
  });
});

describe("useStagedMultiSelect", () => {
  it("tracks staged additions/removals against initial baseline and guards dirty closes", () => {
    const onClose = vi.fn();
    const { result } = renderHook(() =>
      useStagedMultiSelect({
        initialSelectedIds: ["a"],
        onClose,
      }),
    );

    expect(result.current.isDirty).toBe(false);
    expect(result.current.confirmLabel).toBe("Link items");

    // Clean close invokes onClose immediately
    act(() => {
      result.current.requestClose();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(result.current.showDirtyPrompt).toBe(false);

    // Stage a new item -> dirty
    act(() => {
      result.current.toggleId("b");
    });
    expect(result.current.isDirty).toBe(true);
    expect(result.current.addedIds).toEqual(["b"]);
    expect(result.current.removedIds).toEqual([]);
    expect(result.current.confirmLabel).toBe("Link 1 item");

    // Dirty close opens prompt instead of closing
    act(() => {
      result.current.requestClose();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(result.current.showDirtyPrompt).toBe(true);

    // Canceling prompt keeps staged state intact
    act(() => {
      result.current.cancelDirtyPrompt();
    });
    expect(result.current.showDirtyPrompt).toBe(false);
    expect(result.current.stagedIds).toEqual(["a", "b"]);

    // Removing initial item while keeping new item -> mixed changes
    act(() => {
      result.current.unstageId("a");
    });
    expect(result.current.addedIds).toEqual(["b"]);
    expect(result.current.removedIds).toEqual(["a"]);
    expect(result.current.confirmLabel).toBe("Apply 2 changes");

    // Discarding closes cleanly
    act(() => {
      result.current.discardAndClose();
    });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(result.current.showDirtyPrompt).toBe(false);
  });

  it("supports idempotent stageId and unstageId", () => {
    const { result } = renderHook(() =>
      useStagedMultiSelect({
        initialSelectedIds: [],
        onClose: vi.fn(),
      }),
    );

    act(() => {
      result.current.stageId("x");
      result.current.stageId("x");
    });
    expect(result.current.stagedIds).toEqual(["x"]);

    act(() => {
      result.current.unstageId("x");
    });
    expect(result.current.stagedIds).toEqual([]);
    expect(result.current.isDirty).toBe(false);
  });
});
