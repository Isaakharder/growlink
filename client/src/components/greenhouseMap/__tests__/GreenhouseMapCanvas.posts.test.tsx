import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { GreenhouseMapCanvas, postMarkerSize } from "../GreenhouseMapCanvas";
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

describe("post marker size", () => {
  it("is 2 ft in map units with a 15% outline, so it shrinks with the rows when zooming out", () => {
    // Zoomed in (6 px/ft): 2 ft = 12 px on screen, outline 0.3 ft.
    expect(postMarkerSize(6)).toEqual({ side: 2, outline: 2 * 0.15, hit: 16 / 6 });
    // Fit to screen on a large greenhouse (0.5 px/ft): only the 2 px floor applies,
    // so posts 12 ft (6 px) apart stay separate dots with a 0.3 px outline.
    const fit = postMarkerSize(0.5);
    expect(fit.side * 0.5).toBeCloseTo(2);
    expect(fit.outline * 0.5).toBeCloseTo(0.3);
    expect(12 * 0.5 - fit.side * 0.5).toBeGreaterThan(3);
    // The click target stays at least 16 px on screen at any zoom.
    for (const scale of [0.25, 0.5, 2, 6, 20]) expect(postMarkerSize(scale).hit * scale).toBeGreaterThanOrEqual(16);
  });

  it("draws the visible square and a separate, larger click target in the builder", () => {
    const onPostSelect = vi.fn();
    render(
      <GreenhouseMapCanvas
        map={{ east_west_feet: 300, north_south_feet: 200, phases: [phase] }}
        groupName={() => "Phase 1"}
        rowAppearance={(_g, row) => ({ title: `Phase 1 row ${row.row_number}` })}
        onPostSelect={onPostSelect}
        selectedPost={{ groupId: "g1", index: 0 }}
        ariaLabel="Builder map"
      />
    );
    const map = screen.getByRole("group", { name: "Builder map" });
    const scale = Number(/scale\(([\d.e-]+)\)/.exec(map.querySelector("g[transform]")!.getAttribute("transform")!)![1]);
    const size = postMarkerSize(scale);
    const hit = within(map).getByRole("button", { name: "Post A12 in Phase 1" });
    expect(hit).toHaveClass("gh-map-post-hit");
    const drawn = hit.parentElement!.querySelector(".gh-map-post")!;
    expect(drawn).toHaveAttribute("pointer-events", "none");
    expect(drawn).not.toHaveAttribute("vector-effect");
    expect(Number(drawn.getAttribute("width"))).toBeCloseTo(size.side);
    expect(Number(hit.getAttribute("width"))).toBeCloseTo(size.hit);
    // Same centre.
    const mid = (el: Element) => Number(el.getAttribute("x")) + Number(el.getAttribute("width")) / 2;
    expect(mid(hit)).toBeCloseTo(mid(drawn));
    // Unselected outline scales with the square; the selected one is thicker.
    const other = within(map).getByRole("button", { name: "Post in Phase 1" }).parentElement!.querySelector(".gh-map-post") as SVGElement;
    expect(Number.parseFloat(other.style.strokeWidth)).toBeCloseTo(size.outline);
    expect(Number.parseFloat((drawn as SVGElement).style.strokeWidth)).toBeGreaterThan(size.outline);
    fireEvent.pointerDown(hit, { button: 0, clientX: 1, clientY: 1, pointerId: 1 });
    expect(onPostSelect).toHaveBeenCalledWith("g1", 0);
  });
});
