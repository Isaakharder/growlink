import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { GreenhouseMapCanvas } from "../GreenhouseMapCanvas";
import type { MapPhase } from "../../../lib/greenhouseMap/types";

// On the Crop Planner and Link rows maps, posts are read-only landmarks:
// drawn on top, labelled when zoomed in, but never in the way of selecting
// the row under them.
const phase: MapPhase = {
  group_id: "g1", x_feet_from_west: 10, y_feet_from_north: 10, east_west_feet: 100, north_south_feet: 32, sort_order: 1,
  rows: [0, 1, 2, 3].map((i) => ({ row_number: i + 1, x_ft: 0, y_ft: i * 8, width_ft: 5, length_ft: 100, orientation: "horizontal" as const })),
  // One post in a walkway, one sitting right on row 2.
  posts: [{ id: "a", x_ft: 50, y_ft: 6.5, label: "A12" }, { id: "b", x_ft: 30, y_ft: 10, label: null }]
};

describe("posts on a read-only map", () => {
  it("are drawn above the rows but take no clicks: the row under a post still selects", () => {
    const onRowClick = vi.fn();
    render(
      <GreenhouseMapCanvas
        map={{ east_west_feet: 300, north_south_feet: 200, phases: [phase] }}
        groupName={() => "Phase 1"}
        rowAppearance={(_g, row) => ({ title: `Phase 1 row ${row.row_number}` })}
        onRowClick={onRowClick}
        ariaLabel="Planner map"
      />
    );
    const map = screen.getByRole("group", { name: "Planner map" });
    expect(within(map).queryByRole("button", { name: /^Post/ })).toBeNull();
    const posts = map.querySelectorAll(".gh-map-post");
    expect(posts).toHaveLength(2);
    for (const p of posts) {
      expect(p).toHaveAttribute("pointer-events", "none");
      expect(p.querySelector("title")?.textContent).toMatch(/^Post( A12)? in Phase 1$/);
    }
    // Posts come after every row, so they draw on top.
    const all = [...map.querySelectorAll(".gh-map-row, .gh-map-post")];
    expect(all.findIndex((el) => el.classList.contains("gh-map-post"))).toBe(4);
    fireEvent.click(within(map).getByRole("button", { name: "Phase 1 row 2" }));
    expect(onRowClick).toHaveBeenCalledWith("g1", 2, { shiftKey: false });
    expect(screen.queryByTestId("post-place-layer")).toBeNull();
  });
});
