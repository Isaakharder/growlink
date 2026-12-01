import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PLANNER_SETUP_ROUTES } from "../../../lib/pestPlanner/__tests__/plannerFixtures";

// The compact iOS Pest Planner: Planned Jobs first, a job's review, and —
// for pest:edit — creating and editing plans with a summary before saving.
// Saved bodies are compared with desktop's in PestPlannerPage.parity.test.tsx.
// In-memory fixtures only; the server's own rules are tested over HTTP in
// server/src/routes/__tests__/pestPlans.http.test.ts.

const apiFetch = vi.fn();
vi.mock("../../../lib/api", () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));
const perms = vi.hoisted(() => ({ granted: new Set<string>(["pest:view", "pest:edit"]) }));
vi.mock("../../../hooks/usePermissions", () => ({
  usePermissions: () => ({ loading: false, isOwnerOrAdmin: false, can: (p: string) => perms.granted.has(p), canAny: () => true })
}));

import PestPlannerPage from "../PestPlannerPage";

// Planned dates are calendar days; the farm is west of UTC.
const originalTz = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "America/Toronto";
});
afterAll(() => {
  process.env.TZ = originalTz;
});

const PLANNED = {
  id: "job-planned", type: "drench", status: "pending", application_date: "2026-11-26", created_at: "2026-11-20T15:00:00Z",
  chemical_id: "chem-liquid",
  chemical_snapshot: { id: "chem-liquid", name: "Kontos", rate_value: "1.5", rate_unit: "L_per_acre" },
  target_snapshot: { target_mode: "valve", valve_ids: ["valve-a", "valve-b"], valve_names: ["Valve A", "Valve B"], total_m2: 520, total_row_length_meters: 280 },
  sprayer_snapshot: {}, tank_snapshot: {},
  calculation_snapshot: { total_chemical_ml: 192.74, rate_unit: "L_per_acre", type: "drench" },
  progress_snapshot: { type: "valve_drench", valves: [{ completed: false }, { completed: false }] },
  instructions: "Close vents first."
};
const STARTED = {
  ...PLANNED, id: "job-started", type: "spray", status: "in_progress", application_date: "2026-11-24",
  chemical_snapshot: { name: "Dry Granule", rate_value: "300", rate_unit: "g_per_hectare" },
  target_snapshot: { target_mode: "phase", group_names: ["Phase 1"], total_m2: 400 },
  sprayer_snapshot: { method: "wanjet", name: "Wanjet North", speed_m_per_min: 25, nozzles_open: 6 },
  calculation_snapshot: { total_chemical_ml: 12, rate_unit: "g_per_hectare", total_volume_l: 87.4, tank_count: 1, chem_per_full_tank_ml: 12 },
  progress_snapshot: { phases: [{ completed: false, rows: [{ completed: true }] }, { completed: false, rows: [] }] }
};

let jobs: unknown[];
let saveReply: { status: number; body: unknown };

beforeEach(() => {
  perms.granted = new Set(["pest:view", "pest:edit"]);
  jobs = [STARTED, PLANNED];
  saveReply = { status: 200, body: { id: "saved" } };
  apiFetch.mockImplementation((path: string, init?: { method?: string }) => {
    if (init?.method === "POST" || init?.method === "PUT") {
      return Promise.resolve({ ok: saveReply.status < 300, status: saveReply.status, json: async () => saveReply.body });
    }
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
const jobsList = () => screen.findByRole("list", { name: "Planned Jobs" });
const facts = (label: string) =>
  Object.fromEntries(Array.from(screen.getByLabelText(label).querySelectorAll("div")).map((d) => [d.querySelector("dt")!.textContent, d.querySelector("dd")!.textContent]));

describe("Planned Jobs", () => {
  it("opens on Planned Jobs, showing each job's date, product, target and status", async () => {
    renderPage();
    const cards = within(await jobsList()).getAllByRole("listitem");
    expect(cards.map((c) => c.querySelector(".iosws-pest-job-name")!.textContent)).toEqual(["Dry Granule", "Kontos"]);
    const planned = cards[1];
    expect(within(planned).getByText("Thu, Nov 26, 2026")).toBeInTheDocument();
    expect(within(planned).getByText("Planned")).toBeInTheDocument();
    expect(within(planned).getByText("Drench · Valve A, Valve B")).toBeInTheDocument();
    expect(within(planned).getByText("192.7 ml · 0/2 valves done")).toBeInTheDocument();
    expect(within(cards[0]).getByText("In progress")).toBeInTheDocument();
    expect(within(cards[0]).getByText("Spray · Phase 1")).toBeInTheDocument();
    expect(within(cards[0]).getByText("12 g · 0/2 phases done")).toBeInTheDocument();
    // Only the jobs list was loaded; the planner's setup waits until a plan is opened.
    expect(apiFetch.mock.calls.map((c) => c[0])).toEqual(["/api/pest/todos?status=active"]);
  });

  it("shows November 26 as November 26 in the job's review too", async () => {
    const user = renderPage();
    await user.click(within(await jobsList()).getByRole("button", { name: /^Kontos/ }));
    expect(facts("Job").Date).toBe("Thursday, November 26, 2026");
  });

  it("says so when nothing is planned", async () => {
    jobs = [];
    renderPage();
    expect(await screen.findByText(/No planned jobs\./)).toBeInTheDocument();
  });

  it("lets a pest:view member review jobs but not create or edit", async () => {
    perms.granted = new Set(["pest:view"]);
    const user = renderPage();
    await user.click(within(await jobsList()).getByRole("button", { name: /^Kontos/ }));
    expect(screen.queryByRole("button", { name: "New plan" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit plan" })).toBeNull();
    expect(screen.getByRole("link", { name: "Pest Log" })).toHaveAttribute("href", "/mobile/pest-log");
  });

  it("describes a saved job's full tanks and its partial last one", async () => {
    jobs = [{ ...STARTED, calculation_snapshot: { ...STARTED.calculation_snapshot, tank_count: 3, chem_per_full_tank_ml: 400, is_last_full: false, final_tank_volume_l: 250, chem_for_final_tank_ml: 100 } }];
    const user = renderPage();
    await user.click(within(await jobsList()).getByRole("button", { name: /^Dry Granule/ }));
    expect(facts("Job").Tanks).toBe("3 · 2 full with 400 g each · last 250 L with 100 g");
  });

  it("reviews a started job without offering to edit it, and points to Pest Log", async () => {
    const user = renderPage();
    await user.click(within(await jobsList()).getByRole("button", { name: /^Dry Granule/ }));
    expect(facts("Job")).toMatchObject({ Status: "In progress", Type: "Spray", Rate: "300 g / hectare", "Phases / groups": "Phase 1", Tanks: "1 · 12 g per full one", Progress: "0/2 phases done" });
    expect(screen.queryByRole("button", { name: "Edit plan" })).toBeNull();
    expect(screen.getByText(/Work on this job has started/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "‹ Planned Jobs" }));
    expect(await jobsList()).toBeInTheDocument();
  });
});

describe("creating a plan", () => {
  it("only offers Review once the plan is complete, naming what's missing", async () => {
    const user = renderPage();
    await user.click(await screen.findByRole("button", { name: "New plan" }));
    const form = await screen.findByRole("form", { name: "New plan" });
    const review = within(form).getByRole("button", { name: "Review plan" });
    expect(review).toBeDisabled();
    expect(within(form).getByRole("status")).toHaveTextContent("Choose Spray or Drench.");
    await user.click(within(form).getByRole("radio", { name: "Spray" }));
    await user.selectOptions(within(form).getByLabelText("Product"), "chem-liquid");
    await user.click(within(form).getByRole("checkbox", { name: /Phase 1/ }));
    expect(within(form).getByRole("status")).toHaveTextContent("Select a sprayer in Sprayer Details.");
    // Inactive and out-of-stock products can't be planned.
    expect(within(within(form).getByLabelText("Product")).queryByRole("option", { name: "Retired" })).toBeNull();
    expect(within(within(form).getByLabelText("Product")).queryByRole("option", { name: "Out Of Stock" })).toBeNull();
    // A dry product switches the rate to a weight unit.
    await user.selectOptions(within(form).getByLabelText("Product"), "chem-dry");
    expect((within(form).getByLabelText("Rate unit") as HTMLSelectElement).value).toBe("g_per_acre");
    // Valves without linked rows can't be chosen.
    await user.click(within(form).getByRole("radio", { name: "By valve" }));
    expect(within(form).getByRole("checkbox", { name: /Valve C/ })).toBeDisabled();
  });

  it("shows the plan summary before saving, then returns to Planned Jobs with the new job", async () => {
    const user = renderPage();
    await user.click(await screen.findByRole("button", { name: "New plan" }));
    const form = await screen.findByRole("form", { name: "New plan" });
    await user.click(within(form).getByRole("radio", { name: "Drench" }));
    await user.selectOptions(within(form).getByLabelText("Product"), "chem-liquid");
    await user.type(within(form).getByLabelText("Rate"), "1.5");
    await user.selectOptions(within(form).getByLabelText("Rate unit"), "L_per_acre");
    await user.click(within(form).getByRole("radio", { name: "By valve" }));
    await user.click(within(form).getByRole("checkbox", { name: /Valve A/ }));
    await user.click(within(form).getByRole("checkbox", { name: /Valve B/ }));
    await user.click(within(form).getByRole("button", { name: "Review plan" }));

    expect(await screen.findByRole("heading", { name: "Plan summary" })).toHaveFocus();
    expect(facts("Plan details")).toMatchObject({ Application: "Drench", Product: "Kontos", Rate: "1.5 L / acre", Valves: "Valve A, Valve B", "Product needed": "192.7 ml" });
    expect(facts("Product by valve")).toEqual({ "Valve A": "148.3 ml · 400 m²", "Valve B": "44.5 ml · 120 m²" });
    expect(apiFetch.mock.calls.some(([, init]) => init?.method)).toBe(false);

    // Back keeps what was entered.
    await user.click(screen.getByRole("button", { name: "‹ Back to the plan" }));
    expect((await screen.findByLabelText("Rate") as HTMLInputElement).value).toBe("1.5");
    await user.click(screen.getByRole("button", { name: "Review plan" }));

    jobs = [STARTED, PLANNED, { ...PLANNED, id: "job-new" }];
    await user.click(await screen.findByRole("button", { name: "Create drench job" }));
    expect(await screen.findByText(/Drench job planned for November \d+\. It's now in Pest Log\./)).toBeInTheDocument();
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Planned Jobs" })).getAllByRole("listitem")).toHaveLength(3));
    expect(apiFetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });

  it("never calls a single partial tank a full one", async () => {
    const user = renderPage();
    await user.click(await screen.findByRole("button", { name: "New plan" }));
    const form = await screen.findByRole("form", { name: "New plan" });
    await user.click(within(form).getByRole("radio", { name: "Spray" }));
    await user.selectOptions(within(form).getByLabelText("Product"), "chem-liquid");
    await user.type(within(form).getByLabelText("Rate"), "800");
    await user.click(within(form).getByRole("checkbox", { name: /Phase 1/ }));
    await user.click(within(form).getByRole("checkbox", { name: /Phase 2/ }));
    await user.selectOptions(within(form).getByLabelText("Sprayer"), "sprayer-linked");
    await user.selectOptions(within(form).getByLabelText("Speed (m/min)"), "25");
    await user.clear(within(form).getByLabelText("Nozzles open"));
    await user.type(within(form).getByLabelText("Nozzles open"), "6");
    await user.selectOptions(within(form).getByLabelText("PSI"), "125");
    await user.click(within(form).getByRole("button", { name: "Review plan" }));
    const summary = facts("Plan details");
    expect(summary).toMatchObject({ "Spray volume": "87.4 L", Tanks: "1 · Tote 1000 (1000 L)", "Tank mix": "87.4 L with 102.8 ml" });
    expect(summary).not.toHaveProperty("Full tank");
  });

  it("keeps the summary open with the server's message when saving fails", async () => {
    saveReply = { status: 400, body: { message: "Chemical not found" } };
    const user = renderPage();
    await user.click(await screen.findByRole("button", { name: "New plan" }));
    const form = await screen.findByRole("form", { name: "New plan" });
    await user.click(within(form).getByRole("radio", { name: "Drench" }));
    await user.selectOptions(within(form).getByLabelText("Product"), "chem-liquid");
    await user.click(within(form).getByRole("checkbox", { name: /Phase 1/ }));
    await user.click(within(form).getByRole("button", { name: "Review plan" }));
    await user.click(await screen.findByRole("button", { name: "Create drench job" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Chemical not found");
    expect(screen.getByRole("heading", { name: "Plan summary" })).toBeInTheDocument();
  });
});

describe("editing a plan", () => {
  async function openEdit(user: ReturnType<typeof userEvent.setup>, name = /^Kontos/) {
    await user.click(within(await jobsList()).getByRole("button", { name }));
    await user.click(screen.getByRole("button", { name: "Edit plan" }));
    return screen.findByRole("form", { name: "Edit plan" });
  }

  it("starts from the saved plan and saves changes to the same job with PUT", async () => {
    const user = renderPage();
    const form = await openEdit(user);
    expect((within(form).getByLabelText("Date") as HTMLInputElement).value).toBe("2026-11-26");
    expect((within(form).getByLabelText("Product") as HTMLSelectElement).value).toBe("chem-liquid");
    expect((within(form).getByLabelText("Rate") as HTMLInputElement).value).toBe("1.5");
    expect(within(form).getByRole("radio", { name: "By valve" })).toBeChecked();
    expect(within(form).getByRole("checkbox", { name: /Valve A/ })).toBeChecked();
    expect((within(form).getByLabelText(/Instructions for the operator/) as HTMLTextAreaElement).value).toBe("Close vents first.");

    await user.clear(within(form).getByLabelText("Rate"));
    await user.type(within(form).getByLabelText("Rate"), "3");
    await user.click(within(form).getByRole("button", { name: "Review plan" }));
    expect(facts("Plan details")["Product needed"]).toBe("385.5 ml");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/api/pest/todos/job-planned", expect.objectContaining({ method: "PUT" })));
    const body = JSON.parse(apiFetch.mock.calls.find(([, init]) => init?.method === "PUT")![1].body);
    expect(body).toMatchObject({ type: "drench", application_date: "2026-11-26", chemical_id: "chem-liquid", instructions: "Close vents first." });
    expect(body.chemical_snapshot.rate_value).toBe("3");
    expect(body.calculation_snapshot.total_chemical_ml).toBeCloseTo(385.48, 1);
    expect(body.progress_snapshot.valves.map((v: { valveName: string }) => v.valveName)).toEqual(["Valve A", "Valve B"]);
    expect(await screen.findByText(/Plan updated for November \d+\./)).toBeInTheDocument();
  });

  it("reports the server refusing an edit because Pest Log has begun", async () => {
    saveReply = { status: 409, body: { message: "A mix has already been recorded for this job in Pest Log, so its plan can't be changed." } };
    const user = renderPage();
    const form = await openEdit(user);
    await user.click(within(form).getByRole("button", { name: "Review plan" }));
    await user.click(await screen.findByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("A mix has already been recorded");
  });

  it("asks for another product when the saved one is no longer available", async () => {
    jobs = [{ ...PLANNED, chemical_id: "chem-empty", chemical_snapshot: { ...PLANNED.chemical_snapshot, name: "Out Of Stock" } }];
    const user = renderPage();
    const form = await openEdit(user, /^Out Of Stock/);
    expect(within(form).getByRole("status")).toHaveTextContent("Out Of Stock is no longer active or in stock. Choose another product.");
    expect(within(form).getByRole("button", { name: "Review plan" })).toBeDisabled();
  });
});

describe("narrow-phone styles", () => {
  const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf-8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (selector: string) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return css.match(new RegExp(`\\n${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
  };

  it("gives every control a 44pt target and 16px text so iOS doesn't zoom", () => {
    expect(rule(".iosws-pest-primary")).toMatch(/min-height:\s*44px/);
    expect(rule(".iosws-pest-back")).toMatch(/min-height:\s*44px/);
    expect(rule(".iosws-pest-job-open")).toMatch(/min-height:\s*44px/);
    expect(rule(".iosws-pest-checklist label")).toMatch(/min-height:\s*44px/);
    expect(rule(".iosws-pest-choice-options label")).toMatch(/min-height:\s*44px/);
    expect(rule(".iosws-pest-field input,\n.iosws-pest-field select,\n.iosws-pest-field textarea")).toMatch(/font-size:\s*max\(16px/);
  });

  it("keeps the native date field inside its card, like the other fields (iOS ignores width on it otherwise)", () => {
    const date = rule('.iosws-pest-field input[type="date"]');
    expect(date).toMatch(/appearance:\s*none/);
    expect(date).toMatch(/max-width:\s*100%/);
    expect(date).toMatch(/display:\s*block/);
    expect(date).toMatch(/line-height:\s*42px/);
    expect(rule(".iosws-pest-field input,\n.iosws-pest-field select,\n.iosws-pest-field textarea")).toMatch(/width:\s*100%[\s\S]*box-sizing:\s*border-box/);
  });

  it("lets paired fields fall back to one column on a 320pt phone", () => {
    expect(rule(".iosws-pest-pair")).toMatch(/minmax\(min\(100%, 8em\), 1fr\)/);
  });
});
