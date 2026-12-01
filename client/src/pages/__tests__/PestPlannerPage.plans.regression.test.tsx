import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLANNER_SETUP_ROUTES } from "../../lib/pestPlanner/__tests__/plannerFixtures";

// Regression pin for the desktop Pest Planner: the exact job each kind of
// plan saves (POST /api/pest/todos body) — drench by phase and by valve,
// Wanjet spray with an interpolated calibration and with a built-in tank,
// and Bogaerts with a robot mix, a custom batch and a dry product. Captured
// from the page BEFORE its calculations moved to lib/pestPlanner/plan.ts;
// the move must not change a single value. In-memory fixtures only.

const apiFetch = vi.fn();
vi.mock("../../lib/api", () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));

import { PestPlannerPage } from "../PestPlannerPage";

const jsonOk = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

beforeEach(() => {
  apiFetch.mockImplementation((path: string, init?: { method?: string }) => {
    if (path === "/api/pest/todos" && init?.method === "POST") return Promise.resolve({ ok: true, status: 201, json: async () => ({ id: "todo-new" }) });
    const key = Object.keys(PLANNER_SETUP_ROUTES).find((k) => path === k);
    if (!key) throw new Error(`Unexpected request: ${path}`);
    return Promise.resolve(jsonOk(PLANNER_SETUP_ROUTES[key]));
  });
});
afterEach(() => vi.clearAllMocks());

type User = ReturnType<typeof userEvent.setup>;

function labelGroup(text: string): HTMLElement {
  const label = screen.getByText(text).closest("label");
  if (!label) throw new Error(`No <label> wrapping "${text}"`);
  return label;
}

async function start(user: User, type: "spray" | "drench", chemical: string) {
  render(<PestPlannerPage />);
  await user.selectOptions(await screen.findByLabelText(/Application type/i), type);
  fireEvent.change(screen.getByLabelText(/Application Date/i), { target: { value: "2026-11-26" } });
  await user.selectOptions(screen.getByLabelText(/^Chemical/i), chemical);
}

async function rate(user: User, value: string, unit: string) {
  const group = labelGroup("Application rate");
  await user.type(within(group).getByRole("spinbutton"), value);
  await user.selectOptions(within(group).getByRole("combobox"), unit);
}

async function save(user: User, name: string) {
  const button = await screen.findByRole("button", { name });
  await waitFor(() => expect(button).toBeEnabled());
  await user.type(screen.getByLabelText(/Instructions for operator/i), "Close vents first.");
  await user.click(button);
  await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/api/pest/todos", expect.objectContaining({ method: "POST" })));
  const call = apiFetch.mock.calls.find(([path, init]) => path === "/api/pest/todos" && init?.method === "POST");
  return JSON.parse((call![1] as { body: string }).body);
}

describe("desktop Pest Planner: saved job payloads (regression pin)", () => {
  it("drench by phase, liquid product, including a group without row sizes", async () => {
    const user = userEvent.setup();
    await start(user, "drench", "chem-liquid");
    await rate(user, "250", "ml_per_hectare");
    await user.click(screen.getByRole("checkbox", { name: /Phase 1/ }));
    await user.click(screen.getByRole("checkbox", { name: /Phase 2/ }));
    await user.click(screen.getByRole("checkbox", { name: /Propagation/ }));
    expect(await save(user, "Create Drench Job")).toMatchInlineSnapshot(`
      {
        "application_date": "2026-11-26",
        "calculation_snapshot": {
          "area_label": "0.052 ha",
          "rate_unit": "ml_per_hectare",
          "rate_value": 250,
          "total_chemical_l": 0.013000000000000001,
          "total_chemical_ml": 13.000000000000002,
          "type": "drench",
        },
        "chemical_id": "chem-liquid",
        "chemical_snapshot": {
          "chemical_group": "7",
          "chemical_type": "fungicide",
          "id": "chem-liquid",
          "name": "Kontos",
          "phi": "3",
          "rate_unit": "ml_per_hectare",
          "rate_value": "250",
        },
        "instructions": "Close vents first.",
        "progress_snapshot": null,
        "sprayer_snapshot": {},
        "tank_snapshot": {},
        "target_snapshot": {
          "group_ids": [
            "group-1",
            "group-2",
            "group-3",
          ],
          "group_names": [
            "Phase 1",
            "Phase 2",
            "Propagation",
          ],
          "target_mode": "phase",
          "total_m2": 520,
          "total_row_length_meters": 280,
        },
        "type": "drench",
      }
    `);
  });

  it("drench by valve: per-valve amounts pre-built for Pest Log, a valve with no rows included", async () => {
    const user = userEvent.setup();
    await start(user, "drench", "chem-liquid");
    await rate(user, "1.5", "L_per_acre");
    await user.click(screen.getByRole("button", { name: "By Valve" }));
    await user.click(await screen.findByRole("checkbox", { name: /Valve A/ }));
    await user.click(screen.getByRole("checkbox", { name: /Valve B/ }));
    await user.click(screen.getByRole("checkbox", { name: /Valve C/ }));
    expect(await save(user, "Create Drench Job")).toMatchInlineSnapshot(`
      {
        "application_date": "2026-11-26",
        "calculation_snapshot": {
          "area_label": "0.128 acres",
          "rate_unit": "L_per_acre",
          "rate_value": 1.5,
          "total_chemical_l": 0.19274219754438893,
          "total_chemical_ml": 192.74219754438892,
          "type": "drench",
        },
        "chemical_id": "chem-liquid",
        "chemical_snapshot": {
          "chemical_group": "7",
          "chemical_type": "fungicide",
          "id": "chem-liquid",
          "name": "Kontos",
          "phi": "3",
          "rate_unit": "L_per_acre",
          "rate_value": "1.5",
        },
        "instructions": "Close vents first.",
        "progress_snapshot": {
          "type": "valve_drench",
          "valves": [
            {
              "areaM2": 400,
              "completed": false,
              "completedAt": null,
              "productAmount": 148.26322888029918,
              "productUnit": "ml",
              "valveId": "valve-a",
              "valveName": "Valve A",
            },
            {
              "areaM2": 120,
              "completed": false,
              "completedAt": null,
              "productAmount": 44.47896866408976,
              "productUnit": "ml",
              "valveId": "valve-b",
              "valveName": "Valve B",
            },
          ],
        },
        "sprayer_snapshot": {},
        "tank_snapshot": {},
        "target_snapshot": {
          "target_mode": "valve",
          "total_m2": 520,
          "total_row_length_meters": 280,
          "valve_ids": [
            "valve-a",
            "valve-b",
          ],
          "valve_names": [
            "Valve A",
            "Valve B",
          ],
        },
        "type": "drench",
      }
    `);
  });

  it("Wanjet spray with a linked tank and a PSI between two calibration points", async () => {
    const user = userEvent.setup();
    await start(user, "spray", "chem-liquid");
    await rate(user, "800", "ml_per_acre");
    await user.click(screen.getByRole("checkbox", { name: /Phase 1/ }));
    await user.click(screen.getByRole("checkbox", { name: /Phase 2/ }));
    await user.selectOptions(screen.getByLabelText(/^Sprayer$/), "sprayer-linked");
    await user.selectOptions(screen.getByLabelText(/Sprayer speed/i), "25");
    const nozzles = screen.getByLabelText(/Nozzles open/i);
    await user.clear(nozzles);
    await user.type(nozzles, "6");
    await user.selectOptions(screen.getByLabelText(/^PSI/), "125");
    expect(await save(user, "Create Spray Job")).toMatchInlineSnapshot(`
      {
        "application_date": "2026-11-26",
        "calculation_snapshot": {
          "area_label": "0.128 acres",
          "chem_for_final_tank_ml": 102.79583869034077,
          "chem_per_full_tank_ml": 1176.6922927007872,
          "chem_per_liter_ml": 1.1766922927007872,
          "final_tank_volume_l": 87.36,
          "is_last_full": false,
          "method": "wanjet",
          "rate_unit": "ml_per_acre",
          "rate_value": 800,
          "spray_time_hours": 0.18666666666666665,
          "spray_time_minutes": 11.2,
          "tank_count": 1,
          "tank_volume_l": 1000,
          "total_chemical_l": 0.10279583869034077,
          "total_chemical_ml": 102.79583869034077,
          "total_flow_l_per_min": 7.800000000000001,
          "total_volume_l": 87.36,
          "type": "spray",
        },
        "chemical_id": "chem-liquid",
        "chemical_snapshot": {
          "chemical_group": "7",
          "chemical_type": "fungicide",
          "id": "chem-liquid",
          "name": "Kontos",
          "phi": "3",
          "rate_unit": "ml_per_acre",
          "rate_value": "800",
        },
        "instructions": "Close vents first.",
        "progress_snapshot": null,
        "sprayer_snapshot": {
          "flow_per_nozzle_l_per_min": 1.3,
          "id": "sprayer-linked",
          "method": "wanjet",
          "name": "Wanjet North",
          "nozzle_count": 8,
          "nozzle_psi": 100,
          "nozzle_volume_l_per_min": 1.2,
          "nozzles_open": 6,
          "selected_psi": 125,
          "speed_m_per_min": 25,
        },
        "tank_snapshot": {
          "is_builtin": false,
          "name": "Tote 1000",
          "volume_liters": 1000,
        },
        "target_snapshot": {
          "group_ids": [
            "group-1",
            "group-2",
          ],
          "group_names": [
            "Phase 1",
            "Phase 2",
          ],
          "target_mode": "phase",
          "total_m2": 520,
          "total_row_length_meters": 280,
        },
        "type": "spray",
      }
    `);
  });

  it("Wanjet spray by valve with a sprayer's built-in tank and its single legacy speed", async () => {
    const user = userEvent.setup();
    await start(user, "spray", "chem-liquid");
    await rate(user, "2", "L_per_hectare");
    await user.click(screen.getByRole("button", { name: "By Valve" }));
    await user.click(await screen.findByRole("checkbox", { name: /Valve B/ }));
    await user.selectOptions(screen.getByLabelText(/^Sprayer$/), "sprayer-builtin");
    await user.selectOptions(screen.getByLabelText(/Sprayer speed/i), "20");
    expect(await save(user, "Create Spray Job")).toMatchInlineSnapshot(`
      {
        "application_date": "2026-11-26",
        "calculation_snapshot": {
          "area_label": "0.012 ha",
          "chem_for_final_tank_ml": 24,
          "chem_per_full_tank_ml": 666.6666666666666,
          "chem_per_liter_ml": 1.6666666666666665,
          "final_tank_volume_l": 14.4,
          "is_last_full": false,
          "method": "wanjet",
          "rate_unit": "L_per_hectare",
          "rate_value": 2,
          "spray_time_hours": 0.06666666666666667,
          "spray_time_minutes": 4,
          "tank_count": 1,
          "tank_volume_l": 400,
          "total_chemical_l": 0.024,
          "total_chemical_ml": 24,
          "total_flow_l_per_min": 3.6,
          "total_volume_l": 14.4,
          "type": "spray",
        },
        "chemical_id": "chem-liquid",
        "chemical_snapshot": {
          "chemical_group": "7",
          "chemical_type": "fungicide",
          "id": "chem-liquid",
          "name": "Kontos",
          "phi": "3",
          "rate_unit": "L_per_hectare",
          "rate_value": "2",
        },
        "instructions": "Close vents first.",
        "progress_snapshot": null,
        "sprayer_snapshot": {
          "flow_per_nozzle_l_per_min": 0.9,
          "id": "sprayer-builtin",
          "method": "wanjet",
          "name": "Wanjet South",
          "nozzle_count": 4,
          "nozzle_psi": 80,
          "nozzle_volume_l_per_min": 0.9,
          "nozzles_open": 4,
          "selected_psi": null,
          "speed_m_per_min": 20,
        },
        "tank_snapshot": {
          "is_builtin": true,
          "name": "Built-in tank",
          "volume_liters": 400,
        },
        "target_snapshot": {
          "target_mode": "valve",
          "total_m2": 120,
          "total_row_length_meters": 80,
          "valve_ids": [
            "valve-b",
          ],
          "valve_names": [
            "Valve B",
          ],
        },
        "type": "spray",
      }
    `);
  });

  it("Bogaerts robot mix, custom batch, two robots, a nozzle type and a dry product", async () => {
    const user = userEvent.setup();
    await start(user, "spray", "chem-dry");
    await rate(user, "300", "g_per_hectare");
    await user.click(screen.getByRole("checkbox", { name: /Phase 1/ }));
    await user.click(screen.getByRole("button", { name: /Bogaerts Qii-Jet/i }));
    const volume = labelGroup("Target Spray Volume");
    await user.type(within(volume).getByRole("spinbutton"), "90");
    await user.type(screen.getByLabelText(/Active Nozzles/i), "12");
    await user.selectOptions(screen.getByLabelText(/Nozzle Type/i), "nozzle-1");
    await user.type(screen.getByLabelText(/Pressure \(PSI\)/i), "110");
    await user.click(screen.getByRole("button", { name: "Robot Mix" }));
    await user.click(screen.getByRole("button", { name: "Custom" }));
    await user.type(screen.getByLabelText(/Custom batch size/i), "250");
    await user.click(screen.getByRole("checkbox", { name: /Robot A/ }));
    await user.click(screen.getByRole("checkbox", { name: /Robot B/ }));
    expect(await save(user, "Create Spray Job")).toMatchInlineSnapshot(`
      {
        "application_date": "2026-11-26",
        "calculation_snapshot": {
          "area_label": "0.04 ha",
          "chem_for_final_tank_ml": 12,
          "chem_per_full_tank_ml": 337.2380352,
          "chem_per_liter_ml": 1.3489521408,
          "final_tank_volume_l": 8.895793732817951,
          "is_last_full": false,
          "method": "bogaerts",
          "rate_unit": "g_per_hectare",
          "rate_value": 300,
          "tank_count": 1,
          "tank_volume_l": 250,
          "target_volume_l_per_acre": 90,
          "target_volume_unit": "L_per_acre",
          "target_volume_value": 90,
          "total_chemical_l": 0.012,
          "total_chemical_ml": 12,
          "total_volume_l": 8.895793732817951,
          "type": "spray",
        },
        "chemical_id": "chem-dry",
        "chemical_snapshot": {
          "chemical_group": "7",
          "chemical_type": "insecticide",
          "id": "chem-dry",
          "name": "Dry Granule",
          "phi": "1",
          "rate_unit": "g_per_hectare",
          "rate_value": "300",
        },
        "instructions": "Close vents first.",
        "progress_snapshot": null,
        "sprayer_snapshot": {
          "active_nozzles": 12,
          "method": "bogaerts",
          "nozzle_type_id": "nozzle-1",
          "nozzle_type_name": "Orange TP",
          "pressure_psi": 110,
          "robot_ids": [
            "robot-a",
            "robot-b",
          ],
          "robot_names": [
            "Robot A",
            "Robot B",
          ],
          "target_volume_l_per_acre": 90,
          "target_volume_unit": "L_per_acre",
          "target_volume_value": 90,
        },
        "tank_snapshot": {
          "batch_size_l": 250,
          "mixing_method": "robot",
          "robots_in_use": 2,
          "total_onboard_capacity_l": 500,
        },
        "target_snapshot": {
          "group_ids": [
            "group-1",
          ],
          "group_names": [
            "Phase 1",
          ],
          "target_mode": "phase",
          "total_m2": 400,
          "total_row_length_meters": 200,
        },
        "type": "spray",
      }
    `);
  });
});
