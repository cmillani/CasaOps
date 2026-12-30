import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CasaOpsGraph, Task } from "../../domain";
import { createEmptyGraph, deriveGraphState } from "../../domain";
import { ScheduleExistingTaskSheet } from "./ScheduleExistingTaskSheet";

function makeTask(id: string, title: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    title,
    description: "",
    status: "todo",
    execution_type: "diy",
    priority: "P2",
    ball_in_court: "me",
    parent_id: null,
    scheduled_date: null,
    follow_up_date: null,
    recurrence: null,
    created_at: "2026-05-01T00:00:00Z",
    updated_at: "2026-05-01T00:00:00Z",
    ...overrides,
  };
}

function deriveOrThrow(graph: CasaOpsGraph, today: string) {
  const result = deriveGraphState(graph, today);
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.value;
}

function buildGraphWithTasks(tasks: readonly Task[]): CasaOpsGraph {
  const base = createEmptyGraph();
  const taskRecord: Record<string, Task> = {};
  for (const t of tasks) {
    taskRecord[t.id] = t;
  }
  return {
    ...base,
    tasks: taskRecord,
  };
}

describe("ScheduleExistingTaskSheet", () => {
  it("renders nothing when closed", () => {
    const graph = buildGraphWithTasks([makeTask("t1", "Order grout")]);
    const derived = deriveOrThrow(graph, "2026-05-12");
    render(
      <ScheduleExistingTaskSheet
        isOpen={false}
        graph={graph}
        derived={derived}
        today="2026-05-12"
        onClose={vi.fn()}
        onSchedule={vi.fn().mockResolvedValue(true)}
      />,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("lists only active, non-deferred, undated tasks and filters via search", () => {
    const graph = buildGraphWithTasks([
      makeTask("t-active-1", "Measure kitchen counter", { priority: "P1" }),
      makeTask("t-active-2", "Replace porch bulb", { status: "in_progress", priority: "P3" }),
      makeTask("t-scheduled", "Already scheduled task", { scheduled_date: "2026-05-14" }),
      makeTask("t-followup", "Has follow-up check-in", { follow_up_date: "2026-05-15" }),
      makeTask("t-deferred", "Deferred task", { status: "deferred" }),
      makeTask("t-done", "Finished task", { status: "done" }),
    ]);
    const derived = deriveOrThrow(graph, "2026-05-12");

    render(
      <ScheduleExistingTaskSheet
        isOpen={true}
        graph={graph}
        derived={derived}
        today="2026-05-12"
        onClose={vi.fn()}
        onSchedule={vi.fn().mockResolvedValue(true)}
      />,
    );

    expect(screen.getByText("Measure kitchen counter")).toBeInTheDocument();
    expect(screen.getByText("Replace porch bulb")).toBeInTheDocument();
    expect(screen.queryByText("Already scheduled task")).not.toBeInTheDocument();
    expect(screen.queryByText("Has follow-up check-in")).not.toBeInTheDocument();
    expect(screen.queryByText("Deferred task")).not.toBeInTheDocument();
    expect(screen.queryByText("Finished task")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Search undated tasks"), {
      target: { value: "porch" },
    });

    expect(screen.queryByText("Measure kitchen counter")).not.toBeInTheDocument();
    expect(screen.getByText("Replace porch bulb")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Search undated tasks"), {
      target: { value: "nonexistent" },
    });
    expect(screen.getByText("No matching undated tasks.")).toBeInTheDocument();
  });

  it("preserves mobile soft-keyboard taps via onPointerDown preventDefault and schedules via quick date preset", async () => {
    const graph = buildGraphWithTasks([makeTask("t1", "Patch drywall hole")]);
    const derived = deriveOrThrow(graph, "2026-05-12");
    const onSchedule = vi.fn().mockResolvedValue(true);
    const onClose = vi.fn();

    render(
      <ScheduleExistingTaskSheet
        isOpen={true}
        graph={graph}
        derived={derived}
        today="2026-05-12"
        onClose={onClose}
        onSchedule={onSchedule}
      />,
    );

    const taskBtn = screen.getByRole("button", { name: /Patch drywall hole/ });
    const pointerDownEvent = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
    taskBtn.dispatchEvent(pointerDownEvent);
    expect(pointerDownEvent.defaultPrevented).toBe(true);

    fireEvent.click(taskBtn);
    fireEvent.click(screen.getByRole("button", { name: "Tomorrow (May 13)" }));

    await waitFor(() => {
      expect(onSchedule).toHaveBeenCalledWith("t1", "2026-05-13");
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it("allows scheduling a selected task with a custom date and dismisses on Escape", async () => {
    const graph = buildGraphWithTasks([makeTask("t1", "Seal bathroom grout")]);
    const derived = deriveOrThrow(graph, "2026-05-12");
    const onSchedule = vi.fn().mockResolvedValue(true);
    const onClose = vi.fn();

    render(
      <ScheduleExistingTaskSheet
        isOpen={true}
        graph={graph}
        derived={derived}
        today="2026-05-12"
        onClose={onClose}
        onSchedule={onSchedule}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Seal bathroom grout/ }));
    fireEvent.change(screen.getByLabelText("Schedule date"), {
      target: { value: "2026-05-20" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Schedule" }));

    await waitFor(() => {
      expect(onSchedule).toHaveBeenCalledWith("t1", "2026-05-20");
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("rejects invalid Gregorian dates like 2026-02-30 on custom schedule submit", () => {
    const graph = buildGraphWithTasks([makeTask("t1", "Seal bathroom grout")]);
    const derived = deriveOrThrow(graph, "2026-05-12");
    const onSchedule = vi.fn().mockResolvedValue(true);

    render(
      <ScheduleExistingTaskSheet
        isOpen={true}
        graph={graph}
        derived={derived}
        today="2026-05-12"
        onClose={vi.fn()}
        onSchedule={onSchedule}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Seal bathroom grout/ }));
    fireEvent.change(screen.getByLabelText("Schedule date"), {
      target: { value: "2026-02-30" },
    });

    const scheduleBtn = screen.getByRole("button", { name: "Schedule" });
    expect(scheduleBtn).toBeDisabled();
    fireEvent.submit(scheduleBtn.closest("form") as HTMLFormElement);
    expect(onSchedule).not.toHaveBeenCalled();
  });
});
