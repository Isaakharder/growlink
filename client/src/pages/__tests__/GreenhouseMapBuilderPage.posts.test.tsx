import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Map Builder → Add post: click between rows inside a phase to drop a post
// (horizontal rows in Bay A, vertical rows in Bay B), snapped to the Snap
// setting, placing several until Done or Esc. A post can be selected, moved,
// labelled and removed, and is saved with the map relative to its phase, so
// moving the phase carries it along. Rows are never changed by posts.
const apiFetchMock = vi.hoisted(() => vi.fn());
vi.mock("../../lib/api", () => ({ apiFetch: apiFetchMock }));
vi.mock("../../lib/downloadFile", () => ({ downloadBlobFile: () => undefined }));

import { GreenhouseMapBuilderPage } from "../GreenhouseMapBuilderPage";

const BAY_A = "bay-a"; // 4 horizontal rows, 5 ft wide, 3 ft walkways: rows at y 0, 8, 16, 24
const BAY_B = "bay-b"; // 4 vertical rows, 5 ft wide, 4 ft walkways: rows at x 0, 9, 18, 27
const SETUP = {
  groups: [{ id: BAY_A, type: "phase", name: "Bay A" }, { id: BAY_B, type: "phase", name: "Bay B" }],
  rows: [BAY_A, BAY_B].flatMap((g) => [1, 2, 3, 4].map((n) => ({ group_id: g, row_number: n })))
};
const MAP = {
  id: "m",
  name: "Greenhouse",
  east_west_feet: 300,
  north_south_feet: 200,
  source: "builder",
  updated_at: "2026-12-08T10:00:00.000Z",
  phases: [
    {
      group_id: BAY_A, x_feet_from_west: 10, y_feet_from_north: 10, east_west_feet: 100, north_south_feet: 32, sort_order: 1, posts: [],
      rows: [0, 1, 2, 3].map((i) => ({ row_number: i + 1, x_ft: 0, y_ft: i * 8, width_ft: 5, length_ft: 100, orientation: "horizontal" }))
    },
    {
      group_id: BAY_B, x_feet_from_west: 150, y_feet_from_north: 10, east_west_feet: 32, north_south_feet: 60, sort_order: 2, posts: [],
      rows: [0, 1, 2, 3].map((i) => ({ row_number: i + 1, x_ft: i * 9, y_ft: 0, width_ft: 5, length_ft: 60, orientation: "vertical" }))
    }
  ]
};

let saved: any;
let postsAvailable: boolean;
const calls: Array<{ path: string; method: string; body: any }> = [];

beforeEach(() => {
  saved = structuredClone(MAP);
  postsAvailable = true;
  calls.length = 0;
  apiFetchMock.mockImplementation((path: string, options: { method?: string; body?: string } = {}) => {
    const method = options.method ?? "GET";
    const body = options.body ? JSON.parse(options.body) : undefined;
    calls.push({ path, method, body });
    let json: unknown = {};
    if (path === "/api/greenhouse-map" && method === "GET") json = { map: structuredClone(saved), setup: SETUP, posts_available: postsAvailable };
    else if (path === "/api/greenhouse-map" && method === "PUT") {
      // As the server does: posts get ids and come back north to south.
      saved = {
        ...body.map, id: "m", source: "builder", updated_at: "2026-12-08T11:00:00.000Z",
        phases: body.map.phases.map((p: any) => ({
          ...p,
          posts: [...(p.posts ?? [])].sort((a: any, b: any) => a.y_ft - b.y_ft || a.x_ft - b.x_ft).map((t: any, i: number) => ({ id: `${p.group_id}-post-${i}`, x_ft: t.x_ft, y_ft: t.y_ft, label: t.label?.trim() || null }))
        }))
      };
      json = { map: saved };
    }
    return Promise.resolve({ ok: true, status: 200, json: async () => json });
  });
  vi.spyOn(window, "confirm").mockReturnValue(true);
  // jsdom has no SVG geometry: screen pixels map 1:1 to land feet.
  (SVGElement.prototype as any).getScreenCTM = function () {
    return { inverse: () => ({}) };
  };
  (SVGSVGElement.prototype as any).createSVGPoint = function () {
    return { x: 0, y: 0, matrixTransform() { return { x: this.x, y: this.y }; } };
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  delete (SVGElement.prototype as any).getScreenCTM;
  delete (SVGSVGElement.prototype as any).createSVGPoint;
});

const canvas = () => screen.getByRole("group", { name: "Greenhouse map" });
const clickLand = (x: number, y: number) => fireEvent.click(screen.getByTestId("post-place-layer"), { clientX: x, clientY: y });
const postsIn = (body: any, groupId: string) => body.map.phases.find((p: any) => p.group_id === groupId).posts.map((t: any) => [t.x_ft, t.y_ft, t.label]);
const lastPut = () => calls.filter((c) => c.method === "PUT").at(-1)!;
const rowsOf = (body: any) => body.map.phases.map((p: any) => p.rows);
/** A drawn post's centre on the land (its square is 9 ft at this zoom). */
const centre = (el: Element) => [Number(el.getAttribute("x")) + Number(el.getAttribute("width")) / 2, Number(el.getAttribute("y")) + Number(el.getAttribute("height")) / 2];

async function openBuilder() {
  const user = userEvent.setup();
  render(<GreenhouseMapBuilderPage />);
  await screen.findByRole("group", { name: "Greenhouse map" });
  return user;
}

describe("Map Builder → Add post", () => {
  it("places posts between horizontal rows and between vertical rows, snapped, until Done or Esc; saves them relative to their phase; they come back on reload", async () => {
    const user = await openBuilder();
    await user.click(screen.getByRole("button", { name: "Add post" }));
    expect(screen.getByRole("status", { name: "Placing posts" })).toHaveTextContent("snapped to 1 ft");

    // Bay A starts at (10, 10): the walkway between rows 1 and 2 is 5–8 ft into the phase.
    clickLand(60.4, 16.6);
    // Bay B starts at (150, 10): the walkway between rows 2 and 3 is 14–18 ft into the phase.
    clickLand(166.2, 40);
    // Placing stays on: a third post, in Bay A between rows 3 and 4.
    clickLand(35, 31.4);
    // Outside every phase: nothing placed.
    clickLand(5, 5);
    expect(screen.getByRole("status", { name: "" })).toHaveTextContent("Click inside a phase to place a post.");
    expect(screen.getByRole("button", { name: "Done" })).toHaveAttribute("aria-pressed", "true");

    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "Add post" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("post-place-layer")).toBeNull();

    // The last post placed is selected: give it a label.
    const panel = screen.getByRole("group", { name: "Selected post" });
    expect(panel).toHaveTextContent("Post in Bay A");
    await user.type(within(panel).getByLabelText("Label (optional)"), "Post A12");

    await user.click(screen.getByRole("button", { name: "Save map" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Map saved."));
    const put = lastPut();
    expect(postsIn(put.body, BAY_A)).toEqual([[50, 7, null], [25, 21, "Post A12"]]);
    expect(postsIn(put.body, BAY_B)).toEqual([[16, 30, null]]);
    // Posts never change rows.
    expect(rowsOf(put.body)).toEqual(MAP.phases.map((p) => p.rows));

    // Reloaded from the server, the posts are drawn where they were placed.
    const drawn = within(canvas()).getAllByRole("button", { name: /^Post/ });
    expect(drawn.map((el) => el.getAttribute("aria-label"))).toEqual(["Post in Bay A", "Post Post A12 in Bay A", "Post in Bay B"]);
    expect(drawn.map(centre)).toEqual([[60, 17], [35, 31], [166, 40]]);
    expect(within(canvas()).getAllByRole("button", { name: /^Bay [AB] row \d/ })).toHaveLength(8);
  });

  it("Snap off places exactly where clicked; 5 ft snaps to the 5 ft grid of the phase", async () => {
    const user = await openBuilder();
    await user.selectOptions(screen.getByRole("combobox", { name: "Snap" }), "0");
    await user.click(screen.getByRole("button", { name: "Add post" }));
    clickLand(60.4, 16.6);
    await user.selectOptions(screen.getByRole("combobox", { name: "Snap" }), "5");
    clickLand(166.2, 40);
    await user.click(screen.getByRole("button", { name: "Done" }));
    await user.click(screen.getByRole("button", { name: "Save map" }));
    await waitFor(() => expect(lastPut()).toBeTruthy());
    expect(postsIn(lastPut().body, BAY_A)).toEqual([[50.4, 6.6, null]]);
    expect(postsIn(lastPut().body, BAY_B)).toEqual([[15, 30, null]]);
  });

  it("moving a phase carries its posts; the saved positions stay relative to the phase", async () => {
    saved.phases[0].posts = [{ id: "p1", x_ft: 50, y_ft: 6.5, label: "A" }];
    const user = await openBuilder();
    expect(centre(within(canvas()).getByRole("button", { name: "Post A in Bay A" }))).toEqual([60, 16.5]);

    const builder = screen.getByRole("complementary", { name: "Map builder" });
    await user.click(within(builder).getAllByRole("button", { name: "Edit" })[0]);
    fireEvent.change(within(builder).getByLabelText("From west (ft)"), { target: { value: "120" } });
    fireEvent.change(within(builder).getByLabelText("From north (ft)"), { target: { value: "150" } });
    expect(centre(within(canvas()).getByRole("button", { name: "Post A in Bay A" }))).toEqual([170, 156.5]);

    await user.click(screen.getByRole("button", { name: "Save map" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Map saved."));
    const phase = lastPut().body.map.phases.find((p: any) => p.group_id === BAY_A);
    expect([phase.x_feet_from_west, phase.y_feet_from_north]).toEqual([120, 150]);
    expect(postsIn(lastPut().body, BAY_A)).toEqual([[50, 6.5, "A"]]);
    expect(phase.rows).toEqual(MAP.phases[0].rows);
  });

  it("select a post to drag it (snapped, kept inside its phase), type a position, or remove it", async () => {
    saved.phases[1].posts = [{ id: "p1", x_ft: 16, y_ft: 30, label: null }, { id: "p2", x_ft: 16, y_ft: 50, label: "Gate" }];
    const user = await openBuilder();
    const post = within(canvas()).getByRole("button", { name: "Post in Bay B" });
    fireEvent.pointerDown(post, { button: 0, clientX: 166, clientY: 40, pointerId: 1 });
    expect(post).toHaveAttribute("aria-pressed", "true");
    const viewport = document.querySelector(".gh-map-viewport")!;
    fireEvent.pointerMove(viewport, { clientX: 175.6, clientY: 45.2, pointerId: 1 });
    fireEvent.pointerUp(viewport, { pointerId: 1 });
    const panel = screen.getByRole("group", { name: "Selected post" });
    expect(within(panel).getByLabelText("From phase's west edge (ft)")).toHaveValue(26);
    expect(within(panel).getByLabelText("From phase's north edge (ft)")).toHaveValue(35);
    // Dragged past the phase's east edge: it stops at the edge.
    fireEvent.pointerDown(within(canvas()).getByRole("button", { name: "Post in Bay B" }), { button: 0, clientX: 176, clientY: 45, pointerId: 2 });
    fireEvent.pointerMove(viewport, { clientX: 260, clientY: 45, pointerId: 2 });
    fireEvent.pointerUp(viewport, { pointerId: 2 });
    expect(within(panel).getByLabelText("From phase's west edge (ft)")).toHaveValue(32);
    fireEvent.change(within(panel).getByLabelText("From phase's west edge (ft)"), { target: { value: "13.5" } });

    // Remove the other one.
    fireEvent.pointerDown(within(canvas()).getByRole("button", { name: "Post Gate in Bay B" }), { button: 0, clientX: 166, clientY: 60, pointerId: 3 });
    fireEvent.pointerUp(viewport, { pointerId: 3 });
    await user.click(within(screen.getByRole("group", { name: "Selected post" })).getByRole("button", { name: "Remove post" }));
    expect(within(canvas()).queryByRole("button", { name: "Post Gate in Bay B" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Save map" }));
    await waitFor(() => expect(lastPut()).toBeTruthy());
    expect(postsIn(lastPut().body, BAY_B)).toEqual([[13.5, 35, null]]);
    expect(postsIn(lastPut().body, BAY_A)).toEqual([]);
  });

  it("clicking a post selects only the post; clicking a row selects only the row", async () => {
    saved.phases[0].posts = [{ id: "p1", x_ft: 50, y_ft: 6.5, label: null }];
    const user = await openBuilder();
    await user.click(within(canvas()).getByRole("button", { name: /^Bay A row 2/ }));
    expect(screen.getByText("1 row selected")).toBeInTheDocument();
    fireEvent.pointerDown(within(canvas()).getByRole("button", { name: "Post in Bay A" }), { button: 0, clientX: 60, clientY: 16.5, pointerId: 1 });
    expect(screen.queryByText("1 row selected")).toBeNull();
    expect(screen.getByRole("group", { name: "Selected post" })).toBeInTheDocument();
    await user.click(within(canvas()).getByRole("button", { name: /^Bay A row 3/ }));
    expect(screen.queryByRole("group", { name: "Selected post" })).toBeNull();
  });

  it("before migration 0166, Add post is unavailable and says why", async () => {
    postsAvailable = false;
    await openBuilder();
    expect(screen.getByRole("button", { name: "Add post" })).toBeDisabled();
    expect(screen.getByText("Posts can be added once database migration 0166 is applied.")).toBeInTheDocument();
  });
});
