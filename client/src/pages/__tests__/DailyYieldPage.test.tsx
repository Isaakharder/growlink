import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Daily Yield (desktop): the projection card moved from the Dashboard, with
// each variety's projected kg by size, and the raw samples kept below it.
const state = vi.hoisted(() => ({ projection: null as unknown, samples: [] as unknown[], paths: [] as string[] }));
vi.mock("../../lib/api", () => ({
  apiFetch: (path: string) => {
    state.paths.push(path);
    const body = path === "/api/daily-yield/projection" ? state.projection : path === "/api/daily-yield-samples" ? state.samples : null;
    return Promise.resolve({ ok: body !== null, status: body !== null ? 200 : 404, json: async () => body });
  }
}));

import { DailyYieldPage } from "../DailyYieldPage";

const base = {
  sampledRowCount: 14,
  lastSampleDate: "2026-11-25",
  lastUpdatedAt: "2026-11-25T14:30:00Z",
  lastEnteredByName: "Alex Green",
  lastEnteredByInitials: "AG"
};

const PROJECTION = {
  hasProjection: true,
  sessionYear: 2026,
  sessionWeek: 48,
  sampledRowCount: 17,
  byVariety: [
    {
      ...base,
      varietyId: "red",
      varietyName: "Ruby Crown",
      color: "red",
      projectedKg: 1240,
      projectedCases: 82,
      sizeBreakdown: {
        status: "available",
        source: { year: 2026, week: 47, packedDate: "2026-11-20" },
        rows: [
          { kind: "size", sizeId: "lg", name: "Large", share: 0.5, sharePercent: 50, projectedKg: 620, projectedKgRounded: 620 },
          { kind: "size", sizeId: "xl", name: "Extra Large", share: 0.3, sharePercent: 30, projectedKg: 372, projectedKgRounded: 372 },
          { kind: "not_sized", sizeId: null, name: "Not sized", share: 0.2, sharePercent: 20, projectedKg: 248, projectedKgRounded: 248 }
        ]
      }
    },
    {
      ...base,
      varietyId: "yellow",
      varietyName: "Sun Gold",
      color: "yellow",
      projectedKg: 300,
      projectedCases: 60,
      sampledRowCount: 3,
      sizeBreakdown: { status: "unavailable", reason: "no_size_breakdown", source: { year: 2026, week: 48, packedDate: null } }
    },
    {
      ...base,
      varietyId: "green",
      varietyName: "Emerald",
      color: "green",
      projectedKg: 50,
      projectedCases: 10,
      sizeBreakdown: { status: "unavailable", reason: "no_harvest", source: null }
    }
  ],
  byColor: [],
  grandTotal: 152
};

const SAMPLE = {
  id: "s1",
  varietyId: "red",
  varietyName: "Ruby Crown",
  varietyColor: "red",
  phaseName: "Phase 1",
  rowLabel: null,
  rowNumber: 4,
  sampleDate: "2026-11-25",
  sessionYear: 2026,
  sessionWeek: 48,
  binFillPercent: 80,
  kgPerFullBin: 400,
  kgPerCase: 5,
  calculatedSampleKg: 320,
  calculatedKgPerStem: 0.533,
  createdAt: "2026-11-25T14:30:00Z",
  enteredByName: "Alex Green",
  enteredByInitials: "AG"
};

beforeEach(() => {
  state.projection = PROJECTION;
  state.samples = [SAMPLE];
  state.paths = [];
});

function renderPage() {
  return render(
    <MemoryRouter>
      <DailyYieldPage />
    </MemoryRouter>
  );
}

const varietyCard = (id: string) => screen.getByTestId(`dyp-card-${id}`);

describe("Daily Yield page", () => {
  it("is titled Daily Yield and shows the moved projection card with its calculations and status", async () => {
    renderPage();
    expect(screen.getByRole("heading", { level: 1, name: "Daily Yield" })).toBeInTheDocument();
    const card = (await screen.findByRole("heading", { level: 2, name: "Daily Yield Projection" })).closest(
      ".coming-soon-card"
    ) as HTMLElement;
    expect(card).toHaveTextContent("Week 48, 2026");
    expect(card).toHaveTextContent("Not recorded/actual yield.");

    const red = varietyCard("red");
    expect(red).toHaveTextContent("Ruby Crown");
    expect(red).toHaveTextContent("1,240 kg");
    expect(red).toHaveTextContent("82 cases");
    expect(red).toHaveTextContent("14 sampled rows");
    expect(red).toHaveTextContent("Projection Ready");
    expect(varietyCard("yellow")).toHaveTextContent("Sample 1 more row for a more reliable estimate.");
    expect(state.paths).toContain("/api/daily-yield/projection");
  });

  it("shows projected kg by size with share, Not sized, a total equal to the projection, and the source week", async () => {
    renderPage();
    const breakdown = await screen.findByRole("group", { name: "Projected kg by size for Ruby Crown" });
    const rows = within(breakdown)
      .getAllByRole("row")
      .map((row) => within(row).getAllByRole(row.querySelector("th") ? "columnheader" : "cell").map((c) => c.textContent));
    expect(rows).toEqual([
      ["Size", "Share", "Projected kg"],
      ["Large", "50.0%", "620 kg"],
      ["Extra Large", "30.0%", "372 kg"],
      ["Not sized", "20.0%", "248 kg"],
      ["Total projected", "100.0%", "1,240 kg"]
    ]);
    expect(breakdown).toHaveTextContent("Projection");
    expect(breakdown).toHaveTextContent(/Size mix from latest harvest: Week 47, 2026 \(last packed Nov 20, 2026\)/);
  });

  it("says Size breakdown unavailable, with the reason, instead of showing older data", async () => {
    renderPage();
    const yellow = await screen.findByRole("group", { name: "Projected kg by size for Sun Gold" });
    expect(yellow).toHaveTextContent("Size breakdown unavailable");
    expect(yellow).toHaveTextContent("The latest harvest, Week 48, 2026, has no sizes recorded.");
    expect(within(yellow).queryByRole("table")).toBeNull();

    const green = screen.getByRole("group", { name: "Projected kg by size for Emerald" });
    expect(green).toHaveTextContent("Size breakdown unavailable");
    expect(green).toHaveTextContent("No harvest has been saved for this variety yet.");
  });

  it("keeps raw samples available below the projection, collapsed by default", async () => {
    const user = userEvent.setup();
    renderPage();
    const summary = await screen.findByText("Raw samples (1)");
    const details = summary.closest("details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    await user.click(summary);
    expect(details.open).toBe(true);
    expect(within(details).getByRole("table")).toHaveTextContent("Row 4 (Phase 1)");
  });

  it("explains when there is no projection this week", async () => {
    state.projection = { hasProjection: false };
    renderPage();
    await waitFor(() => expect(screen.getByText(/No projection for this week yet/)).toBeInTheDocument());
  });
});
