import { fireEvent, render, screen } from "@testing-library/react";
import type React from "react";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { useModalDialogTrap } from "./useModalDialogTrap";

interface HarnessProps {
  readonly initialOpen?: boolean;
  readonly suspended?: boolean;
  readonly escapeDisabled?: boolean;
  readonly trapTab?: boolean;
  readonly initialFocus?: "first-focusable" | "container" | "none";
  readonly useExplicitRef?: boolean;
  readonly emptyBody?: boolean;
  readonly restoreFocus?: boolean;
  readonly capture?: boolean;
  readonly onEscape?: () => void;
  readonly onKeyDown?: (event: KeyboardEvent) => void;
}

function ModalHarness({
  initialOpen = false,
  suspended = false,
  escapeDisabled = false,
  trapTab = true,
  initialFocus = "first-focusable",
  useExplicitRef = false,
  emptyBody = false,
  restoreFocus = true,
  capture = true,
  onEscape,
  onKeyDown,
}: HarnessProps): React.JSX.Element {
  const [open, setOpen] = useState(initialOpen);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const explicitRef = useRef<HTMLButtonElement | null>(null);

  useModalDialogTrap({
    containerRef,
    enabled: open,
    suspended,
    escapeDisabled,
    trapTab,
    initialFocus,
    initialFocusRef: useExplicitRef ? explicitRef : undefined,
    restoreFocus,
    capture,
    onEscape: () => {
      onEscape?.();
      setOpen(false);
    },
    onKeyDown,
  });

  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Open modal
      </button>
      {open && (
        <div ref={containerRef} role="dialog" aria-modal="true" tabIndex={-1}>
          {!emptyBody && (
            <>
              <button type="button">First</button>
              <button ref={explicitRef} type="button">
                Second
              </button>
              <button type="button">Last</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

describe("useModalDialogTrap", () => {
  it("moves initial focus to first focusable element, traps Tab/Shift+Tab, and restores focus on close", () => {
    const onEscape = vi.fn();
    render(<ModalHarness onEscape={onEscape} />);

    const trigger = screen.getByRole("button", { name: "Open modal" });
    trigger.focus();
    fireEvent.click(trigger);

    const first = screen.getByRole("button", { name: "First" });
    const last = screen.getByRole("button", { name: "Last" });
    expect(document.activeElement).toBe(first);

    // Shift+Tab on first wraps to last
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);

    // Tab on last wraps to first
    fireEvent.keyDown(window, { key: "Tab" });
    expect(document.activeElement).toBe(first);

    // Focus escaped to body pulls back inside dialog on Tab / Shift+Tab
    document.body.focus();
    fireEvent.keyDown(window, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    document.body.focus();
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);

    // Escape closes dialog and restores focus to trigger
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("supports explicit initialFocusRef, container initialFocus, and empty container fallback", () => {
    const firstRender = render(<ModalHarness initialOpen useExplicitRef />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Second" }));
    firstRender.unmount();

    const containerRender = render(<ModalHarness initialOpen initialFocus="container" />);
    const dialog = screen.getByRole("dialog");
    expect(document.activeElement).toBe(dialog);
    // Shift+Tab from container itself wraps to last focusable
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Last" }));
    containerRender.unmount();

    render(<ModalHarness initialOpen emptyBody />);
    const emptyDialog = screen.getByRole("dialog");
    expect(document.activeElement).toBe(emptyDialog);
    fireEvent.keyDown(window, { key: "Tab" });
    expect(document.activeElement).toBe(emptyDialog);
  });

  it("respects suspended, escapeDisabled, trapTab=false, and custom onKeyDown", () => {
    const onEscape = vi.fn();
    const onKeyDown = vi.fn();
    const { rerender } = render(
      <ModalHarness initialOpen suspended onEscape={onEscape} onKeyDown={onKeyDown} />,
    );

    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.keyDown(window, { key: "Enter" });
    expect(onEscape).not.toHaveBeenCalled();
    expect(onKeyDown).not.toHaveBeenCalled();

    rerender(
      <ModalHarness
        initialOpen
        suspended={false}
        escapeDisabled
        trapTab={false}
        onEscape={onEscape}
        onKeyDown={onKeyDown}
      />,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onEscape).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Enter", metaKey: true });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });

  it("stops Escape propagation in capture mode so underlying listeners do not fire", () => {
    const outerListener = vi.fn();
    window.addEventListener("keydown", outerListener);
    try {
      const onEscape = vi.fn();
      render(<ModalHarness initialOpen capture onEscape={onEscape} />);
      fireEvent.keyDown(window, { key: "Escape" });
      expect(onEscape).toHaveBeenCalledTimes(1);
      expect(outerListener).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", outerListener);
    }
  });
});
