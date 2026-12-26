import { fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { useDismissiblePopover } from "./useDismissiblePopover";

function PopoverHarness({
  isOpen,
  onDismiss,
  captureEscape = false,
}: {
  readonly isOpen: boolean;
  readonly onDismiss: () => void;
  readonly captureEscape?: boolean;
}) {
  const activeRef = useRef<HTMLDivElement | null>(null);
  useDismissiblePopover({
    isOpen,
    containerRef: activeRef,
    onDismiss,
    captureEscape,
  });

  return (
    <div data-testid="toolbar">
      <div ref={activeRef} data-testid="active-popover">
        <button type="button">Trigger</button>
        {isOpen ? <div data-testid="panel">Panel content</div> : null}
      </div>
      <div data-testid="toolbar-empty-space">Empty space</div>
      <div
        data-testid="canvas-stopper"
        onPointerDown={(event) => {
          event.stopPropagation();
        }}
      >
        Canvas
      </div>
    </div>
  );
}

describe("useDismissiblePopover", () => {
  it("dismisses on outside pointerdown (including toolbar empty space and elements stopping bubble propagation)", () => {
    const onDismiss = vi.fn();
    render(<PopoverHarness isOpen onDismiss={onDismiss} />);

    // Clicking inside active popover does not dismiss
    fireEvent.pointerDown(screen.getByTestId("panel"));
    expect(onDismiss).not.toHaveBeenCalled();

    // Clicking empty space in the same toolbar dismisses
    fireEvent.pointerDown(screen.getByTestId("toolbar-empty-space"));
    expect(onDismiss).toHaveBeenCalledTimes(1);

    // Clicking an element that calls stopPropagation() in bubble phase still dismisses (capture phase)
    fireEvent.pointerDown(screen.getByTestId("canvas-stopper"));
    expect(onDismiss).toHaveBeenCalledTimes(2);
  });

  it("dismisses on Escape and supports capture-phase Escape interception", () => {
    const onDismiss = vi.fn();
    const bubbleListener = vi.fn();
    window.addEventListener("keydown", bubbleListener);

    try {
      render(<PopoverHarness isOpen onDismiss={onDismiss} captureEscape />);
      fireEvent.keyDown(document, { key: "Escape" });

      expect(onDismiss).toHaveBeenCalledTimes(1);
      expect(bubbleListener).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", bubbleListener);
    }
  });

  it("does not attach active listeners when closed", () => {
    const onDismiss = vi.fn();
    render(<PopoverHarness isOpen={false} onDismiss={onDismiss} />);

    fireEvent.pointerDown(screen.getByTestId("toolbar-empty-space"));
    fireEvent.keyDown(document, { key: "Escape" });

    expect(onDismiss).not.toHaveBeenCalled();
  });
});
