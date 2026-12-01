import { render, screen, within } from "@testing-library/react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Desktop Planned Jobs shows a job planned for November 26 as Nov 26 west of
// UTC too (it used to read the date as UTC midnight and show Nov 25).
const apiFetch = vi.fn();
vi.mock("../../lib/api", () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));

import { PestPlannerPage } from "../PestPlannerPage";

const originalTz = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "America/Toronto";
});
afterAll(() => {
  process.env.TZ = originalTz;
  window.history.replaceState(null, "", "/");
});

const jsonOk = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

describe("desktop Planned Jobs dates", () => {
  it("shows the planned calendar day", async () => {
    apiFetch.mockImplementation((path: string) =>
      Promise.resolve(
        jsonOk(
          path === "/api/pest/todos?status=active"
            ? [{ id: "job-1", type: "spray", status: "pending", application_date: "2026-11-26", created_at: "2026-11-20T15:00:00Z", chemical_snapshot: { name: "Kontos" }, target_snapshot: { group_names: ["Phase 1"] }, calculation_snapshot: null, progress_snapshot: null }]
            : path.startsWith("/api/greenhouse-setup")
              ? { groups: [], rows: [], rowValves: [] }
              : path.startsWith("/api/irrigation-setup")
                ? { feedValves: [] }
                : []
        )
      )
    );
    window.history.replaceState(null, "", "/pest-control/planner?tab=planned");
    render(<PestPlannerPage />);
    const row = await screen.findByTestId("pest-job-job-1");
    const expected = new Date(2026, 10, 26).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
    expect(within(row).getByText(expected)).toBeInTheDocument();
    expect(within(row).queryByText(/Nov 25/)).toBeNull();
  });
});
