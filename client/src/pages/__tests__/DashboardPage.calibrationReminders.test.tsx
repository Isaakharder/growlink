import { readFileSync } from "fs";
import path from "path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Dashboard calibration reminders (alongside the pest application reminders),
// the compact reminder cards, and the Calibration page they open.
const state = vi.hoisted(() => ({
  permissions: new Set<string>(),
  calibration: [] as unknown[],
  calibrationStatus: 200,
  devices: [] as unknown[],
  pest: [] as unknown[],
  calls: [] as string[]
}));
vi.mock("../../lib/api", () => ({
  getBackendHealth: () => Promise.resolve({ success: true }),
  getForecastingStatus: () => Promise.resolve({ success: true }),
  getOrganizationId: () => Promise.resolve("org-1"),
  apiFetch: (p: string) => {
    state.calls.push(p);
    const status = p === "/api/pest/calibration/reminders" ? state.calibrationStatus : 200;
    return Promise.resolve({ ok: status < 400, status, json: async () => route(p) });
  }
}));
vi.mock("../../hooks/usePermissions", () => ({
  usePermissions: () => ({
    loading: false,
    isOwnerOrAdmin: false,
    can: (key: string) => state.permissions.has(key),
    canAny: (keys: string[]) => keys.some((k) => state.permissions.has(k))
  })
}));
vi.mock("recharts", async () => {
  const actual = await vi.importActual<typeof import("recharts")>("recharts");
  return { ...actual, ResponsiveContainer: () => <div data-testid="chart" /> };
});

function route(p: string) {
  if (p === "/api/pest/calibration/reminders") return state.calibration;
  if (p === "/api/pest/calibration/devices") return state.devices;
  if (p === "/api/pest/todos?status=active") return state.pest;
  if (p === "/api/irrigation-setup") return { groups: [] };
  if (p === "/api/mobile/daily-yield/today-projection") return { status: "no_data" };
  if (p.startsWith("/api/shipped-yield")) return { sync: null, weeks: [], totals: null };
  return [];
}

import { DashboardPage } from "../DashboardPage";
import { PestControlCalibrationPage } from "../PestControlCalibrationPage";

const reminder = (over: Record<string, unknown>) => ({
  device_id: "d1", name: "Sprayer 1", area: "Greenhouse", identification_number: null,
  frequency_type: "quarterly", custom_interval_value: null, custom_interval_unit: null,
  due_status: "due_soon", due_date: "2026-12-03", days_until: 5, last_performed_date: "2026-09-03", ...over
});

/** YYYY-MM-DD `offset` days from today (local), as pest application dates are compared. */
function localDay(offset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const pestTodo = (id: string, offset: number, over: Record<string, unknown> = {}) => ({
  id, type: "spray", status: "pending", application_date: localDay(offset),
  chemical_snapshot: { name: `Chem ${id}` }, target_snapshot: { group_names: ["Phase 1"] }, ...over
});

function Where() {
  const location = useLocation();
  return <div data-testid="where">{location.pathname + location.search}</div>;
}

function renderDashboard() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/pest-control/calibration" element={<Where />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
beforeEach(() => {
  localStorage.clear();
  state.permissions = new Set(["calibration:view", "pest:view"]);
  state.calibration = [];
  state.calibrationStatus = 200;
  state.devices = [];
  state.pest = [];
  state.calls = [];
});
afterEach(() => vi.clearAllMocks());

describe("Dashboard calibration reminders", () => {
  it("shows overdue, due today and upcoming devices with name, area, due date and a text status", async () => {
    state.calibration = [
      reminder({ device_id: "a", name: "Scale", area: "Irrigation Room", due_status: "overdue", days_until: -3, due_date: "2026-11-25" }),
      reminder({ device_id: "b", name: "Sprayer 1", due_status: "overdue", days_until: -1, due_date: "2026-11-27" }),
      reminder({ device_id: "c", name: "Sprayer 2", due_status: "due_today", days_until: 0, due_date: "2026-11-28" }),
      reminder({ device_id: "d", name: "Meter", area: null, due_status: "due_soon", days_until: 1, due_date: "2026-11-29", frequency_type: "monthly" }),
      reminder({ device_id: "e", name: "Gauge", due_status: "due_soon", days_until: 7, due_date: "2026-12-05",
        frequency_type: "custom", custom_interval_value: 6, custom_interval_unit: "weeks" })
    ];
    renderDashboard();
    const section = await screen.findByTestId("calibration-reminders");
    await within(section).findByText("Scale");
    const cards = within(section).getAllByRole("link");
    expect(cards.map((c) => c.querySelector(".dashboard-reminder-status")?.textContent)).toEqual([
      "Overdue by 3 days", "Overdue by 1 day", "Due today", "Due in 1 day", "Due in 7 days"
    ]);
    // red for overdue, amber for due today / upcoming — on top of the text label
    expect(cards.map((c) => c.className.match(/dashboard-reminder-(overdue|upcoming)/)?.[1])).toEqual([
      "overdue", "overdue", "upcoming", "upcoming", "upcoming"
    ]);
    expect(cards[0].textContent).toContain("Irrigation Room");
    expect(cards[0].textContent).toContain(`Due ${new Date(2026, 10, 25).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}`);
    expect(cards[0].textContent).toContain("Quarterly");
    expect(cards[3].querySelector(".dashboard-reminder-meta")).toBeNull(); // no area
    expect(cards[4].textContent).toContain("Every 6 weeks");
    expect(cards[0].getAttribute("aria-label")).toMatch(/^Scale, Irrigation Room: Overdue by 3 days, due .+\. Open calibration device\.$/);
  });

  it("lists never-calibrated devices as \"Calibration needed — never calibrated\" with no due date or count", async () => {
    state.calibration = [
      reminder({ device_id: "a", name: "Scale", due_status: "overdue", days_until: -3, due_date: "2026-11-25" }),
      reminder({ device_id: "n", name: "New Thermometer", area: "Packhouse", due_status: "never_calibrated", due_date: null, days_until: null,
        frequency_type: "monthly", last_performed_date: null })
    ];
    renderDashboard();
    const card = await screen.findByRole("link", { name: /New Thermometer/ });
    expect(card.querySelector(".dashboard-reminder-status")).toHaveTextContent("Calibration needed — never calibrated");
    expect(card).toHaveClass("dashboard-reminder-needed");
    expect(card).not.toHaveClass("dashboard-reminder-overdue");
    expect(card.textContent).toContain("Packhouse");
    expect(card.textContent).toContain("Monthly");
    expect(card.textContent).not.toMatch(/Due |Overdue|day/);
    expect(card.querySelector(".dashboard-reminder-date")).toBeNull();
    expect(card.getAttribute("aria-label")).toBe("New Thermometer, Packhouse: Calibration needed — never calibrated. Open calibration device.");
    fireEvent.click(card);
    expect(await screen.findByTestId("where")).toHaveTextContent("/pest-control/calibration?device=n");
  });

  it("clicking a reminder opens that calibration device", async () => {
    state.calibration = [reminder({ device_id: "dev-42", name: "Sprayer 1", due_status: "overdue", days_until: -2 })];
    renderDashboard();
    fireEvent.click(await screen.findByRole("link", { name: /Sprayer 1/ }));
    expect(await screen.findByTestId("where")).toHaveTextContent("/pest-control/calibration?device=dev-42");
  });

  it("shows a clear empty state when nothing is due", async () => {
    renderDashboard();
    const section = await screen.findByTestId("calibration-reminders");
    expect(await within(section).findByText("No calibrations overdue, due in the next 7 days or never done.")).toBeInTheDocument();
  });

  it("is hidden, and not requested, without calibration:view", async () => {
    state.permissions = new Set(["pest:view", "mobile:calibration", "calibration:edit"]);
    state.calibration = [reminder({})];
    renderDashboard();
    await screen.findByTestId("pest-reminders");
    expect(screen.queryByTestId("calibration-reminders")).toBeNull();
    expect(state.calls).not.toContain("/api/pest/calibration/reminders");
  });

  it("a 403 shows no reminders and no error", async () => {
    state.calibrationStatus = 403;
    renderDashboard();
    const section = await screen.findByTestId("calibration-reminders");
    expect(await within(section).findByText("No calibrations overdue, due in the next 7 days or never done.")).toBeInTheDocument();
  });

  it("refreshes when the page regains focus: a completed calibration drops off with its new due date", async () => {
    state.calibration = [reminder({ device_id: "a", name: "Scale", due_status: "overdue", days_until: -4 })];
    renderDashboard();
    await screen.findByRole("link", { name: /Scale/ });
    // Completed elsewhere: now due in 3 months, so the server no longer lists it.
    state.calibration = [];
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(screen.queryByRole("link", { name: /Scale/ })).toBeNull());
    expect(screen.getByText("No calibrations overdue, due in the next 7 days or never done.")).toBeInTheDocument();
  });

  it("an unfinished calibration leaves the reminder in place on refresh", async () => {
    state.calibration = [reminder({ device_id: "a", name: "Scale", due_status: "overdue", days_until: -4 })];
    renderDashboard();
    await screen.findByRole("link", { name: /Scale/ });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(screen.getByRole("link", { name: /Scale/ })).toBeInTheDocument();
  });
});

describe("Dashboard pest reminders keep their behaviour in the compact cards", () => {
  it("same filtering, order, labels, colours and status badges; not clickable", async () => {
    state.pest = [
      pestTodo("later", 5),
      pestTodo("far", 8), // beyond 7 days: hidden
      pestTodo("over", -2, { status: "in_progress" }),
      pestTodo("today", 0, { type: "drench" }),
      pestTodo("tomorrow", 1),
      pestTodo("nodate", 0, { application_date: null })
    ];
    renderDashboard();
    const section = await screen.findByTestId("pest-reminders");
    await within(section).findByText("Chem over");
    const cards = Array.from(section.querySelectorAll(".dashboard-reminder-card"));
    expect(cards.map((c) => c.querySelector(".dashboard-reminder-status")?.textContent)).toEqual([
      "Overdue by 2 days", "Due today", "Due tomorrow", "Due in 5 days"
    ]);
    expect(cards.map((c) => c.className.match(/dashboard-reminder-(overdue|today|later)/)?.[1])).toEqual(["overdue", "today", "later", "later"]);
    expect(cards[0].textContent).toContain("In Progress");
    expect(cards[1].textContent).toContain("Drench");
    expect(cards[1].textContent).toContain("Not Started");
    expect(cards[0].textContent).toContain("for Phase 1");
    expect(within(section).queryAllByRole("link")).toHaveLength(0);
  });
});

describe("Calibration page opened from a reminder", () => {
  const device = (over: Record<string, unknown>) => ({
    id: "d1", name: "Sprayer 1", area: "Greenhouse", identification_number: null, frequency_type: "quarterly",
    custom_interval_value: null, custom_interval_unit: null, notes: null, instructions: null, is_active: true,
    last_completed_at: "2026-07-30T14:51:00Z", next_due_at: "2026-09-18T16:00:00Z", due_status: "overdue",
    due_date: "2026-09-18", days_until: -71, last_performed_date: "2026-06-18", last_performed_entered_at: "2026-07-30T14:51:00Z",
    task_count: 2, ...over
  });

  it("focuses the device and shows its performed date, entry date and the same due date", async () => {
    state.devices = [
      device({ id: "d0", name: "Scale", due_status: "ok", days_until: 40, due_date: "2027-01-07", last_performed_date: "2026-10-07", last_performed_entered_at: "2026-10-07T15:00:00Z" }),
      device({})
    ];
    render(
      <MemoryRouter initialEntries={["/pest-control/calibration?device=d1"]}>
        <PestControlCalibrationPage />
      </MemoryRouter>
    );
    const card = await screen.findByTestId("calibration-device-d1");
    await waitFor(() => expect(card).toHaveFocus());
    expect(card).toHaveClass("calibration-device-focused");
    expect(screen.getByTestId("calibration-device-d0")).not.toHaveClass("calibration-device-focused");
    const fmt = (y: number, m: number, d: number) => new Date(y, m - 1, d).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
    expect(card).toHaveTextContent(`Last calibrated ${fmt(2026, 6, 18)} (entered ${fmt(2026, 7, 30)})`);
    expect(card).toHaveTextContent(`Next due: ${fmt(2026, 9, 18)}`);
    expect(card.querySelector(".calibration-due-badge")).toHaveTextContent("Overdue by 71 days");
    expect(card.querySelector(".calibration-due-badge")).toHaveClass("calibration-due-overdue");
    // Same-day entry: no "(entered …)" note.
    expect(screen.getByTestId("calibration-device-d0")).toHaveTextContent(`Last calibrated ${fmt(2026, 10, 7)}Next due`);
  });
});

describe("compact reminder styling is scoped to the Dashboard reminder sections", () => {
  const css = readFileSync(path.resolve(__dirname, "../../index.css"), "utf8").replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = Array.from(css.matchAll(/([^{}]+)\{([^{}]*)\}/g)).map((m) => ({ selectors: m[1].trim(), body: m[2] }));

  it("every reminder-card rule is under .dashboard-reminders-section", () => {
    const reminderRules = rules.filter((r) => /dashboard-reminder(?!s-section)/.test(r.selectors));
    expect(reminderRules.length).toBeGreaterThan(10);
    for (const rule of reminderRules) {
      for (const selector of rule.selectors.split(",")) {
        expect(selector.trim().startsWith(".dashboard-reminders-section ")).toBe(true);
      }
    }
  });

  it("does not restyle shared alerts, errors or dialogs", () => {
    const touched = rules.filter((r) => /dashboard-reminder|calibration-due|calibration-device-focused/.test(r.selectors));
    for (const rule of touched) {
      expect(rule.selectors).not.toMatch(/form-error|modal|dialog|alert|\.coming-soon-card(?![\w-])/);
    }
  });

  it("cards are content-width with a max width, wrap, and stay at least 44px tall", () => {
    const card = rules.find((r) => r.selectors === ".dashboard-reminders-section .dashboard-reminder-card")!.body;
    expect(card).toMatch(/width:\s*auto/);
    expect(card).toMatch(/max-width:\s*min\(20rem,\s*100%\)/);
    expect(card).toMatch(/min-height:\s*44px/);
    expect(card).toMatch(/overflow-wrap:\s*anywhere/);
    const list = rules.find((r) => r.selectors === ".dashboard-reminders-section .dashboard-reminder-list")!.body;
    expect(list).toMatch(/flex-wrap:\s*wrap/);
  });
});
