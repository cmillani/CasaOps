import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SCHEMA_VERSION } from "../domain";
import { App } from "./App";

vi.mock("./pwa/usePwaUpdate", () => ({
  usePwaUpdate: () => ({
    needRefresh: false,
    offlineReady: false,
    applyUpdate: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

describe("App baseline shell", () => {
  it("renders CasaOps identity, offline-first posture, and current schema version", () => {
    render(<App />);

    expect(screen.getByRole("heading", { level: 1, name: "CasaOps" })).toBeInTheDocument();
    expect(screen.getByText(/offline-first/i)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`v${SCHEMA_VERSION}`))).toBeInTheDocument();
  });
});
