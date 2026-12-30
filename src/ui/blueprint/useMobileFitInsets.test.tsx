import { render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useMobileFitInsets } from "./useMobileFitInsets";

function Harness(props: {
  readonly isDesktop: boolean;
  readonly showMobilePanel: boolean;
  readonly mode: "explore" | "edit";
}) {
  const canvasFrameRef = useRef<HTMLDivElement | null>(null);
  const insets = useMobileFitInsets({
    canvasFrameRef,
    isDesktop: props.isDesktop,
    showMobilePanel: props.showMobilePanel,
    selectedRegionId: props.showMobilePanel ? "region_1" : null,
    panelTab: "details",
    mode: props.mode,
  });

  return (
    <div>
      <div ref={canvasFrameRef} data-testid="canvas-frame" />
      <nav aria-label="Primary navigation" data-testid="primary-nav" />
      {props.showMobilePanel ? (
        <aside aria-label="Blueprint region panel" data-testid="region-sheet" />
      ) : null}
      <output data-testid="insets">{JSON.stringify(insets)}</output>
    </div>
  );
}

function makeRect(top: number, height: number): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    bottom: top + height,
    left: 0,
    right: 360,
    width: 360,
    height,
    toJSON: () => ({}),
  };
}

describe("useMobileFitInsets", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns default desktop insets with right clearance for zoom controls", () => {
    render(<Harness isDesktop={true} showMobilePanel={false} mode="explore" />);
    expect(JSON.parse(screen.getByTestId("insets").textContent ?? "{}")).toEqual({
      top: 12,
      bottom: 12,
      left: 12,
      right: 64,
    });
  });

  it("clears the mobile bottom sheet without prematurely truncating bottom inset", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      const testId = this.getAttribute("data-testid");
      if (testId === "canvas-frame") return makeRect(240, 352); // bottom 592
      if (testId === "region-sheet") return makeRect(370, 360); // top 370 -> clearance 592 - (370 - 12) = 234
      if (testId === "primary-nav") return makeRect(736, 64);
      return makeRect(0, 0);
    });

    render(<Harness isDesktop={false} showMobilePanel={true} mode="explore" />);
    expect(JSON.parse(screen.getByTestId("insets").textContent ?? "{}")).toEqual({
      top: 52,
      bottom: 234,
      left: 12,
      right: 12,
    });
  });

  it("clears mobile bottom navigation when the edit canvas extends near the fixed nav", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      const testId = this.getAttribute("data-testid");
      if (testId === "canvas-frame") return makeRect(420, 352); // bottom 772
      if (testId === "primary-nav") return makeRect(736, 64); // navTop = 724 -> bottom inset = 48
      return makeRect(0, 0);
    });

    render(<Harness isDesktop={false} showMobilePanel={false} mode="edit" />);
    expect(JSON.parse(screen.getByTestId("insets").textContent ?? "{}")).toEqual({
      top: 52,
      bottom: 48,
      left: 12,
      right: 12,
    });
  });
});
