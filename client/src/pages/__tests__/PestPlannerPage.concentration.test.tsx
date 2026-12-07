import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLANNER_SETUP_ROUTES } from "../../lib/pestPlanner/__tests__/plannerFixtures";

// The desktop Pest Planner with a concentration rate: the form says what the
// rate is applied to, shows no product amount (and can't create the job)
// until the planned water volume is valid, and marks the final mix per tank
// for % v/v. In-memory fixtures only; the saved body is compared with iOS in
// iosWorkspace/__tests__/PestPlannerPage.parity.test.tsx.

const apiFetch = vi.fn();
vi.mock("../../lib/api", () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));

import { PestPlannerPage } from "../PestPlannerPage";

beforeEach(() => {
  apiFetch.mockImplementation((path: string) => {
    if (!(path in PLANNER_SETUP_ROUTES)) throw new Error(`Unexpected request: ${path}`);
    return Promise.resolve({ ok: true, status: 200, json: async () => PLANNER_SETUP_ROUTES[path] });
  });
});
afterEach(() => vi.clearAllMocks());

const rateGroup = () => screen.getByText("Application rate").closest("label") as HTMLElement;

describe("desktop concentration rates", () => {
  it("no product amount until the sprayer's water volume is known; then per tank, with the final mix for % v/v", async () => {
    const user = userEvent.setup();
    render(<PestPlannerPage />);
    await user.selectOptions(await screen.findByLabelText(/Application type/i), "spray");
    fireEvent.change(screen.getByLabelText(/Application Date/i), { target: { value: "2026-11-26" } });
    await user.selectOptions(screen.getByLabelText(/^Chemical/i), "chem-liquid");
    await user.type(within(rateGroup()).getByRole("spinbutton"), "1");
    await user.selectOptions(within(rateGroup()).getByRole("combobox"), "percent_v_v");
    expect(screen.getByText(/^Product as a % of the final mixed volume \(water \+ product\)/)).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: /Phase 1/ }));
    await user.click(screen.getByRole("checkbox", { name: /Phase 2/ }));
    await user.selectOptions(screen.getByLabelText(/^Sprayer$/), "sprayer-linked");

    // No speed yet: no amount anywhere, and the job can't be created.
    expect(screen.queryByText("Total Product Needed")).toBeNull();
    expect(screen.getAllByText(/^Choose a speed and nozzles open in Sprayer Details/).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Create Spray Job" })).toBeDisabled();

    await user.selectOptions(screen.getByLabelText(/Sprayer speed/i), "25");
    await user.clear(screen.getByLabelText(/Nozzles open/i));
    await user.type(screen.getByLabelText(/Nozzles open/i), "6");
    await user.selectOptions(screen.getByLabelText(/^PSI/), "125");
    // 87.36 L of water at 1% of the final mix: 882.4 ml, 88.2 L final.
    expect(await screen.findByText("Total Product Needed")).toBeInTheDocument();
    expect(screen.getByText("882 ml")).toBeInTheDocument();
    expect(screen.getByText("Based on 88.2 L final spray volume (87.4 L water + product)")).toBeInTheDocument();
    expect(screen.getByText("Total spray volume (planned water)")).toBeInTheDocument();
    expect(screen.getByText(/Final tank \(87\.4 L water\)/).nextElementSibling).toHaveTextContent("882.4 ml chemical · 88.2 L estimated final mix");
    // The linked 1,000 L tank holds the 88.2 L estimated final mix: no capacity warning.
    expect(screen.queryByText(/^Over tank capacity/)).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: "Create Spray Job" })).toBeEnabled());
  });

  it("lists the per-water and % units as spray-only on a drench", async () => {
    const user = userEvent.setup();
    render(<PestPlannerPage />);
    await user.selectOptions(await screen.findByLabelText(/Application type/i), "drench");
    await user.selectOptions(screen.getByLabelText(/^Chemical/i), "chem-liquid");
    const unit = within(rateGroup()).getByRole("combobox");
    expect(within(unit).getByRole("option", { name: "mL / 1,000 L water (spray only)" })).toBeDisabled();
    expect(within(unit).getByRole("option", { name: "L / acre" })).toBeEnabled();
  });
});
