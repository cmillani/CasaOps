import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PwaUpdateBanner } from "./PwaUpdateBanner";

describe("PwaUpdateBanner", () => {
  it("renders nothing when neither offlineReady nor needRefresh is active", () => {
    const { container } = render(
      <PwaUpdateBanner
        needRefresh={false}
        offlineReady={false}
        onApplyUpdate={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it("renders offline-ready notice and allows dismissing it", async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();

    render(
      <PwaUpdateBanner
        needRefresh={false}
        offlineReady={true}
        onApplyUpdate={vi.fn()}
        onDismiss={onDismiss}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent(/ready to work offline/i);
    expect(screen.queryByRole("button", { name: /reload/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /dismiss/i }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("renders update-available notice and invokes applyUpdate on click", async () => {
    const user = userEvent.setup();
    const onApplyUpdate = vi.fn();
    const onDismiss = vi.fn();

    render(
      <PwaUpdateBanner
        needRefresh={true}
        offlineReady={false}
        onApplyUpdate={onApplyUpdate}
        onDismiss={onDismiss}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent(/new version.*available/i);
    await user.click(screen.getByRole("button", { name: /reload/i }));
    expect(onApplyUpdate).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /later/i }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
