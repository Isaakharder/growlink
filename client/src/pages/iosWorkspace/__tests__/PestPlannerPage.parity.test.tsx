import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLANNER_SETUP_ROUTES } from "../../../lib/pestPlanner/__tests__/plannerFixtures";

// The iOS Pest Planner against the desktop Pest Planner: entering the same
// plan in each must save the identical job (POST /api/pest/todos body).
// Both pages render here from the same in-memory fixtures.

const apiFetch = vi.fn();
vi.mock("../../../lib/api", () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));
vi.mock("../../../hooks/usePermissions", () => ({
  usePermissions: () => ({ loading: false, isOwnerOrAdmin: false, can: () => true, canAny: () => true })
}));

import { PestPlannerPage as DesktopPlanner } from "../../PestPlannerPage";
import IosPlanner from "../PestPlannerPage";

const jsonOk = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

beforeEach(() => {
  apiFetch.mockImplementation((path: string, init?: { method?: string }) => {
    if (path === "/api/pest/todos" && init?.method === "POST") return Promise.resolve({ ok: true, status: 201, json: async () => ({ id: "new" }) });
    if (!(path in PLANNER_SETUP_ROUTES)) throw new Error(`Unexpected request: ${path}`);
    return Promise.resolve(jsonOk(PLANNER_SETUP_ROUTES[path]));
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

type User = ReturnType<typeof userEvent.setup>;
const postedBody = async () => {
  await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/api/pest/todos", expect.objectContaining({ method: "POST" })));
  const call = apiFetch.mock.calls.find(([path, init]) => path === "/api/pest/todos" && init?.method === "POST");
  return JSON.parse((call![1] as { body: string }).body);
};

// ── Desktop, driven as its own regression pin drives it ─────────────────────

function labelGroup(text: string) {
  return screen.getByText(text).closest("label") as HTMLElement;
}

async function desktop(user: User, fill: (user: User) => Promise<void>, type: "spray" | "drench", chemical: string, rate: [string, string], button: string) {
  render(<DesktopPlanner />);
  await user.selectOptions(await screen.findByLabelText(/Application type/i), type);
  fireEvent.change(screen.getByLabelText(/Application Date/i), { target: { value: "2026-11-26" } });
  await user.selectOptions(screen.getByLabelText(/^Chemical/i), chemical);
  await user.type(within(labelGroup("Application rate")).getByRole("spinbutton"), rate[0]);
  await user.selectOptions(within(labelGroup("Application rate")).getByRole("combobox"), rate[1]);
  await fill(user);
  await user.type(screen.getByLabelText(/Instructions for operator/i), "Close vents first.");
  const create = await screen.findByRole("button", { name: button });
  await waitFor(() => expect(create).toBeEnabled());
  await user.click(create);
  const body = await postedBody();
  cleanup();
  apiFetch.mockClear();
  return body;
}

// ── iOS ─────────────────────────────────────────────────────────────────────

async function ios(user: User, fill: (user: User) => Promise<void>, type: "Spray" | "Drench", chemical: string, rate: [string, string]) {
  render(
    <MemoryRouter>
      <IosPlanner />
    </MemoryRouter>
  );
  await user.click(await screen.findByRole("button", { name: "New plan" }));
  const form = await screen.findByRole("form", { name: "New plan" });
  await user.click(within(form).getByRole("radio", { name: type }));
  fireEvent.change(within(form).getByLabelText("Date"), { target: { value: "2026-11-26" } });
  await user.selectOptions(within(form).getByLabelText("Product"), chemical);
  await user.type(within(form).getByLabelText("Rate"), rate[0]);
  await user.selectOptions(within(form).getByLabelText("Rate unit"), rate[1]);
  await fill(user);
  await user.type(within(form).getByLabelText(/Instructions for the operator/), "Close vents first.");
  await user.click(within(form).getByRole("button", { name: "Review plan" }));
  await screen.findByRole("heading", { name: "Plan summary" });
  await user.click(screen.getByRole("button", { name: /^Create (spray|drench) job$/ }));
  return postedBody();
}

const q = (name: string | RegExp) => () => screen.getByRole("checkbox", { name });

describe("iOS Pest Planner saves the same job as desktop", () => {
  it("drench by valve", async () => {
    const user = userEvent.setup();
    const expected = await desktop(user, async (u) => {
      await u.click(screen.getByRole("button", { name: "By Valve" }));
      await u.click(await screen.findByRole("checkbox", { name: /Valve A/ }));
      await u.click(q(/Valve B/)());
    }, "drench", "chem-liquid", ["1.5", "L_per_acre"], "Create Drench Job");
    const actual = await ios(user, async (u) => {
      await u.click(screen.getByRole("radio", { name: "By valve" }));
      await u.click(q(/Valve A/)());
      await u.click(q(/Valve B/)());
    }, "Drench", "chem-liquid", ["1.5", "L_per_acre"]);
    expect(actual).toEqual(expected);
  });

  it("drench by phase, including a group without row sizes", async () => {
    const user = userEvent.setup();
    const expected = await desktop(user, async (u) => {
      for (const g of [/Phase 1/, /Phase 2/, /Propagation/]) await u.click(screen.getByRole("checkbox", { name: g }));
    }, "drench", "chem-liquid", ["250", "ml_per_hectare"], "Create Drench Job");
    const actual = await ios(user, async (u) => {
      for (const g of [/Phase 1/, /Phase 2/, /Propagation/]) await u.click(q(g)());
    }, "Drench", "chem-liquid", ["250", "ml_per_hectare"]);
    expect(actual).toEqual(expected);
  });

  it("Wanjet spray with a linked tank and a calibrated PSI", async () => {
    const user = userEvent.setup();
    const expected = await desktop(user, async (u) => {
      await u.click(screen.getByRole("checkbox", { name: /Phase 1/ }));
      await u.click(screen.getByRole("checkbox", { name: /Phase 2/ }));
      await u.selectOptions(screen.getByLabelText(/^Sprayer$/), "sprayer-linked");
      await u.selectOptions(screen.getByLabelText(/Sprayer speed/i), "25");
      await u.clear(screen.getByLabelText(/Nozzles open/i));
      await u.type(screen.getByLabelText(/Nozzles open/i), "6");
      await u.selectOptions(screen.getByLabelText(/^PSI/), "125");
    }, "spray", "chem-liquid", ["800", "ml_per_acre"], "Create Spray Job");
    const actual = await ios(user, async (u) => {
      await u.click(q(/Phase 1/)());
      await u.click(q(/Phase 2/)());
      await u.selectOptions(screen.getByLabelText("Sprayer"), "sprayer-linked");
      await u.selectOptions(screen.getByLabelText("Speed (m/min)"), "25");
      await u.clear(screen.getByLabelText("Nozzles open"));
      await u.type(screen.getByLabelText("Nozzles open"), "6");
      await u.selectOptions(screen.getByLabelText("PSI"), "125");
    }, "Spray", "chem-liquid", ["800", "ml_per_acre"]);
    expect(actual).toEqual(expected);
  });

  it("Bogaerts robot mix, custom batch, two robots, a nozzle type and a dry product", async () => {
    const user = userEvent.setup();
    const expected = await desktop(user, async (u) => {
      await u.click(screen.getByRole("checkbox", { name: /Phase 1/ }));
      await u.click(screen.getByRole("button", { name: /Bogaerts Qii-Jet/i }));
      await u.type(within(labelGroup("Target Spray Volume")).getByRole("spinbutton"), "90");
      await u.type(screen.getByLabelText(/Active Nozzles/i), "12");
      await u.selectOptions(screen.getByLabelText(/Nozzle Type/i), "nozzle-1");
      await u.type(screen.getByLabelText(/Pressure \(PSI\)/i), "110");
      await u.click(screen.getByRole("button", { name: "Robot Mix" }));
      await u.click(screen.getByRole("button", { name: "Custom" }));
      await u.type(screen.getByLabelText(/Custom batch size/i), "250");
      await u.click(screen.getByRole("checkbox", { name: /Robot A/ }));
      await u.click(screen.getByRole("checkbox", { name: /Robot B/ }));
    }, "spray", "chem-dry", ["300", "g_per_hectare"], "Create Spray Job");
    const actual = await ios(user, async (u) => {
      await u.click(q(/Phase 1/)());
      await u.click(screen.getByRole("radio", { name: "Bogaerts Qii-Jet" }));
      await u.type(screen.getByLabelText("Target spray volume"), "90");
      await u.type(screen.getByLabelText("Active nozzles"), "12");
      await u.selectOptions(screen.getByLabelText(/Nozzle type/), "nozzle-1");
      await u.type(screen.getByLabelText("Pressure (PSI)"), "110");
      await u.click(screen.getByRole("radio", { name: "Robot mix" }));
      await u.click(screen.getByRole("radio", { name: "Custom" }));
      await u.type(screen.getByLabelText("Custom batch size (L)"), "250");
      await u.click(q(/Robot A/)());
      await u.click(q(/Robot B/)());
    }, "Spray", "chem-dry", ["300", "g_per_hectare"]);
    expect(actual).toEqual(expected);
  });

  it("Wanjet spray at mL / 1,000 L water (a partial tank)", async () => {
    const user = userEvent.setup();
    const expected = await desktop(user, async (u) => {
      await u.click(screen.getByRole("checkbox", { name: /Phase 1/ }));
      await u.click(screen.getByRole("checkbox", { name: /Phase 2/ }));
      await u.selectOptions(screen.getByLabelText(/^Sprayer$/), "sprayer-linked");
      await u.selectOptions(screen.getByLabelText(/Sprayer speed/i), "25");
      await u.clear(screen.getByLabelText(/Nozzles open/i));
      await u.type(screen.getByLabelText(/Nozzles open/i), "6");
      await u.selectOptions(screen.getByLabelText(/^PSI/), "125");
    }, "spray", "chem-liquid", ["500", "ml_per_1000_L_water"], "Create Spray Job");
    const actual = await ios(user, async (u) => {
      await u.click(q(/Phase 1/)());
      await u.click(q(/Phase 2/)());
      await u.selectOptions(screen.getByLabelText("Sprayer"), "sprayer-linked");
      await u.selectOptions(screen.getByLabelText("Speed (m/min)"), "25");
      await u.clear(screen.getByLabelText("Nozzles open"));
      await u.type(screen.getByLabelText("Nozzles open"), "6");
      await u.selectOptions(screen.getByLabelText("PSI"), "125");
    }, "Spray", "chem-liquid", ["500", "ml_per_1000_L_water"]);
    expect(actual).toEqual(expected);
    expect(actual.calculation_snapshot).toMatchObject({ rate_unit: "ml_per_1000_L_water", rate_basis: "water", tank_count: 1, is_last_full: false });
    expect(actual.calculation_snapshot.total_chemical_ml).toBeCloseTo(43.68, 9); // 87.36 L water × 0.5 ml/L
  });

  it("Bogaerts tote mix at % v/v, full batches and a partial last one", async () => {
    const user = userEvent.setup();
    const expected = await desktop(user, async (u) => {
      await u.click(screen.getByRole("checkbox", { name: /Phase 1/ }));
      await u.click(screen.getByRole("button", { name: /Bogaerts Qii-Jet/i }));
      await u.type(within(labelGroup("Target Spray Volume")).getByRole("spinbutton"), "5000");
      await u.type(screen.getByLabelText(/Active Nozzles/i), "12");
      await u.type(screen.getByLabelText(/Pressure \(PSI\)/i), "110");
      await u.click(screen.getByRole("button", { name: "Custom" }));
      await u.type(screen.getByLabelText(/Custom batch size/i), "200");
    }, "spray", "chem-liquid", ["1.5", "percent_v_v"], "Create Spray Job");
    const actual = await ios(user, async (u) => {
      await u.click(q(/Phase 1/)());
      await u.click(screen.getByRole("radio", { name: "Bogaerts Qii-Jet" }));
      await u.type(screen.getByLabelText("Target spray volume"), "5000");
      await u.type(screen.getByLabelText("Active nozzles"), "12");
      await u.type(screen.getByLabelText("Pressure (PSI)"), "110");
      await u.click(screen.getByRole("radio", { name: "Custom" }));
      await u.type(screen.getByLabelText("Custom batch size (L)"), "200");
    }, "Spray", "chem-liquid", ["1.5", "percent_v_v"]);
    expect(actual).toEqual(expected);
    expect(actual.calculation_snapshot).toMatchObject({ rate_unit: "percent_v_v", rate_basis: "final_mix", tank_count: 3, is_last_full: false });
  });

  it("Bogaerts robot mix at % v/v over the robot's capacity: warned, not blocked, and saved as planned", async () => {
    const user = userEvent.setup();
    const expected = await desktop(user, async (u) => {
      await u.click(screen.getByRole("checkbox", { name: /Phase 1/ }));
      await u.click(screen.getByRole("button", { name: /Bogaerts Qii-Jet/i }));
      await u.type(within(labelGroup("Target Spray Volume")).getByRole("spinbutton"), "5000");
      await u.type(screen.getByLabelText(/Active Nozzles/i), "12");
      await u.type(screen.getByLabelText(/Pressure \(PSI\)/i), "110");
      await u.click(screen.getByRole("button", { name: "Robot Mix" }));
      await u.click(screen.getByRole("button", { name: "Custom" }));
      await u.type(screen.getByLabelText(/Custom batch size/i), "200");
      await u.click(screen.getByRole("checkbox", { name: /Robot A/ }));
      expect(screen.getByText(/^Over tank capacity\. Each full batch: about 202\.02 L of final mix/)).toBeInTheDocument();
    }, "spray", "chem-liquid", ["1", "percent_v_v"], "Create Spray Job");
    const actual = await ios(user, async (u) => {
      await u.click(q(/Phase 1/)());
      await u.click(screen.getByRole("radio", { name: "Bogaerts Qii-Jet" }));
      await u.type(screen.getByLabelText("Target spray volume"), "5000");
      await u.type(screen.getByLabelText("Active nozzles"), "12");
      await u.type(screen.getByLabelText("Pressure (PSI)"), "110");
      await u.click(screen.getByRole("radio", { name: "Robot mix" }));
      await u.click(screen.getByRole("radio", { name: "Custom" }));
      await u.type(screen.getByLabelText("Custom batch size (L)"), "200");
      await u.click(q(/Robot A/)());
    }, "Spray", "chem-liquid", ["1", "percent_v_v"]);
    expect(actual).toEqual(expected);
    expect(actual.calculation_snapshot).toMatchObject({ rate_basis: "final_mix", tank_volume_l: 200, tank_count: 3 });
  });
});
