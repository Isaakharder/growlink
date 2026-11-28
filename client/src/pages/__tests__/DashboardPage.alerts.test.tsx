import { readFileSync } from "fs";
import path from "path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Dashboard "Alerts / Reminders" button + popup (pest applications and
// calibrations), the pages its cards open, and its scoped styling.
const state = vi.hoisted(() => ({
  permissions: new Set<string>(),
  calibration: [] as unknown[],
  pest: [] as unknown[],
  status: {} as Record<string, number>,
  devices: [] as unknown[],
  calls: [] as Array<{ path: string; method: string }>
}));
vi.mock("../../lib/api", () => ({
  getBackendHealth: () => Promise.resolve({ success: true }),
  getForecastingStatus: () => Promise.resolve({ success: true }),
  getOrganizationId: () => Promise.resolve("org-1"),
  apiFetch: (p: string, options: RequestInit = {}) => {
    state.calls.push({ path: p, method: options.method ?? "GET" });
    const status = state.status[p] ?? 200;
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

const PEST = "/api/pest/todos?status=active";
const CAL = "/api/pest/calibration/reminders";
function route(p: string) {
  if (p === CAL) return state.calibration;
  if (p === PEST) return state.pest;
  if (p === "/api/pest/calibration/devices") return state.devices;
  if (p === "/api/irrigation-setup") return { groups: [] };
  if (p === "/api/mobile/daily-yield/today-projection") return { status: "no_data" };
  if (p.startsWith("/api/shipped-yield")) return { sync: null, weeks: [], totals: null };
  return [];
}

import { DashboardPage } from "../DashboardPage";
import { PestControlCalibrationPage } from "../PestControlCalibrationPage";

const fmt = (y: number, m: number, d: number) => new Date(y, m - 1, d).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
function localDay(offset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const pestTodo = (id: string, offset: number, over: Record<string, unknown> = {}) => ({
  id, type: "spray", status: "pending", application_date: localDay(offset),
  chemical_snapshot: { name: `Chem ${id}` }, target_snapshot: { group_names: ["Phase 1"] }, ...over
});
const calReminder = (over: Record<string, unknown>) => ({
  device_id: "d1", name: "Sprayer 1", area: "Greenhouse", identification_number: null,
  frequency_type: "quarterly", custom_interval_value: null, custom_interval_unit: null,
  due_status: "due_soon", due_date: "2026-12-03", days_until: 5, last_performed_date: "2026-09-03", ...over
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
        <Route path="/pest-control/planner" element={<Where />} />
      </Routes>
    </MemoryRouter>
  );
}
const alertsButton = () => screen.findByRole("button", { name: /^Alerts \/ Reminders \(\d+\)$/ });

function seedBoth() {
  state.pest = [
    pestTodo("later", 5),
    pestTodo("far", 8), // beyond 7 days: not a reminder
    pestTodo("over", -2, { status: "in_progress" }),
    pestTodo("today", 0, { type: "drench" }),
    pestTodo("nodate", 0, { application_date: null })
  ];
  state.calibration = [
    calReminder({ device_id: "soon", name: "Meter", due_status: "due_soon", days_until: 2, due_date: "2026-11-30" }),
    calReminder({ device_id: "never", name: "New Thermometer", area: "Packhouse", due_status: "never_calibrated", due_date: null, days_until: null, frequency_type: "monthly" }),
    calReminder({ device_id: "over", name: "Scale", area: "Irrigation Room", due_status: "overdue", days_until: -3, due_date: "2026-11-25" }),
    calReminder({ device_id: "today", name: "Injector", due_status: "due_today", days_until: 0, due_date: "2026-11-28", area: null })
  ];
}

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
beforeEach(() => {
  localStorage.clear();
  state.permissions = new Set(["pest:view", "calibration:view"]);
  state.calibration = [];
  state.pest = [];
  state.status = {};
  state.devices = [];
  state.calls = [];
  document.body.style.overflow = "";
});
afterEach(() => vi.clearAllMocks());

describe("Alerts / Reminders button", () => {
  it("shows one red button with the total count under the heading, without opening the popup", async () => {
    seedBoth();
    renderDashboard();
    const button = await alertsButton();
    expect(button).toHaveTextContent("Alerts / Reminders (7)"); // 3 pest + 4 calibration
    expect(button).toHaveClass("dashboard-alerts-button");
    expect(button).toHaveAttribute("aria-haspopup", "dialog");
    // Directly below the Dashboard heading, not inside a card.
    expect(button.previousElementSibling?.tagName).toBe("HEADER");
    expect(button.closest(".coming-soon-card")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the two old reminder containers are gone", async () => {
    seedBoth();
    renderDashboard();
    await alertsButton();
    expect(screen.queryByRole("heading", { name: "Upcoming Pest Applications" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Calibration Reminders" })).toBeNull();
    expect(screen.queryByTestId("pest-reminders")).toBeNull();
    expect(screen.queryByTestId("calibration-reminders")).toBeNull();
    expect(document.querySelector(".dashboard-reminder-card")).toBeNull();
  });

  it("is hidden when there is nothing to show (and nothing failed)", async () => {
    state.pest = [pestTodo("far", 9)];
    renderDashboard();
    await waitFor(() => expect(state.calls.some((c) => c.path === CAL)).toBe(true));
    await act(async () => {});
    expect(screen.queryByRole("button", { name: /Alerts \/ Reminders/ })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("permissions", () => {
  it("counts only pest reminders without calibration:view, and never requests calibration", async () => {
    seedBoth();
    state.permissions = new Set(["pest:view", "calibration:edit", "mobile:calibration"]);
    renderDashboard();
    expect(await alertsButton()).toHaveTextContent("(3)");
    expect(state.calls.map((c) => c.path)).not.toContain(CAL);
    fireEvent.click(await alertsButton());
    expect(screen.queryByTestId("alerts-calibration")).toBeNull();
  });

  it("counts only calibration reminders without pest permissions, and never requests pest jobs", async () => {
    seedBoth();
    state.permissions = new Set(["calibration:view"]);
    renderDashboard();
    expect(await alertsButton()).toHaveTextContent("(4)");
    expect(state.calls.map((c) => c.path)).not.toContain(PEST);
  });

  it("no reminder permissions: no button, no requests", async () => {
    seedBoth();
    state.permissions = new Set(["yield:view"]);
    renderDashboard();
    await act(async () => {});
    expect(screen.queryByRole("button", { name: /Alerts \/ Reminders/ })).toBeNull();
    expect(state.calls.map((c) => c.path)).not.toContain(PEST);
    expect(state.calls.map((c) => c.path)).not.toContain(CAL);
  });

  it("pest:edit without pest:view sees pest cards but not links to the planner it can't open", async () => {
    state.pest = [pestTodo("over", -1)];
    state.permissions = new Set(["pest:edit"]);
    renderDashboard();
    fireEvent.click(await alertsButton());
    const group = screen.getByTestId("alerts-pest");
    expect(within(group).getByText("Chem over")).toBeInTheDocument();
    expect(within(group).queryAllByRole("link")).toHaveLength(0);
  });
});

describe("popup", () => {
  it("groups reminders under headings, overdue first, with details, colours and never-calibrated wording", async () => {
    seedBoth();
    renderDashboard();
    fireEvent.click(await alertsButton());
    const dialog = screen.getByRole("dialog", { name: "Alerts / Reminders" });

    const pest = within(dialog).getByTestId("alerts-pest");
    expect(within(pest).getByRole("heading", { name: "Pest applications (3)" })).toBeInTheDocument();
    const pestCards = Array.from(pest.querySelectorAll(".dashboard-reminder-card"));
    expect(pestCards.map((c) => c.querySelector(".dashboard-reminder-status")?.textContent)).toEqual(["Overdue by 2 days", "Due today", "Due in 5 days"]);
    expect(pestCards.map((c) => c.className.match(/dashboard-reminder-(overdue|today|later)/)?.[1])).toEqual(["overdue", "today", "later"]);
    expect(pestCards[0].textContent).toContain("for Phase 1");
    expect(pestCards[0].textContent).toContain("In Progress");
    expect(pestCards[1].textContent).toContain("Drench");

    const cal = within(dialog).getByTestId("alerts-calibration");
    expect(within(cal).getByRole("heading", { name: "Calibrations (4)" })).toBeInTheDocument();
    const calCards = within(cal).getAllByRole("link");
    expect(calCards.map((c) => c.querySelector(".dashboard-reminder-status")?.textContent)).toEqual([
      "Overdue by 3 days", "Due today", "Due in 2 days", "Calibration needed — never calibrated"
    ]);
    expect(calCards.map((c) => c.className.match(/dashboard-reminder-(overdue|upcoming|needed)/)?.[1])).toEqual(["overdue", "upcoming", "upcoming", "needed"]);
    expect(calCards[0].textContent).toContain("Irrigation Room");
    expect(calCards[0].textContent).toContain(`Due ${fmt(2026, 11, 25)}`);
    expect(calCards[3].textContent).toContain("Packhouse");
    expect(calCards[3].textContent).not.toMatch(/Due |Overdue|days?\b/);
    expect(calCards[3].querySelector(".dashboard-reminder-date")).toBeNull();
  });

  it("links each card to its job or device", async () => {
    seedBoth();
    renderDashboard();
    fireEvent.click(await alertsButton());
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("link", { name: /^Chem over spray/ })).toHaveAttribute("href", "/pest-control/planner?tab=planned&job=over");
    expect(within(dialog).getByRole("link", { name: /^Scale/ })).toHaveAttribute("href", "/pest-control/calibration?device=over");
    expect(within(dialog).getByRole("link", { name: /^New Thermometer/ })).toHaveAttribute("href", "/pest-control/calibration?device=never");
  });

  it("navigates to the device / job", async () => {
    seedBoth();
    const { unmount } = renderDashboard();
    fireEvent.click(await alertsButton());
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("link", { name: /^Scale/ }));
    expect(await screen.findByTestId("where")).toHaveTextContent("/pest-control/calibration?device=over");
    expect(document.body.style.overflow).toBe(""); // scroll lock released
    unmount();

    renderDashboard();
    fireEvent.click(await alertsButton());
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("link", { name: /^Chem today/ }));
    expect(await screen.findByTestId("where")).toHaveTextContent("/pest-control/planner?tab=planned&job=today");
  });

  it("Close, Escape, focus containment, focus return and background scroll lock", async () => {
    // jsdom does no layout, so offsetParent is always null; ModalOverlay uses it to skip hidden elements.
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");
    Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get() { return this.parentNode; } });
    try {
      await runFocusScenario();
    } finally {
      if (original) Object.defineProperty(HTMLElement.prototype, "offsetParent", original);
    }
  });

  async function runFocusScenario() {
    seedBoth();
    const user = userEvent.setup();
    renderDashboard();
    const button = await alertsButton();
    await user.click(button);
    const dialog = screen.getByRole("dialog");
    const close = within(dialog).getByRole("button", { name: "Close" });
    expect(close).toHaveFocus(); // first focusable; Close sits above the scrolling list
    expect(document.body.style.overflow).toBe("hidden");

    // Tab cycles inside the dialog.
    const links = within(dialog).getAllByRole("link");
    await user.tab();
    expect(links[0]).toHaveFocus();
    for (let i = 1; i < links.length; i++) await user.tab();
    expect(links[links.length - 1]).toHaveFocus();
    await user.tab();
    expect(close).toHaveFocus();
    await user.tab({ shift: true });
    expect(links[links.length - 1]).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(button).toHaveFocus();
    expect(document.body.style.overflow).toBe("");

    await user.click(button);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(button).toHaveFocus();
  }

  it("closing never dismisses or completes anything", async () => {
    seedBoth();
    renderDashboard();
    const button = await alertsButton();
    fireEvent.click(button);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
    fireEvent.click(button);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(state.calls.filter((c) => c.method !== "GET")).toEqual([]);
    expect(button).toHaveTextContent("Alerts / Reminders (7)");
    fireEvent.click(button);
    expect(within(screen.getByRole("dialog")).getAllByRole("link")).toHaveLength(7);
  });
});

describe("refresh", () => {
  it("count and popup follow the data when the page regains focus", async () => {
    seedBoth();
    renderDashboard();
    expect(await alertsButton()).toHaveTextContent("(7)");
    state.calibration = state.calibration.filter((r) => (r as { device_id: string }).device_id !== "over"); // calibrated elsewhere
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(screen.getByRole("button", { name: /Alerts/ })).toHaveTextContent("(6)"));

    fireEvent.click(screen.getByRole("button", { name: /Alerts/ }));
    expect(within(screen.getByRole("dialog")).getByRole("heading", { name: "Calibrations (3)" })).toBeInTheDocument();
    // Refreshing while open updates the open popup too.
    state.pest = [];
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(within(screen.getByRole("dialog")).getByRole("heading", { name: "Pest applications (0)" })).toBeInTheDocument());
    expect(within(screen.getByRole("dialog")).getByText("No pest applications due in the next 7 days.")).toBeInTheDocument();
  });

  it("everything handled elsewhere: the button goes away", async () => {
    state.calibration = [calReminder({ due_status: "overdue", days_until: -1 })];
    renderDashboard();
    await alertsButton();
    state.calibration = [];
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(screen.queryByRole("button", { name: /Alerts/ })).toBeNull());
  });
});

describe("loading failures stay visible", () => {
  it("a failed calibration load is reported, not shown as zero; pest reminders still count", async () => {
    seedBoth();
    state.status[CAL] = 500;
    renderDashboard();
    expect(await alertsButton()).toHaveTextContent("(3)");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load calibration reminders.");
    fireEvent.click(screen.getByRole("button", { name: /Alerts/ }));
    const cal = screen.getByTestId("alerts-calibration");
    expect(within(cal).getByRole("alert")).toHaveTextContent("Couldn't load calibration reminders.");
    expect(within(cal).queryByText(/No calibrations/)).toBeNull();
  });

  it("everything failed: no button, but the error and Retry are shown; Retry recovers", async () => {
    seedBoth();
    state.status[CAL] = 500;
    state.status[PEST] = 502;
    renderDashboard();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load pest application reminders.");
    expect(alert).toHaveTextContent("Couldn't load calibration reminders.");
    expect(screen.queryByRole("button", { name: /Alerts \/ Reminders/ })).toBeNull();

    state.status = {};
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(await alertsButton()).toHaveTextContent("(7)");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("a network error is an error too", async () => {
    state.calibration = [calReminder({})];
    state.status[PEST] = 500;
    renderDashboard();
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load pest application reminders.");
  });

  it("a 403 is not an error (no permission on the server)", async () => {
    seedBoth();
    state.status[CAL] = 403;
    renderDashboard();
    expect(await alertsButton()).toHaveTextContent("(3)");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("Calibration page opened from a reminder", () => {
  it("focuses the device", async () => {
    state.devices = [{
      id: "d1", name: "Sprayer 1", area: "Greenhouse", identification_number: null, frequency_type: "quarterly",
      custom_interval_value: null, custom_interval_unit: null, notes: null, instructions: null, is_active: true,
      last_completed_at: "2026-07-30T14:51:00Z", next_due_at: "2026-09-18T16:00:00Z", due_status: "overdue",
      due_date: "2026-09-18", days_until: -71, last_performed_date: "2026-06-18", last_performed_entered_at: "2026-07-30T14:51:00Z", task_count: 2
    }];
    render(
      <MemoryRouter initialEntries={["/pest-control/calibration?device=d1"]}>
        <PestControlCalibrationPage />
      </MemoryRouter>
    );
    const card = await screen.findByTestId("calibration-device-d1");
    await waitFor(() => expect(card).toHaveFocus());
    expect(card).toHaveClass("calibration-device-focused");
  });
});

describe("styling", () => {
  const css = readFileSync(path.resolve(__dirname, "../../index.css"), "utf8").replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = Array.from(css.matchAll(/([^{}]+)\{([^{}]*)\}/g)).map((m) => ({ selectors: m[1].trim(), body: m[2] }));
  const rule = (sel: string) => rules.find((r) => r.selectors === sel)?.body ?? "";

  it("compact card rules are scoped to the popup", () => {
    const cardRules = rules.filter((r) => /dashboard-reminder|dashboard-pest-progress/.test(r.selectors));
    expect(cardRules.length).toBeGreaterThan(10);
    for (const r of cardRules) for (const sel of r.selectors.split(",")) expect(sel.trim().startsWith(".dashboard-alerts-modal ")).toBe(true);
    expect(css).not.toContain(".dashboard-reminders-section");
  });

  it("wide red button; popup header stays put while the list scrolls", () => {
    const button = rule(".dashboard-alerts-button");
    expect(button).toMatch(/width:\s*100%/);
    expect(button).toMatch(/background:\s*#b42318/);
    expect(button).toMatch(/min-height:\s*48px/);
    expect(rule(".dashboard-alerts-modal")).toMatch(/max-height:\s*calc\(100dvh - 2rem\)/);
    expect(rule(".dashboard-alerts-modal")).toMatch(/overflow:\s*hidden/);
    expect(rule(".dashboard-alerts-modal-header")).toMatch(/flex-shrink:\s*0/);
    expect(rule(".dashboard-alerts-modal-body")).toMatch(/overflow-y:\s*auto/);
    expect(rule(".dashboard-alerts-modal-header button")).toMatch(/min-height:\s*44px/);
  });
});
