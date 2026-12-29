import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { IndeterminateProgressBar, ProgressSpinner, StageStatusPanel } from "./ProgressIndicator";
import progressIndicatorCss from "./ProgressIndicator.module.css?raw";

describe("ProgressIndicator primitives (AC-1)", () => {
  describe("ProgressSpinner", () => {
    it("renders aria-hidden with default sm size, inherit tone, and both motion/reduced-motion SVGs", () => {
      const { container } = render(<ProgressSpinner />);
      const spinner = container.firstElementChild as HTMLElement;

      expect(spinner).toBeInTheDocument();
      expect(spinner).toHaveAttribute("aria-hidden", "true");
      expect(spinner).toHaveAttribute("data-size", "sm");
      expect(spinner).toHaveAttribute("data-tone", "inherit");

      const svgs = spinner.querySelectorAll("svg");
      expect(svgs).toHaveLength(2);
      expect(spinner.querySelector('[data-spinner-variant="arc"]')).toBeInTheDocument();
      expect(spinner.querySelector('[data-spinner-variant="reduced-motion"]')).toBeInTheDocument();
    });

    it.each<["sm" | "md" | "lg", "inherit" | "info" | "accent"]>([
      ["sm", "inherit"],
      ["md", "info"],
      ["lg", "accent"],
    ])("supports size=%s and tone=%s with optional className", (size, tone) => {
      const { container } = render(
        <ProgressSpinner size={size} tone={tone} className="custom-spinner" />,
      );
      const spinner = container.firstElementChild as HTMLElement;

      expect(spinner).toHaveAttribute("aria-hidden", "true");
      expect(spinner).toHaveAttribute("data-size", size);
      expect(spinner).toHaveAttribute("data-tone", tone);
      expect(spinner).toHaveClass("custom-spinner");
    });
  });

  describe("IndeterminateProgressBar", () => {
    it("renders accessible indeterminate progressbar without numeric value attributes", () => {
      render(<IndeterminateProgressBar variant="inline" label="Saving household backup" />);

      const bar = screen.getByRole("progressbar", { name: "Saving household backup" });
      expect(bar).toHaveAttribute("aria-label", "Saving household backup");
      expect(bar).toHaveAttribute("aria-valuetext", "Saving household backup");
      expect(bar).not.toHaveAttribute("aria-valuenow");
      expect(bar).not.toHaveAttribute("aria-valuemin");
      expect(bar).not.toHaveAttribute("aria-valuemax");
      expect(bar).toHaveAttribute("data-variant", "inline");
    });

    it("supports hairline variant and custom className", () => {
      render(
        <IndeterminateProgressBar
          variant="hairline"
          label="Syncing household"
          className="header-bar"
        />,
      );

      const bar = screen.getByRole("progressbar", { name: "Syncing household" });
      expect(bar).toHaveAttribute("data-variant", "hairline");
      expect(bar).toHaveClass("header-bar");
    });
  });

  describe("StageStatusPanel", () => {
    it("renders polite atomic busy status with inline progress bar by default and no nested aria-live", () => {
      const { container } = render(<StageStatusPanel message="Checking household backup…" />);

      const status = screen.getByRole("status");
      expect(status).toHaveAttribute("aria-live", "polite");
      expect(status).toHaveAttribute("aria-atomic", "true");
      expect(status).toHaveAttribute("aria-busy", "true");
      expect(status).toHaveTextContent("Checking household backup…");

      const progressbar = screen.getByRole("progressbar", {
        name: "Checking household backup…",
      });
      expect(status).toContainElement(progressbar);
      expect(progressbar).toHaveAttribute("data-variant", "inline");

      // Must not contain nested aria-live elements
      const nestedLive = container.querySelectorAll("[aria-live]");
      expect(nestedLive).toHaveLength(1);
    });

    it("renders optional detail, supports showBar=false, compact=true, and custom className", () => {
      render(
        <StageStatusPanel
          message="Uploading household to Cloud Sync…"
          detail="Still working — waiting for Cloud Sync…"
          showBar={false}
          compact
          className="compact-panel"
        />,
      );

      const status = screen.getByRole("status");
      expect(status).toHaveTextContent("Uploading household to Cloud Sync…");
      expect(status).toHaveTextContent("Still working — waiting for Cloud Sync…");
      expect(status).toHaveAttribute("data-compact", "true");
      expect(status).toHaveClass("compact-panel");
      expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    });

    it("omits detail element when detail is null", () => {
      const { container } = render(<StageStatusPanel message="Saving household…" detail={null} />);

      expect(container.querySelector("[data-stage-detail]")).not.toBeInTheDocument();
    });
  });

  describe("Reduced-motion & token CSS contracts", () => {
    it("defines reduced-motion static 40% centered bar and static sync motif in ProgressIndicator.module.css", () => {
      expect(progressIndicatorCss).toContain("@media (prefers-reduced-motion: reduce)");
      expect(progressIndicatorCss).toContain("width: 40%");
      expect(progressIndicatorCss).toContain("margin-inline: auto");
      expect(progressIndicatorCss).toContain("var(--color-status-calendar-bg)");
      expect(progressIndicatorCss).toContain("var(--color-status-calendar-ink)");
      expect(progressIndicatorCss).toContain("var(--color-status-calendar-border)");
      expect(progressIndicatorCss).toContain("var(--color-accent)");
    });
  });
});
