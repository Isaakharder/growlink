import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Link, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Daily Yield (desktop): the projection card moved from the Dashboard, with
// each variety's projected kg by size, a what-if Harvest % per variety kept in
// page memory only, estimated case equivalents from the variety's configured
// case weight, and the raw samples below.
const state = vi.hoisted(() => ({
  projection: null as unknown,
  samples: [] as unknown[],
  calls: [] as Array<{ path: string; method: string }>
}));
vi.mock("../../lib/api", () => ({
  apiFetch: (path: string, init?: RequestInit) => {
    state.calls.push({ path, method: (init?.method ?? "GET").toUpperCase() });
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

const sized = (rows: Array<[string, number, number, number]>) => ({
  status: "available",
  source: { year: 2026, week: 47, packedDate: "2026-11-20" },
  rows: rows.map(([name, share, kg, rounded]) => ({
    kind: name === "Not sized" ? "not_sized" : "size",
    sizeId: name === "Not sized" ? null : name.toLowerCase(),
    name,
    share,
    sharePercent: share * 100,
    projectedKg: kg,
    projectedKgRounded: rounded
  }))
});

function projection(redKg = 1240) {
  return {
    hasProjection: true,
    sessionYear: 2026,
    sessionWeek: 48,
    sampledRowCount: 24,
    byVariety: [
      {
        ...base,
        varietyId: "red",
        varietyName: "Ruby Crown",
        color: "red",
        projectedKg: redKg,
        projectedCases: 82,
        caseKg: 5.15,
        sizeBreakdown: sized([
          ["Large", 0.5, redKg * 0.5, Math.round(redKg * 0.5)],
          ["Extra Large", 0.3, redKg * 0.3, Math.round(redKg * 0.3)],
          ["Not sized", 0.2, redKg * 0.2, Math.round(redKg * 0.2)]
        ])
      },
      {
        ...base,
        varietyId: "orange",
        varietyName: "Sunrise Orange",
        color: "orange",
        projectedKg: 100,
        projectedCases: 20,
        caseKg: null,
        sizeBreakdown: sized([
          ["Large", 0.6, 60, 60],
          ["Not sized", 0.4, 40, 40]
        ])
      },
      {
        ...base,
        varietyId: "yellow",
        varietyName: "Sun Gold",
        color: "yellow",
        projectedKg: 300,
        projectedCases: 60,
        sampledRowCount: 3,
        caseKg: 5,
        sizeBreakdown: { status: "unavailable", reason: "no_size_breakdown", source: { year: 2026, week: 48, packedDate: null } }
      },
      {
        ...base,
        varietyId: "green",
        varietyName: "Emerald",
        color: "green",
        projectedKg: 50,
        projectedCases: 10,
        caseKg: 4,
        sizeBreakdown: { status: "unavailable", reason: "no_harvest", source: null }
      }
    ],
    byColor: [],
    grandTotal: 172
  };
}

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

let setItem: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  state.projection = projection();
  state.samples = [SAMPLE];
  state.calls = [];
  setItem = vi.spyOn(Storage.prototype, "setItem");
});
afterEach(() => setItem.mockRestore());

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}${location.hash}`}</output>;
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/yield/daily-yield"]}>
      <Routes>
        <Route
          path="/yield/daily-yield"
          element={
            <>
              <Link to="/yield/analytics">Go to analytics</Link>
              <DailyYieldPage />
            </>
          }
        />
        <Route path="/yield/analytics" element={<Link to="/yield/daily-yield">Back to Daily Yield</Link>} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>
  );
}

const card = (id: string) => screen.getByTestId(`dyp-card-${id}`);
const harvestInput = (name: string) => screen.getByRole("textbox", { name: `Harvest % for ${name}` }) as HTMLInputElement;
const sizeTable = (name: string) =>
  within(screen.getByRole("group", { name: `Projected kg by size for ${name}` }))
    .getAllByRole("row")
    .map((row) => within(row).getAllByRole(row.querySelector("th") ? "columnheader" : "cell").map((c) => c.textContent));

async function setHarvest(user: ReturnType<typeof userEvent.setup>, name: string, value: string) {
  const input = harvestInput(name);
  await user.clear(input);
  if (value !== "") await user.type(input, value);
  await user.tab();
}

describe("Daily Yield page", () => {
  it("is titled Daily Yield and shows the moved projection card with its calculations and status", async () => {
    renderPage();
    expect(screen.getByRole("heading", { level: 1, name: "Daily Yield" })).toBeInTheDocument();
    const projectionCard = (await screen.findByRole("heading", { level: 2, name: "Daily Yield Projection" })).closest(
      ".coming-soon-card"
    ) as HTMLElement;
    expect(projectionCard).toHaveTextContent("Week 48, 2026");
    expect(projectionCard).toHaveTextContent("Not recorded/actual yield.");

    const red = card("red");
    expect(red).toHaveTextContent("Ruby Crown");
    expect(red).toHaveTextContent("1,240 kg");
    expect(red).toHaveTextContent("82 cases");
    expect(red).toHaveTextContent("14 sampled rows");
    expect(red).toHaveTextContent("Projection Ready");
    expect(card("yellow")).toHaveTextContent("Sample 1 more row for a more reliable estimate.");
  });

  it("at the default 100% shows size, share, projected kg and estimated cases from the variety's case weight", async () => {
    renderPage();
    await screen.findByRole("group", { name: "Projected kg by size for Ruby Crown" });
    expect(harvestInput("Ruby Crown").value).toBe("100");
    // 620 / 5.15 = 120.388…, 372 / 5.15 = 72.233…, 248 / 5.15 = 48.155…, 1240 / 5.15 = 240.776…
    expect(sizeTable("Ruby Crown")).toEqual([
      ["Size", "Share", "Projected kg", "Est. cases"],
      ["Large", "50.0%", "620 kg", "120.4"],
      ["Extra Large", "30.0%", "372 kg", "72.2"],
      ["Not sized", "20.0%", "248 kg", "48.2"],
      ["Total projected", "100.0%", "1,240 kg", "240.8"]
    ]);
    expect(card("red")).toHaveTextContent("Est. cases at 5.15 kg/case: case equivalents, not packed cases.");
    expect(within(card("red")).getByTestId("dyp-whatif-red")).toHaveTextContent("At 100% harvest1,240 kg · 240.8 est. cases");
    expect(card("red")).not.toHaveTextContent(/What-if (at|kg|\d)|Total what-if/);
    expect(screen.getByRole("group", { name: "Projected kg by size for Ruby Crown" })).toHaveTextContent(
      /Size mix from latest harvest: Week 47, 2026 \(last packed Nov 20, 2026\)/
    );
  });

  it("applies each variety's Harvest % independently to its kg, size kg and cases; shares are unchanged", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("group", { name: "Projected kg by size for Ruby Crown" });

    await setHarvest(user, "Ruby Crown", "50");
    // 310 / 5.15 = 60.194…, 186 / 5.15 = 36.116…, 124 / 5.15 = 24.077…, 620 / 5.15 = 120.388…
    expect(sizeTable("Ruby Crown")).toEqual([
      ["Size", "Share", "What-if kg", "Est. cases"],
      ["Large", "50.0%", "310 kg", "60.2"],
      ["Extra Large", "30.0%", "186 kg", "36.1"],
      ["Not sized", "20.0%", "124 kg", "24.1"],
      ["Total what-if", "100.0%", "620 kg", "120.4"]
    ]);
    expect(card("red")).toHaveTextContent("What-if 50%");
    expect(within(card("red")).getByTestId("dyp-whatif-red")).toHaveTextContent("What-if at 50% harvest620 kg · 120.4 est. cases");
    // The original projection is shown unchanged.
    expect(within(card("red")).getByText("1,240 kg")).toBeInTheDocument();

    // Other varieties stay at 100%.
    expect(harvestInput("Sun Gold").value).toBe("100");
    expect(within(card("yellow")).getByTestId("dyp-whatif-yellow")).toHaveTextContent("At 100% harvest300 kg · 60.0 est. cases");

    await setHarvest(user, "Sun Gold", "0");
    expect(within(card("yellow")).getByTestId("dyp-whatif-yellow")).toHaveTextContent("What-if at 0% harvest0 kg · 0.0 est. cases");
    expect(within(card("red")).getByTestId("dyp-whatif-red")).toHaveTextContent("620 kg");

    // Combined totals use the adjusted projections: 620 + 100 + 0 + 50 = 770 kg;
    // cases 120.388 + 0 + 12.5 = 132.9 (Sunrise Orange has no case weight).
    const totals = screen.getByTestId("dyp-totals");
    expect(totals).toHaveTextContent("All varieties, projected1,690 kg");
    expect(totals).toHaveTextContent("All varieties, what-if with Harvest %770 kg · 132.9 est. cases");
    expect(totals).toHaveTextContent("Est. cases leave out 1 variety without a case weight.");

    await setHarvest(user, "Ruby Crown", "100");
    expect(sizeTable("Ruby Crown")[4]).toEqual(["Total projected", "100.0%", "1,240 kg", "240.8"]);
  });

  it("accepts decimals, and size kg still add up to the adjusted total", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("group", { name: "Projected kg by size for Ruby Crown" });
    await setHarvest(user, "Ruby Crown", "72.5");
    // 1240 × 0.725 = 899; rows 449.5 / 269.7 / 179.8 round to 449 / 270 / 180 (sum 899).
    // Cases from unrounded kg: 449.5 / 5.15 = 87.28…, 269.7 / 5.15 = 52.36…, 179.8 / 5.15 = 34.91…, 899 / 5.15 = 174.56…
    expect(sizeTable("Ruby Crown")).toEqual([
      ["Size", "Share", "What-if kg", "Est. cases"],
      ["Large", "50.0%", "449 kg", "87.3"],
      ["Extra Large", "30.0%", "270 kg", "52.4"],
      ["Not sized", "20.0%", "180 kg", "34.9"],
      ["Total what-if", "100.0%", "899 kg", "174.6"]
    ]);
  });

  it("refuses values outside 0–100 or not numbers, and keeps using the last valid Harvest %", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("group", { name: "Projected kg by size for Ruby Crown" });
    await setHarvest(user, "Ruby Crown", "50");

    for (const bad of ["101", "-5", "abc", "50%", "1e2", ""]) {
      await setHarvest(user, "Ruby Crown", bad);
      expect(harvestInput("Ruby Crown")).toHaveAttribute("aria-invalid", "true");
      expect(within(card("red")).getByRole("alert")).toHaveTextContent(/Still using 50%/);
      expect(sizeTable("Ruby Crown")[4]).toEqual(["Total what-if", "100.0%", "620 kg", "120.4"]);
    }

    await setHarvest(user, "Ruby Crown", "100.0");
    expect(harvestInput("Ruby Crown")).not.toHaveAttribute("aria-invalid");
    expect(sizeTable("Ruby Crown")[4]).toEqual(["Total projected", "100.0%", "1,240 kg", "240.8"]);
  });

  it("shows — and 'Set case weight in Varieties' when a variety has no case weight; nothing is guessed", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("group", { name: "Projected kg by size for Sunrise Orange" });
    expect(card("orange")).toHaveTextContent("Est. cases: — Set case weight in Varieties");
    expect(sizeTable("Sunrise Orange")).toEqual([
      ["Size", "Share", "Projected kg", "Est. cases"],
      ["Large", "60.0%", "60 kg", "—"],
      ["Not sized", "40.0%", "40 kg", "—"],
      ["Total projected", "100.0%", "100 kg", "—"]
    ]);
    await setHarvest(user, "Sunrise Orange", "50");
    expect(sizeTable("Sunrise Orange")[3]).toEqual(["Total what-if", "100.0%", "50 kg", "—"]);
    expect(within(card("orange")).getByTestId("dyp-whatif-orange")).toHaveTextContent("50 kg · — est. cases");
  });

  it("keeps each Harvest % through a background refresh, applied to the refreshed projection", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("group", { name: "Projected kg by size for Ruby Crown" });
    await setHarvest(user, "Ruby Crown", "50");
    await setHarvest(user, "Sun Gold", "abc");

    state.projection = projection(1300);
    const before = state.calls.filter((c) => c.path === "/api/daily-yield/projection").length;
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(within(card("red")).getByText("1,300 kg")).toBeInTheDocument());
    expect(state.calls.filter((c) => c.path === "/api/daily-yield/projection").length).toBe(before + 1);

    expect(harvestInput("Ruby Crown").value).toBe("50");
    expect(sizeTable("Ruby Crown")[4]).toEqual(["Total what-if", "100.0%", "650 kg", "126.2"]);
    expect(harvestInput("Sun Gold").value).toBe("abc");
    expect(within(card("yellow")).getByRole("alert")).toBeInTheDocument();
  });

  it("resets every Harvest % to 100% after leaving the page and coming back", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("group", { name: "Projected kg by size for Ruby Crown" });
    await setHarvest(user, "Ruby Crown", "40");
    await setHarvest(user, "Emerald", "10");

    await user.click(screen.getByRole("link", { name: "Go to analytics" }));
    expect(screen.queryByRole("textbox", { name: "Harvest % for Ruby Crown" })).toBeNull();
    await user.click(screen.getByRole("link", { name: "Back to Daily Yield" }));

    await screen.findByRole("group", { name: "Projected kg by size for Ruby Crown" });
    expect(harvestInput("Ruby Crown").value).toBe("100");
    expect(harvestInput("Emerald").value).toBe("100");
    expect(sizeTable("Ruby Crown")[4]).toEqual(["Total projected", "100.0%", "1,240 kg", "240.8"]);
  });

  it("keeps Harvest % in page memory only: no API writes, browser storage or URL changes", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("group", { name: "Projected kg by size for Ruby Crown" });
    await setHarvest(user, "Ruby Crown", "65");
    await setHarvest(user, "Sun Gold", "12.5");
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());

    expect(state.calls.every((c) => c.method === "GET")).toBe(true);
    expect(new Set(state.calls.map((c) => c.path))).toEqual(new Set(["/api/daily-yield/projection", "/api/daily-yield-samples"]));
    expect(setItem).not.toHaveBeenCalled();
    expect(screen.getByTestId("location")).toHaveTextContent(/^\/yield\/daily-yield$/);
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
