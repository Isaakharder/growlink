import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  blockingReason,
  decisionFor,
  formatRowList,
  needsReview,
  SectionPlan,
  SectionSaveReview
} from "../greenhouse/SectionSaveReview";

function plan(overrides: Partial<SectionPlan> = {}): SectionPlan {
  return {
    rows_to_create: [],
    rows_to_update: [],
    rows_unchanged: [],
    corrected_rows: [],
    rows_to_remove: [],
    rows_blocked_by_yield: [],
    valve_links_removed: 0,
    conflicts: [],
    ...overrides
  };
}

// Phase 2 section 502-572 re-saved: the 35 odd rows corrected back to 300 ft.
const oddRows = Array.from({ length: 35 }, (_, i) => 503 + i * 2);
const resave = plan({
  rows_unchanged: Array.from({ length: 36 }, (_, i) => 502 + i * 2),
  corrected_rows: oddRows.map((n) => ({ row_number: n, fields: ["slab_count", "length_meters"], values: { slab_count: 166, length_meters: 91.44 } }))
});

describe("section save review helpers", () => {
  it("compresses row lists", () => {
    expect(formatRowList([503, 501, 502, 507, 509, 510])).toBe("501-503, 507, 509-510");
    expect(formatRowList([])).toBe("");
  });

  it("only creating new rows needs no review; touching existing rows does", () => {
    expect(needsReview(plan({ rows_to_create: [1, 2, 3] }))).toBe(false);
    expect(needsReview(resave)).toBe(true);
    expect(needsReview(plan({ rows_to_update: [5] }))).toBe(true);
    expect(needsReview(plan({ rows_to_remove: [5] }))).toBe(true);
  });

  it("overlaps and rows with yield samples block the save", () => {
    expect(blockingReason(plan({ conflicts: [{ row_number: 503, section_id: "s", section: "502-572 all" }] }))).toMatch(
      /Rows 503 already belong to another section \(502-572 all\)/
    );
    expect(blockingReason(plan({ rows_blocked_by_yield: [505] }))).toMatch(/Rows 505 have yield samples/);
    expect(blockingReason(resave)).toBeNull();
  });

  it("the decision repeats the plan's exact counts", () => {
    expect(decisionFor(resave, false)).toEqual({
      overwrite_corrections: false,
      confirm: { rows_to_remove: 0, valve_links_removed: 0, corrected_rows_overwritten: 0 }
    });
    expect(decisionFor(resave, true).confirm.corrected_rows_overwritten).toBe(35);
    expect(decisionFor(plan({ rows_to_remove: [1, 2], valve_links_removed: 1 }), false).confirm).toEqual({
      rows_to_remove: 2,
      valve_links_removed: 1,
      corrected_rows_overwritten: 0
    });
  });
});

describe("SectionSaveReview dialog", () => {
  it("keeps corrected rows by default and says so", async () => {
    const onConfirm = vi.fn();
    render(<SectionSaveReview plan={resave} saving={false} error={null} onCancel={() => {}} onConfirm={onConfirm} />);
    expect(screen.getByText(/35 rows corrected individually/)).toBeInTheDocument();
    expect(screen.getByText(/keep their own values/)).toBeInTheDocument();
    expect(screen.getByText(/Row 503: own slabs, length/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Save section" }));
    expect(onConfirm).toHaveBeenCalledWith({
      overwrite_corrections: false,
      confirm: { rows_to_remove: 0, valve_links_removed: 0, corrected_rows_overwritten: 0 }
    });
  });

  it("overwriting corrections is an explicit tick", async () => {
    const onConfirm = vi.fn();
    render(<SectionSaveReview plan={resave} saving={false} error={null} onCancel={() => {}} onConfirm={onConfirm} />);
    await userEvent.click(screen.getByLabelText(/Reset the 35 corrected rows to the section's values/));
    expect(screen.getByText(/will be reset to the section's values/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Save section" }));
    expect(onConfirm.mock.calls[0][0].confirm.corrected_rows_overwritten).toBe(35);
    expect(onConfirm.mock.calls[0][0].overwrite_corrections).toBe(true);
  });

  it("removing rows needs its own confirmation with the count", async () => {
    const onConfirm = vi.fn();
    render(
      <SectionSaveReview
        plan={plan({ rows_to_remove: oddRows, valve_links_removed: 1 })}
        saving={false}
        error={null}
        onCancel={() => {}}
        onConfirm={onConfirm}
      />
    );
    expect(screen.getByText(/Removes 35 rows/)).toBeInTheDocument();
    const save = screen.getByRole("button", { name: "Save section" });
    expect(save).toBeDisabled();
    await userEvent.click(screen.getByLabelText("I confirm removing 35 rows and 1 valve link"));
    expect(save).toBeEnabled();
    await userEvent.click(save);
    expect(onConfirm).toHaveBeenCalledWith({
      overwrite_corrections: false,
      confirm: { rows_to_remove: 35, valve_links_removed: 1, corrected_rows_overwritten: 0 }
    });
  });
});
