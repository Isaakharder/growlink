import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPlantStagesApi } from "./plantStagesTestApi";
import { TODAY, fixture } from "./plantStagesFixture";

// Desktop Crop Planner → Plant Stages: the batch list with one-click logging
// of the next stage, corrections in the edit dialog, and the stage history
// by crop, variety and batch with its three durations (blank when a date is
// missing), filterable by season. Same forms and API as mobile.
const api = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import("./plantStagesTestApi").createPlantStagesApi> }));
vi.mock("../../lib/api", async () => ({
  ...(await vi.importActual<typeof import("../../lib/api")>("../../lib/api")),
  apiFetch: (path: string, options?: RequestInit) => api.current!.apiFetch(path, options)
}));
const perms = vi.hoisted(() => ({ edit: true }));
vi.mock("../../hooks/usePermissions", () => ({
  usePermissions: () => ({ loading: false, can: () => perms.edit, canAny: () => perms.edit })
}));

import { PlantStagesPage } from "../PlantStagesPage";

const writes = () => api.current!.calls.filter((c) => c.method !== "GET");
const renderPage = () =>
  render(
    <MemoryRouter>
      <PlantStagesPage />
    </MemoryRouter>
  );
const rowOf = async (variety: string, batch: string) => {
  const rows = await screen.findAllByRole("row");
  const row = rows.find((r) => within(r).queryByText(variety) && within(r).queryByRole("rowheader", { name: new RegExp(`^${batch}`) }));
  if (!row) throw new Error(`No row for ${variety} ${batch}`);
  return row;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T12:00:00Z`));
  api.current = createPlantStagesApi(fixture());
  perms.edit = true;
});

describe("Desktop Plant Stages", () => {
  it("lists this season's active batches, each on its own row, and logs the next stage", async () => {
    renderPage();
    const one = await rowOf("Red Bell A", "Batch 1");
    await rowOf("Red Bell A", "Batch 2");
    expect(within(one).getByText("Not linked")).toBeInTheDocument();
    await userEvent.click(within(one).getByRole("button", { name: "Log Transplanted for Red Bell A Batch 1" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByLabelText("Date")).toHaveValue(TODAY);
    await userEvent.click(within(dialog).getByRole("button", { name: "Save Transplanted" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Red Bell A Batch 1: Transplanted saved.");
    expect(writes()).toEqual([{ method: "PATCH", path: "/api/plant-stages/batches/b1", body: { transplanted_on: TODAY } }]);
  });

  it("corrects dates in the edit dialog and refuses them out of order", async () => {
    renderPage();
    await userEvent.click(within(await rowOf("Red Bell A", "Batch 1")).getByRole("button", { name: "Edit Red Bell A Batch 1" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Seeded"), { target: { value: "2026-02-10" } });
    expect(within(dialog).getByRole("alert")).toHaveTextContent("First emerged (Feb 8, 2026) can't be before Seeded (Feb 10, 2026).");
    expect(within(dialog).getByRole("button", { name: "Save dates" })).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText("Seeded"), { target: { value: "2026-01-31" } });
    await userEvent.click(within(dialog).getByRole("button", { name: "Save dates" }));
    await screen.findByRole("status");
    expect(writes()).toEqual([{ method: "PATCH", path: "/api/plant-stages/batches/b1", body: { seeded_on: "2026-01-31" } }]);
  });

  it("a batch whose variety stopped tracking stays listed, read-only", async () => {
    renderPage();
    const old = await rowOf("Old Yellow", "Batch 1");
    expect(within(old).getByText("Tracking off")).toBeInTheDocument();
    expect(within(old).getByText("Read-only")).toBeInTheDocument();
    expect(within(old).queryByRole("button")).not.toBeInTheDocument();
  });

  it("a viewer sees the list without any logging controls", async () => {
    perms.edit = false;
    renderPage();
    await rowOf("Red Bell A", "Batch 1");
    expect(screen.queryByRole("button", { name: "+ Start batch" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Log / })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Actions" })).not.toBeInTheDocument();
  });

  it("stage history: by crop and variety, one line per batch, durations blank when a date is missing, filtered by season", async () => {
    renderPage();
    await rowOf("Red Bell A", "Batch 1");
    await userEvent.click(screen.getByRole("tab", { name: "Stage history" }));
    expect(api.current!.calls.at(-1)?.path).toBe("/api/plant-stages/report?season=2026");

    const red = (await screen.findByRole("heading", { level: 4, name: "Red Bell A" })).parentElement!;
    const table = within(red).getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "Batch",
      "Seeded",
      "First emerged",
      "Transplanted",
      "Placed in greenhouse",
      "Days to first emergence",
      "Emergence to transplant",
      "Seeding to greenhouse",
      "Planned planting"
    ]);
    const cells = (batch: string) =>
      within(within(table).getByRole("rowheader", { name: batch }).closest("tr")!).getAllByRole("cell").map((c) => c.textContent);
    expect(cells("Batch 1")).toEqual(["Feb 1, 2026", "Feb 8, 2026", "", "", "7 days", "", "", ""]);
    expect(cells("Batch 2")).toEqual(["Feb 15, 2026", "", "", "", "", "", "", ""]);
    expect(screen.getByRole("heading", { level: 3, name: "Bell Peppers" })).toBeInTheDocument();
    expect(within(screen.getByRole("heading", { level: 4, name: /Old Yellow/ })).getByText("Tracking off")).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Season" }), "2025");
    expect(await screen.findByText("42 days")).toBeInTheDocument();
    expect(api.current!.calls.at(-1)?.path).toBe("/api/plant-stages/report?season=2025");
    const red2025 = screen.getByRole("heading", { level: 4, name: "Red Bell A" }).parentElement!;
    const row = within(within(red2025).getByRole("table")).getByRole("rowheader", { name: /Batch 1/ }).closest("tr")!;
    expect(within(row).getAllByRole("cell").map((c) => c.textContent)).toEqual(["Feb 1, 2025", "", "", "Mar 15, 2025", "", "", "42 days", ""]);
    expect(screen.queryByRole("heading", { level: 4, name: /Old Yellow/ })).not.toBeInTheDocument();
  });
});
