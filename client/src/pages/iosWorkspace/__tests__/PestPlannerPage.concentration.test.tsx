import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLANNER_SETUP_ROUTES } from "../../../lib/pestPlanner/__tests__/plannerFixtures";

// The iOS Pest Planner with a concentration rate (mL or L per 1,000 L water,
// % v/v): the form says what the rate is applied to, no amount is shown until
// the planned water volume is valid, Review plan shows the rate, water,
// product and each full and partial batch, and the unit survives saving and
// reopening a job to edit it. In-memory fixtures only.

const apiFetch = vi.fn();
vi.mock("../../../lib/api", () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));
vi.mock("../../../hooks/usePermissions", () => ({
  usePermissions: () => ({ loading: false, isOwnerOrAdmin: false, can: () => true, canAny: () => true })
}));

import PestPlannerPage from "../PestPlannerPage";

let jobs: unknown[];

beforeEach(() => {
  jobs = [];
  apiFetch.mockImplementation((path: string, init?: { method?: string }) => {
    if (init?.method === "POST" || init?.method === "PUT") return Promise.resolve({ ok: true, status: 200, json: async () => ({ id: "saved" }) });
    if (path === "/api/pest/todos?status=active") return Promise.resolve({ ok: true, status: 200, json: async () => jobs });
    if (!(path in PLANNER_SETUP_ROUTES)) throw new Error(`Unexpected request: ${path}`);
    return Promise.resolve({ ok: true, status: 200, json: async () => PLANNER_SETUP_ROUTES[path] });
  });
});
afterEach(() => vi.clearAllMocks());

function renderPage() {
  const user = userEvent.setup();
  render(
    <MemoryRouter>
      <PestPlannerPage />
    </MemoryRouter>
  );
  return user;
}
const facts = (label: string) =>
  Object.fromEntries(Array.from(screen.getByLabelText(label).querySelectorAll("div")).map((d) => [d.querySelector("dt")!.textContent, d.querySelector("dd")!.textContent]));
const prefixed = (prefix: string, o: Record<string, string | null>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [`${prefix} ${k}`, v]));
type User = ReturnType<typeof userEvent.setup>;

/** Spray, Kontos, Phase 1, Bogaerts at 5,000 L/acre in 200 L batches: 494.2 L of water → 200 + 200 + 94.2 L. */
async function bogaertsPlan(user: User, form: HTMLElement, rate: string, unit: string) {
  await user.click(within(form).getByRole("radio", { name: "Spray" }));
  await user.selectOptions(within(form).getByLabelText("Product"), "chem-liquid");
  await user.type(within(form).getByLabelText("Rate"), rate);
  await user.selectOptions(within(form).getByLabelText("Rate unit"), unit);
  await user.click(within(form).getByRole("checkbox", { name: /Phase 1/ }));
  await user.click(within(form).getByRole("radio", { name: "Bogaerts Qii-Jet" }));
  await user.type(within(form).getByLabelText("Target spray volume"), "5000");
  await user.type(within(form).getByLabelText("Active nozzles"), "12");
  await user.type(within(form).getByLabelText("Pressure (PSI)"), "110");
  await user.click(within(form).getByRole("radio", { name: "Custom" }));
  await user.type(within(form).getByLabelText("Custom batch size (L)"), "200");
}

async function newPlan(user: User) {
  await user.click(await screen.findByRole("button", { name: "New plan" }));
  return screen.findByRole("form", { name: "New plan" });
}

describe("concentration rates on iOS", () => {
  it("offers the three new units for a liquid spray, says what each applies to, and keeps per-area units", async () => {
    const user = renderPage();
    const form = await newPlan(user);
    await user.click(within(form).getByRole("radio", { name: "Spray" }));
    await user.selectOptions(within(form).getByLabelText("Product"), "chem-liquid");
    const unit = within(form).getByLabelText("Rate unit");
    expect(within(unit).getAllByRole("option").map((o) => o.textContent)).toEqual([
      "ml / acre", "L / acre", "ml / hectare", "L / hectare", "mL / 1,000 L water", "L / 1,000 L water", "% v/v (of final spray volume)"
    ]);
    // Nothing is prefilled.
    expect((within(form).getByLabelText("Rate") as HTMLInputElement).value).toBe("");
    await user.selectOptions(unit, "ml_per_1000_L_water");
    expect(within(form).getByText(/^Applied to the planned water volume/)).toBeInTheDocument();
    await user.selectOptions(unit, "percent_v_v");
    expect(within(form).getByText(/^Product as a % of the final mixed volume \(water \+ product\)/)).toBeInTheDocument();
    // On a drench they're spray-only.
    await user.click(within(form).getByRole("radio", { name: "Drench" }));
    expect(within(unit).getByRole("option", { name: "% v/v (of final spray volume) (spray only)" })).toBeDisabled();
  });

  it("can't be reviewed until the planned water volume is known", async () => {
    const user = renderPage();
    const form = await newPlan(user);
    await user.click(within(form).getByRole("radio", { name: "Spray" }));
    await user.selectOptions(within(form).getByLabelText("Product"), "chem-liquid");
    await user.type(within(form).getByLabelText("Rate"), "500");
    await user.selectOptions(within(form).getByLabelText("Rate unit"), "ml_per_1000_L_water");
    await user.click(within(form).getByRole("checkbox", { name: /Phase 1/ }));
    await user.selectOptions(within(form).getByLabelText("Sprayer"), "sprayer-linked");
    const review = within(form).getByRole("button", { name: "Review plan" });
    expect(review).toBeDisabled();
    expect(within(form).getByRole("status")).toHaveTextContent(/^Choose a speed and nozzles open in Sprayer Details .* the mL \/ 1,000 L water rate is applied to it\.$/);
    await user.selectOptions(within(form).getByLabelText("Speed (m/min)"), "25");
    expect(review).toBeEnabled();
  });

  it("Review plan: rate and unit, water, final mix, product, full batches and the partial last one; then saves it", async () => {
    const user = renderPage();
    const form = await newPlan(user);
    await bogaertsPlan(user, form, "1", "percent_v_v");
    await user.click(within(form).getByRole("button", { name: "Review plan" }));
    await screen.findByRole("heading", { name: "Plan summary" });
    const summary = facts("Plan details");
    expect(summary).toMatchObject({
      Rate: "1 % v/v (of final spray volume)",
      "Rate applied to": "Final mixed volume (water + product)",
      "Total water": "494.2 L",
      "Final spray volume": "499.2 L (water + product)",
      "Product needed": "4.99 L"
    });
    expect(summary).not.toHaveProperty("Spray volume");
    // Each full and partial batch: water, product and estimated final mix, separately.
    expect(facts("2 full batches, each")).toEqual({ Water: "200 L", Product: "2.02 L", "Estimated final mix": "202.02 L" });
    expect(facts("Last batch")).toEqual({ Water: "94.2 L", Product: "951.6 ml", "Estimated final mix": "95.16 L" });
    // A tote mix has no configured capacity: volumes only, no warning.
    expect(screen.queryByText(/^Over tank capacity/)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Create spray job" }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/api/pest/todos", expect.objectContaining({ method: "POST" })));
    const body = JSON.parse(apiFetch.mock.calls.find(([, init]) => init?.method === "POST")![1].body);
    expect(body.chemical_snapshot).toMatchObject({ rate_value: "1", rate_unit: "percent_v_v" });
    expect(body.calculation_snapshot).toMatchObject({ rate_unit: "percent_v_v", rate_basis: "final_mix", tank_count: 3, tank_volume_l: 200, is_last_full: false });
    expect(body.calculation_snapshot.chem_per_full_tank_ml).toBeCloseTo(200000 / 99, 6);
  });

  it("equivalent mL and L rates review the same per-batch amounts", async () => {
    const amounts: Record<string, string>[] = [];
    for (const [rate, unit] of [["1250", "ml_per_1000_L_water"], ["1.25", "L_per_1000_L_water"]]) {
      const user = renderPage();
      const form = await newPlan(user);
      await bogaertsPlan(user, form, rate, unit);
      await user.click(within(form).getByRole("button", { name: "Review plan" }));
      await screen.findByRole("heading", { name: "Plan summary" });
      const { Rate, "Rate applied to": appliedTo, ...rest } = facts("Plan details");
      expect(appliedTo).toBe("Planned water volume");
      expect(Rate).toBe(`${rate} ${unit === "ml_per_1000_L_water" ? "mL" : "L"} / 1,000 L water`);
      amounts.push({ ...rest, ...prefixed("Full", facts("2 full batches, each")), ...prefixed("Last", facts("Last batch")) });
      document.body.innerHTML = "";
    }
    expect(amounts[0]).toEqual(amounts[1]);
    expect(amounts[0]).toMatchObject({
      "Total water": "494.2 L",
      "Product needed": "617.8 ml",
      "Full Water": "200 L",
      "Full Product": "250.0 ml",
      "Full Estimated final mix": "200.25 L",
      "Last Water": "94.2 L",
      "Last Product": "117.8 ml",
      "Last Estimated final mix": "94.33 L"
    });
    expect(amounts[0]).not.toHaveProperty("Final spray volume");
  });

  it("over the configured capacity: Review plan warns, the water and rate stay as planned, and it still saves", async () => {
    const user = renderPage();
    const form = await newPlan(user);
    await bogaertsPlan(user, form, "1", "percent_v_v");
    await user.click(within(form).getByRole("radio", { name: "Robot mix" }));
    await user.click(within(form).getByRole("checkbox", { name: /Robot A/ })); // 200 L onboard, 200 L batches
    await user.click(within(form).getByRole("button", { name: "Review plan" }));
    await screen.findByRole("heading", { name: "Plan summary" });
    expect(facts("Plan details")).toMatchObject({ "Onboard capacity": "200 L", "Total water": "494.2 L" });
    expect(facts("2 full batches, each")).toEqual({ Water: "200 L", Product: "2.02 L", "Estimated final mix": "202.02 L (over capacity)" });
    expect(facts("Last batch")).toEqual({ Water: "94.2 L", Product: "951.6 ml", "Estimated final mix": "95.16 L" });
    expect(screen.getByText(/^Over tank capacity\. Each full batch: about 202\.02 L of final mix \(200 L water \+ 2\.02 L product\), 2\.02 L more than the 200 L onboard capacity of the robot\./)).toBeInTheDocument();

    // No confirmation step: Save is available and saves the plan as entered.
    const create = screen.getByRole("button", { name: "Create spray job" });
    expect(create).toBeEnabled();
    await user.click(create);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/api/pest/todos", expect.objectContaining({ method: "POST" })));
    expect(screen.queryByRole("dialog")).toBeNull();
    const body = JSON.parse(apiFetch.mock.calls.find(([, init]) => init?.method === "POST")![1].body);
    expect(body.chemical_snapshot).toMatchObject({ rate_value: "1", rate_unit: "percent_v_v" });
    expect(body.tank_snapshot).toMatchObject({ mixing_method: "robot", batch_size_l: 200 });
    expect(body.sprayer_snapshot).toMatchObject({ robot_ids: ["robot-a"] });
    expect(body.calculation_snapshot).toMatchObject({ tank_volume_l: 200, tank_count: 3, is_last_full: false });
    expect(body.calculation_snapshot.chem_per_full_tank_ml).toBeCloseTo(200000 / 99, 6);
  });

  it("reopens a saved job to edit with its unit, and saves it back with PUT", async () => {
    jobs = [{
      id: "job-pct", type: "spray", status: "pending", application_date: "2026-11-26", created_at: "2026-11-20T15:00:00Z",
      chemical_id: "chem-liquid",
      chemical_snapshot: { id: "chem-liquid", name: "Kontos", rate_value: "0.75", rate_unit: "percent_v_v" },
      target_snapshot: { target_mode: "phase", group_ids: ["group-1"], group_names: ["Phase 1"], total_m2: 400, total_row_length_meters: 200 },
      sprayer_snapshot: { method: "bogaerts", active_nozzles: 12, pressure_psi: 110, target_volume_value: 5000, target_volume_unit: "L_per_acre", robot_ids: [], robot_names: [] },
      tank_snapshot: { mixing_method: "tote", batch_size_l: 200 },
      calculation_snapshot: { total_chemical_ml: 3734.4, rate_unit: "percent_v_v", rate_value: 0.75, rate_basis: "final_mix", total_volume_l: 494.2, total_water_l: 494.2, total_final_mix_l: 497.9, tank_count: 3, chem_per_full_tank_ml: 1511.3, is_last_full: false, final_tank_volume_l: 94.2, chem_for_final_tank_ml: 711.8 },
      progress_snapshot: { phases: [] },
      instructions: null
    }];
    const user = renderPage();
    await user.click(within(await screen.findByRole("list", { name: "Planned Jobs" })).getByRole("button", { name: /^Kontos/ }));
    expect(facts("Job")).toMatchObject({ Rate: "0.75 % v/v (of final spray volume)", "Total water": "494.2 L", "Final spray volume": "497.9 L (water + product)" });
    await user.click(screen.getByRole("button", { name: "Edit plan" }));
    const form = await screen.findByRole("form", { name: "Edit plan" });
    expect((within(form).getByLabelText("Rate unit") as HTMLSelectElement).value).toBe("percent_v_v");
    expect((within(form).getByLabelText("Rate") as HTMLInputElement).value).toBe("0.75");
    await user.click(within(form).getByRole("button", { name: "Review plan" }));
    expect(facts("Plan details")).toMatchObject({ Rate: "0.75 % v/v (of final spray volume)", "Total water": "494.2 L" });
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/api/pest/todos/job-pct", expect.objectContaining({ method: "PUT" })));
    const body = JSON.parse(apiFetch.mock.calls.find(([, init]) => init?.method === "PUT")![1].body);
    expect(body.chemical_snapshot).toMatchObject({ rate_value: "0.75", rate_unit: "percent_v_v" });
    expect(body.calculation_snapshot.rate_unit).toBe("percent_v_v");
  });
});
