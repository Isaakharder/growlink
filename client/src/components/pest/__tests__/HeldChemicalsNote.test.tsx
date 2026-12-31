import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { availableChemicalsFor, heldChemicalsFor, type Chemical } from "../../../lib/pestPlanner/plan";
import { HeldChemicalsNote } from "../HeldChemicalsNote";

// Regulatory eligibility (0185) in the planners. All names are fictional.

const chem = (over: Partial<Chemical>): Chemical => ({
  id: "c", name: "Chem", active: true, inventory_qty: 5, inventory_unit: "L", pest_target: "", notes: null, phi: null,
  chemical_group: null, chemical_type: null, active_ingredients: null, ...over
} as Chemical);

const CHEMICALS = [
  chem({ id: "a", name: "Arlo" }),
  chem({ id: "b", name: "Bexa", eligibility: { status: "eligible", allowed: true, reason: null, country: "CA" } }),
  chem({ id: "c", name: "Corvin", eligibility: { status: "commercially_discontinued", allowed: true, reason: "No longer sold.", country: "CA" } }),
  chem({ id: "d", name: "Dravo", eligibility: { status: "ineligible", allowed: false, reason: "Its registration in CA is suspended.", country: "CA" } }),
  chem({ id: "e", name: "Elm", eligibility: { status: "unknown", allowed: false, reason: null, country: null } }),
  chem({ id: "f", name: "Fen", active: false, eligibility: { status: "ineligible", allowed: false, reason: "Cancelled.", country: "CA" } })
];

describe("planner eligibility", () => {
  it("offers unlinked, eligible and commercially discontinued chemicals, and holds back the rest", () => {
    expect(availableChemicalsFor(CHEMICALS).map((c) => c.name)).toEqual(["Arlo", "Bexa", "Corvin"]);
    expect(heldChemicalsFor(CHEMICALS).map((c) => c.name)).toEqual(["Dravo", "Elm"]);
  });

  it("explains why held chemicals are missing, and shows nothing when none are", () => {
    const { container, rerender } = render(<HeldChemicalsNote chemicals={CHEMICALS} />);
    const note = screen.getByRole("note", { name: "Not available for new jobs" });
    const items = within(note).getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toEqual(["Dravo: Its registration in CA is suspended.", "Elm: its product can't be used here."]);
    rerender(<HeldChemicalsNote chemicals={CHEMICALS.slice(0, 3)} />);
    expect(container).toBeEmptyDOMElement();
  });
});
