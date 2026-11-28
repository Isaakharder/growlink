import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// A Dashboard pest reminder links to /pest-control/planner?tab=planned&job=<id>:
// the planner opens Planned Jobs with that job highlighted and focused.
const apiFetch = vi.fn();
vi.mock("../../lib/api", () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));

import { PestPlannerPage } from "../PestPlannerPage";

const jsonOk = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const todo = (id: string, name: string) => ({
  id, type: "spray", status: "pending", application_date: "2026-11-26", created_at: "2026-11-20T12:00:00Z",
  chemical_snapshot: { name }, target_snapshot: { group_names: ["Phase 1"] },
  calculation_snapshot: null, progress_snapshot: null
});

function mockRoutes() {
  apiFetch.mockImplementation((path: string) => {
    if (path === "/api/pest/todos?status=active") return Promise.resolve(jsonOk([todo("job-a", "Chem A"), todo("job-b", "Chem B")]));
    if (path.startsWith("/api/greenhouse-setup")) return Promise.resolve(jsonOk({ groups: [], rows: [], rowValves: [] }));
    if (path.startsWith("/api/irrigation-setup")) return Promise.resolve(jsonOk({ feedValves: [] }));
    return Promise.resolve(jsonOk([]));
  });
}

afterEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("PestPlannerPage opened from a Dashboard reminder", () => {
  it("?tab=planned&job=<id> opens Planned Jobs and focuses that job", async () => {
    mockRoutes();
    window.history.replaceState(null, "", "/pest-control/planner?tab=planned&job=job-b");
    render(<PestPlannerPage />);
    const row = await screen.findByTestId("pest-job-job-b");
    await waitFor(() => expect(row).toHaveFocus());
    expect(row).toHaveClass("pest-planner-job-focused");
    expect(screen.getByTestId("pest-job-job-a")).not.toHaveClass("pest-planner-job-focused");
  });

  it("without the query it still opens on Create Job, as before", async () => {
    mockRoutes();
    render(<PestPlannerPage />);
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    expect(apiFetch.mock.calls.map((c) => c[0])).not.toContain("/api/pest/todos?status=active");
    expect(screen.queryByTestId("pest-job-job-a")).toBeNull();
  });
});
