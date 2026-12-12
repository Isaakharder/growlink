import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPlantStagesApi } from "./plantStagesTestApi";
import { TODAY, fixture } from "./plantStagesFixture";

// Mobile Plant Stages, as a stage logger uses it on a phone: open an active
// batch and log its next stage (today by default, changeable), start a batch
// before any rows or planting exist, skip and correct stages, link a
// planting later. Two batches of one variety stay separate. Permissions and
// routes are covered in PlantStages.access.test.tsx.
const api = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import("./plantStagesTestApi").createPlantStagesApi> }));
vi.mock("../../lib/api", async () => ({
  ...(await vi.importActual<typeof import("../../lib/api")>("../../lib/api")),
  apiFetch: (path: string, options?: RequestInit) => api.current!.apiFetch(path, options)
}));
vi.mock("../../hooks/usePermissions", () => ({
  usePermissions: () => ({ loading: false, can: () => true, canAny: () => true })
}));

import { MobilePlantStagesPage } from "../MobilePlantStagesPage";

const writes = () => api.current!.calls.filter((c) => c.method !== "GET");
const card = async (name: string) => (await screen.findByRole("heading", { level: 3, name })).closest("li") as HTMLElement;
const stageRow = (scope: HTMLElement, stage: string) =>
  within(scope).getByText(stage, { selector: ".plant-stages-timeline-label" }).closest("li") as HTMLElement;

beforeEach(() => {
  api.current = createPlantStagesApi(fixture());
});

describe("Mobile Plant Stages", () => {
  it("lists active batches; two batches of one variety are separate cards; finished ones on request", async () => {
    render(<MobilePlantStagesPage />);
    const one = await card("Red Bell A Batch 1");
    const two = await card("Red Bell A Batch 2");
    expect(within(stageRow(one, "First emerged")).getByText("Feb 8, 2026")).toBeInTheDocument();
    expect(within(stageRow(two, "First emerged")).getByText("Not yet")).toBeInTheDocument();
    expect(within(one).getByRole("button", { name: "Log Transplanted for Red Bell A Batch 1" })).toBeInTheDocument();
    expect(within(two).getByRole("button", { name: "Log First emerged for Red Bell A Batch 2" })).toBeInTheDocument();
    expect(screen.queryByText("Bell Peppers · 2025 · finished")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "All batches" }));
    expect(await screen.findByText("Bell Peppers · 2025 · finished")).toBeInTheDocument();
  });

  it("logs the next stage dated today in two taps", async () => {
    render(<MobilePlantStagesPage />);
    const one = await card("Red Bell A Batch 1");
    await userEvent.click(within(one).getByRole("button", { name: "Log Transplanted for Red Bell A Batch 1" }));
    expect(within(one).getByLabelText("Stage")).toHaveValue("transplanted_on");
    expect(within(one).getByLabelText("Date")).toHaveValue(TODAY);
    await userEvent.click(within(one).getByRole("button", { name: "Save Transplanted" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Red Bell A Batch 1: Transplanted saved.");
    expect(writes()).toEqual([{ method: "PATCH", path: "/api/plant-stages/batches/b1", body: { transplanted_on: TODAY } }]);
    const after = await card("Red Bell A Batch 1");
    expect(within(stageRow(after, "Transplanted")).getByText("Mar 10, 2026")).toBeInTheDocument();
    expect(within(after).getByRole("button", { name: "Log Placed in greenhouse for Red Bell A Batch 1" })).toBeInTheDocument();
  });

  it("the date can be changed; an out-of-order date is flagged and not saved", async () => {
    render(<MobilePlantStagesPage />);
    const one = await card("Red Bell A Batch 1");
    await userEvent.click(within(one).getByRole("button", { name: "Log Transplanted for Red Bell A Batch 1" }));
    const date = within(one).getByLabelText("Date");

    fireEvent.change(date, { target: { value: "2026-02-05" } });
    expect(within(one).getByRole("alert")).toHaveTextContent("Transplanted (Feb 5, 2026) can't be before First emerged (Feb 8, 2026).");
    expect(within(one).getByRole("button", { name: "Save Transplanted" })).toBeDisabled();

    fireEvent.change(date, { target: { value: "2026-03-20" } });
    expect(within(one).getByRole("alert")).toHaveTextContent("Transplanted can't be in the future (today is Mar 10, 2026).");

    fireEvent.change(date, { target: { value: "2026-02-20" } });
    expect(within(one).queryByRole("alert")).not.toBeInTheDocument();
    await userEvent.click(within(one).getByRole("button", { name: "Save Transplanted" }));
    await screen.findByRole("status");
    expect(writes()).toEqual([{ method: "PATCH", path: "/api/plant-stages/batches/b1", body: { transplanted_on: "2026-02-20" } }]);
  });

  it("starts a batch at seeding, before any rows or planting, for tracked varieties only", async () => {
    render(<MobilePlantStagesPage />);
    await card("Red Bell A Batch 1");
    await userEvent.click(screen.getByRole("button", { name: "+ Start batch" }));
    const variety = screen.getByLabelText("Variety");
    expect(within(variety).getAllByRole("option").map((o) => o.textContent)).toEqual(["Red Bell A", "Mini Cuke"]);
    expect(screen.getByLabelText("Seeded")).toHaveValue(TODAY);
    expect(screen.getByLabelText("Season")).toHaveValue("2026");
    await userEvent.click(screen.getByRole("button", { name: "Start batch" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Started Red Bell A Batch 3 (2026).");
    expect(writes()).toEqual([{ method: "POST", path: "/api/plant-stages/batches", body: { variety_id: "v-red", season: 2026, seeded_on: TODAY } }]);
    const three = await card("Red Bell A Batch 3");
    expect(within(three).getByText("Not linked to a planting yet.")).toBeInTheDocument();
    expect(within(three).getByRole("button", { name: "Log First emerged for Red Bell A Batch 3" })).toBeInTheDocument();
  });

  it("a batch can be started without a seeding date and named", async () => {
    render(<MobilePlantStagesPage />);
    await card("Red Bell A Batch 1");
    await userEvent.click(screen.getByRole("button", { name: "+ Start batch" }));
    await userEvent.selectOptions(screen.getByLabelText("Variety"), "Mini Cuke");
    await userEvent.click(screen.getByRole("button", { name: "Clear Seeded" }));
    await userEvent.type(screen.getByLabelText("Batch name (optional)"), "Trial tray");
    await userEvent.click(screen.getByRole("button", { name: "Start batch" }));
    await screen.findByRole("status");
    expect(writes()[0].body).toEqual({ variety_id: "v-cuke", season: 2026, seeded_on: null, label: "Trial tray" });
    const trial = await card("Mini Cuke Trial tray");
    expect(within(trial).getByRole("button", { name: "Log Seeded for Mini Cuke Trial tray" })).toBeInTheDocument();
  });

  it("skipped stages: logging a later stage leaves the earlier ones blank, shown as Skipped", async () => {
    render(<MobilePlantStagesPage />);
    const two = await card("Red Bell A Batch 2");
    await userEvent.click(within(two).getByRole("button", { name: "Log First emerged for Red Bell A Batch 2" }));
    await userEvent.selectOptions(within(two).getByLabelText("Stage"), "placed_in_greenhouse_on");
    fireEvent.change(within(two).getByLabelText("Date"), { target: { value: "2026-03-09" } });
    await userEvent.click(within(two).getByRole("button", { name: "Save Placed in greenhouse" }));
    await screen.findByRole("status");
    expect(writes()).toEqual([{ method: "PATCH", path: "/api/plant-stages/batches/b2", body: { placed_in_greenhouse_on: "2026-03-09" } }]);
    const after = await card("Red Bell A Batch 2");
    expect(within(stageRow(after, "First emerged")).getByText("Skipped")).toBeInTheDocument();
    expect(within(stageRow(after, "Transplanted")).getByText("Skipped")).toBeInTheDocument();
    expect(within(after).getByRole("button", { name: "Finish Red Bell A Batch 2" })).toBeInTheDocument();
  });

  it("corrections: change one date and clear another; only the changed stages are sent", async () => {
    render(<MobilePlantStagesPage />);
    const one = await card("Red Bell A Batch 1");
    await userEvent.click(within(one).getByRole("button", { name: "Correct dates for Red Bell A Batch 1" }));
    fireEvent.change(within(one).getByLabelText("First emerged"), { target: { value: "2026-02-07" } });
    await userEvent.click(within(one).getByRole("button", { name: "Clear Seeded" }));
    await userEvent.click(within(one).getByRole("button", { name: "Save dates" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Red Bell A Batch 1: dates saved.");
    expect(writes()).toEqual([{ method: "PATCH", path: "/api/plant-stages/batches/b1", body: { seeded_on: null, first_emerged_on: "2026-02-07" } }]);
  });

  it("links a batch to its variety's planting later", async () => {
    render(<MobilePlantStagesPage />);
    const two = await card("Red Bell A Batch 2");
    await userEvent.click(within(two).getByRole("button", { name: "Details for Red Bell A Batch 2" }));
    const planting = within(two).getByLabelText("Planting");
    await waitFor(() => expect(planting).toBeEnabled());
    await userEvent.selectOptions(planting, "Planned Apr 1, 2026");
    await userEvent.click(within(two).getByRole("button", { name: "Save details" }));
    await screen.findByRole("status");
    expect(writes()).toEqual([{ method: "PATCH", path: "/api/plant-stages/batches/b2", body: { planting_id: "p-red" } }]);
    expect(within(await card("Red Bell A Batch 2")).getByText("Planting: planned Apr 1, 2026")).toBeInTheDocument();
  });

  it("a variety with tracking turned off keeps its batch and dates, read-only", async () => {
    render(<MobilePlantStagesPage />);
    const old = await card("Old Yellow Batch 1");
    expect(within(stageRow(old, "First emerged")).getByText("Jan 29, 2026")).toBeInTheDocument();
    expect(within(old).getByText("Track plant stages is off for Old Yellow, so this batch is read-only.")).toBeInTheDocument();
    expect(within(old).queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows the server's message when a save is refused", async () => {
    render(<MobilePlantStagesPage />);
    const one = await card("Red Bell A Batch 1");
    api.current!.state.varieties[0].track_stages = false; // turned off on desktop meanwhile
    await userEvent.click(within(one).getByRole("button", { name: "Log Transplanted for Red Bell A Batch 1" }));
    await userEvent.click(within(one).getByRole("button", { name: "Save Transplanted" }));
    expect(await within(one).findByText("Track plant stages is off for Red Bell A.")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
