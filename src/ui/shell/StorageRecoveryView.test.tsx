import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMockAppContext } from "../../test/uiTestHelpers";
import { CasaOpsAppContext, type CasaOpsAppContextValue } from "../state/context";
import { StorageRecoveryView } from "./StorageRecoveryView";

function renderRecovery(overrides: Partial<CasaOpsAppContextValue> = {}) {
  const ctx = createMockAppContext(overrides);
  const utils = render(
    <CasaOpsAppContext.Provider value={ctx}>
      <StorageRecoveryView />
    </CasaOpsAppContext.Provider>,
  );
  return { ctx, ...utils };
}

afterEach(() => {
  cleanup();
});

describe("StorageRecoveryView", () => {
  it("renders null when bootStatus is not a recovery state", () => {
    const { container } = renderRecovery({ bootStatus: "ready" });
    expect(container.firstChild).toBeNull();
  });

  it("handles recovery_corrupt with raw download, import backup, and confirmed Start Fresh", async () => {
    const user = userEvent.setup();
    const exportRawRecoveryJson = vi.fn(async () => true);
    const openImportModal = vi.fn();
    const confirmClearLocalData = vi.fn(async () => true);

    renderRecovery({
      bootStatus: "recovery_corrupt",
      bootError: {
        code: "CORRUPT_STORED_DATA",
        message: "Stored snapshot failed checksum",
      },
      exportRawRecoveryJson,
      openImportModal,
      confirmClearLocalData,
    });

    expect(screen.getByRole("heading", { name: /Local Storage Recovery/i })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Download Raw Recovery File/i }));
    expect(exportRawRecoveryJson).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Import Valid JSON Backup/i }));
    expect(openImportModal).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Start Fresh/i }));
    expect(confirmClearLocalData).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /^Cancel$/i }));
    expect(screen.queryByRole("button", { name: /Confirm Start Fresh/i })).toBeNull();

    await user.click(screen.getByRole("button", { name: /Start Fresh/i }));
    await user.click(screen.getByRole("button", { name: /Confirm Start Fresh/i }));
    expect(confirmClearLocalData).toHaveBeenCalledTimes(1);
  });

  it("handles recovery_unsupported by blocking destructive writes and offering Reload App + Raw Download", async () => {
    const user = userEvent.setup();
    const exportRawRecoveryJson = vi.fn(async () => true);

    renderRecovery({
      bootStatus: "recovery_unsupported",
      bootError: {
        code: "UNSUPPORTED_SCHEMA_VERSION",
        message: "Found schema version 9, supported 1",
        found_version: 9,
        supported_version: 1,
      },
      exportRawRecoveryJson,
    });

    expect(screen.getByRole("heading", { name: /Newer Data Version Detected/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Start Fresh/i })).toBeNull();
    expect(screen.getByRole("button", { name: /Reload App/i })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Download Raw Recovery File/i }));
    expect(exportRawRecoveryJson).toHaveBeenCalledTimes(1);
  });

  it("handles recovery_migration_failed with expandable diagnostic details, raw download, and import", async () => {
    const user = userEvent.setup();
    const openImportModal = vi.fn();
    const exportRawRecoveryJson = vi.fn(async () => true);

    renderRecovery({
      bootStatus: "recovery_migration_failed",
      bootError: {
        code: "MIGRATION_FAILED",
        message: "Failed migrating v0 to v1: missing edges map",
      },
      openImportModal,
      exportRawRecoveryJson,
    });

    expect(screen.getByRole("heading", { name: /Upgrade Error/i })).toBeTruthy();
    const diagToggle = screen.getByRole("button", { name: /Diagnostic details/i });
    expect(diagToggle.getAttribute("aria-expanded")).toBe("false");
    await user.click(diagToggle);
    expect(diagToggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/Failed migrating v0 to v1: missing edges map/i)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Download Raw Recovery File/i }));
    expect(exportRawRecoveryJson).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Import Valid JSON Backup/i }));
    expect(openImportModal).toHaveBeenCalledTimes(1);
  });

  it("handles recovery_upgrade_blocked with Retry spinner, aria-busy, and disabled Reload Page while retrying", async () => {
    const user = userEvent.setup();
    const retryGate: { resolve: (() => void) | null } = { resolve: null };
    const reloadFromStorage = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          retryGate.resolve = resolve;
        }),
    );

    const { container } = renderRecovery({
      bootStatus: "recovery_upgrade_blocked",
      bootError: {
        code: "UPGRADE_BLOCKED",
        message: "Another tab holds open DB connection",
      },
      reloadFromStorage,
    });

    expect(screen.getByRole("heading", { name: /Another Tab Needs Reload/i })).toBeTruthy();
    const card = container.querySelector("section");
    expect(card?.getAttribute("aria-busy")).toBe("false");

    await user.click(screen.getByRole("button", { name: /^Retry$/i }));
    expect(reloadFromStorage).toHaveBeenCalledTimes(1);

    expect(card?.getAttribute("aria-busy")).toBe("true");
    const retryingBtn = screen.getByRole("button", { name: /Retrying…/i }) as HTMLButtonElement;
    expect(retryingBtn.disabled).toBe(true);
    expect(retryingBtn.querySelector('[data-spinner-variant="arc"]')).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: /Reload Page/i }) as HTMLButtonElement).disabled,
    ).toBe(true);

    retryGate.resolve?.();
    await screen.findByRole("button", { name: /^Retry$/i });
    expect(card?.getAttribute("aria-busy")).toBe("false");
    expect(
      (screen.getByRole("button", { name: /Reload Page/i }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("handles recovery_timeout with diagnostic details, aria-busy, spinner in Retrying, and disabled Reload Page while retrying", async () => {
    const user = userEvent.setup();
    const retryGate: { resolve: (() => void) | null } = { resolve: null };
    const reloadFromStorage = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          retryGate.resolve = resolve;
        }),
    );

    const { container } = renderRecovery({
      bootStatus: "recovery_timeout",
      bootError: {
        code: "STORAGE_TIMEOUT",
        message: 'Opening IndexedDB "casaops" v1 timed out after 5000ms.',
      },
      reloadFromStorage,
    });

    expect(screen.getByRole("heading", { name: /Local Storage Not Responding/i })).toBeTruthy();
    expect(screen.getByText(/other CasaOps tabs/i)).toBeTruthy();

    const diagToggle = screen.getByRole("button", { name: /Diagnostic details/i });
    expect(diagToggle.getAttribute("aria-expanded")).toBe("false");
    await user.click(diagToggle);
    expect(diagToggle.getAttribute("aria-expanded")).toBe("true");
    expect(
      screen.getByText(/STORAGE_TIMEOUT: Opening IndexedDB "casaops" v1 timed out/i),
    ).toBeTruthy();

    const card = container.querySelector("section");
    expect(card?.getAttribute("aria-busy")).toBe("false");

    const retryBtn = screen.getByRole("button", { name: /^Retry$/i });
    await user.click(retryBtn);
    expect(reloadFromStorage).toHaveBeenCalledTimes(1);

    expect(card?.getAttribute("aria-busy")).toBe("true");
    const retryingBtn = screen.getByRole("button", { name: /Retrying…/i }) as HTMLButtonElement;
    expect(retryingBtn.disabled).toBe(true);
    expect(retryingBtn.querySelector('[data-spinner-variant="arc"]')).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: /Reload Page/i }) as HTMLButtonElement).disabled,
    ).toBe(true);

    retryGate.resolve?.();
    await screen.findByRole("button", { name: /^Retry$/i });
    expect(card?.getAttribute("aria-busy")).toBe("false");
    expect(
      (screen.getByRole("button", { name: /Reload Page/i }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });
});
