// In-memory Pest Planner setup shared by the desktop regression pin, the
// shared calculation's tests and the iOS planner's tests: three greenhouse
// groups (one without row sizes), three valves (one with no rows), two
// sprayers (linked tank with calibration points; built-in tank with one
// legacy speed), two robots, a nozzle type, and liquid / dry / inactive /
// out-of-stock products. Nothing here reaches a server.

export const GROUPS = [
  { id: "group-1", type: "phase", name: "Phase 1", status: "active" },
  { id: "group-2", type: "phase", name: "Phase 2", status: "active" },
  { id: "group-3", type: "zone", name: "Propagation", status: "active" }
];

export const ROWS = [
  { id: "row-1", group_id: "group-1", row_number: 1, width_meters: 2, length_meters: 100 },
  { id: "row-2", group_id: "group-1", row_number: 2, width_meters: 2, length_meters: 100 },
  { id: "row-3", group_id: "group-2", row_number: 1, width_meters: 1.5, length_meters: 80 },
  { id: "row-4", group_id: "group-3", row_number: 1, width_meters: null, length_meters: null }
];

export const ROW_VALVES = [
  { id: "rv-1", valve_id: "valve-a", row_id: "row-1" },
  { id: "rv-2", valve_id: "valve-a", row_id: "row-2" },
  { id: "rv-3", valve_id: "valve-b", row_id: "row-3" }
];

export const FEED_VALVES = [
  { id: "valve-a", name: "Valve A" },
  { id: "valve-b", name: "Valve B" },
  { id: "valve-c", name: "Valve C" }
];

export const TANKS = [{ id: "tank-1", name: "Tote 1000", volume_liters: 1000, active: true }];

export const SPRAYERS = [
  {
    id: "sprayer-linked", name: "Wanjet North", nozzle_count: 8, nozzle_volume_l_per_min: 1.2, nozzle_psi: 100,
    speed_m_per_min: null, min_speed_m_per_min: 15, max_speed_m_per_min: 30, speed_step_m_per_min: 5,
    has_tank: false, tank_volume_liters: null, tank_id: "tank-1", tank: null
  },
  {
    id: "sprayer-builtin", name: "Wanjet South", nozzle_count: 4, nozzle_volume_l_per_min: 0.9, nozzle_psi: 80,
    speed_m_per_min: 20, min_speed_m_per_min: null, max_speed_m_per_min: null, speed_step_m_per_min: null,
    has_tank: true, tank_volume_liters: 400, tank_id: null, tank: null
  }
];

export const CALIBRATIONS = [
  { sprayer_id: "sprayer-linked", psi: 100, avg_ml_per_min: 1100 },
  { sprayer_id: "sprayer-linked", psi: 150, avg_ml_per_min: 1500 }
];

const chemical = (id: string, name: string, extra: Record<string, unknown>) => ({
  id, name, active: true, inventory_qty: 20, inventory_unit: "L", pest_target: "Botrytis", notes: null, rei: "12 h",
  phi: "3", chemical_group: "7", chemical_type: "fungicide", active_ingredients: null, registration_number: "30000",
  label_pdf_path: null, ...extra
});

export const CHEMICALS = [
  chemical("chem-liquid", "Kontos", {}),
  chemical("chem-dry", "Dry Granule", { inventory_unit: "kg", inventory_qty: 5, chemical_type: "insecticide", phi: "1" }),
  chemical("chem-inactive", "Retired", { active: false }),
  chemical("chem-empty", "Out Of Stock", { inventory_qty: 0 })
];

export const ROBOTS = [
  { id: "robot-a", name: "Robot A", tank_volume_liters: 200, active: true },
  { id: "robot-b", name: "Robot B", tank_volume_liters: 300, active: true }
];

export const NOZZLE_TYPES = [{ id: "nozzle-1", name: "Orange TP", color: "orange", spray_tip_code: "TP8002", active: true }];

/** The planner's setup endpoints, as desktop and the iOS planner request them. */
export const PLANNER_SETUP_ROUTES: Record<string, unknown> = {
  "/api/greenhouse-setup": { groups: GROUPS, rows: ROWS, rowValves: ROW_VALVES },
  "/api/pest/sprayers": SPRAYERS,
  "/api/pest/tanks": TANKS,
  "/api/pest/chemicals": CHEMICALS,
  "/api/pest/calibrations": CALIBRATIONS,
  "/api/pest/bogaerts/robots": ROBOTS,
  "/api/pest/bogaerts/nozzle-types": NOZZLE_TYPES,
  "/api/irrigation-setup": { feedValves: FEED_VALVES },
  "/api/pest/todos?status=active": []
};
