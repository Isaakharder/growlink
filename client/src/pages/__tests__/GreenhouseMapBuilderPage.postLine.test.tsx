import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Map Builder → Place post line: select two rows of one phase (on the map or
// by number), choose a compass direction, count, spacing and start offset,
// see the line previewed with its first and last posts marked, then add it
// to the draft in one step. Cancel leaves nothing; Undo post line takes the
// whole line back off before Save map; a line that won't fit is refused with
// the space available. Single-post placement keeps working.
const apiFetchMock = vi.hoisted(() => vi.fn());
vi.mock("../../lib/api", () => ({ apiFetch: apiFetchMock }));
vi.mock("../../lib/downloadFile", () => ({ downloadBlobFile: () => undefined }));

import { GreenhouseMapBuilderPage } from "../GreenhouseMapBuilderPage";

const BAY_A = "bay-a"; // horizontal rows 20, 22, 24, 26: 5 ft wide, 200 ft long, at y 0, 8, 16, 24
const BAY_B = "bay-b"; // vertical rows 1-4: 5 ft wide, 100 ft long, at x 0, 9, 18, 27
const SETUP = {
  groups: [{ id: BAY_A, type: "phase", name: "Bay A" }, { id: BAY_B, type: "phase", name: "Bay B" }],
  rows: [...[20, 22, 24, 26].map((n) => ({ group_id: BAY_A, row_number: n })), ...[1, 2, 3, 4].map((n) => ({ group_id: BAY_B, row_number: n }))]
};
const MAP = {
  id: "m", name: "Greenhouse", east_west_feet: 400, north_south_feet: 200, source: "builder", updated_at: "2026-12-09T10:00:00.000Z",
  phases: [
    {
      group_id: BAY_A, x_feet_from_west: 10, y_feet_from_north: 10, east_west_feet: 200, north_south_feet: 32, sort_order: 1, posts: [],
      rows: [20, 22, 24, 26].map((n, i) => ({ row_number: n, x_ft: 0, y_ft: i * 8, width_ft: 5, length_ft: 200, orientation: "horizontal" }))
    },
    {
      group_id: BAY_B, x_feet_from_west: 250, y_feet_from_north: 10, east_west_feet: 32, north_south_feet: 100, sort_order: 2, posts: [],
      rows: [1, 2, 3, 4].map((n, i) => ({ row_number: n, x_ft: i * 9, y_ft: 0, width_ft: 5, length_ft: 100, orientation: "vertical" }))
    }
  ]
};

let saved: any;
const calls: Array<{ path: string; method: string; body: any }> = [];
beforeEach(() => {
  saved = structuredClone(MAP);
  calls.length = 0;
  apiFetchMock.mockImplementation((path: string, options: { method?: string; body?: string } = {}) => {
    const method = options.method ?? "GET";
    const body = options.body ? JSON.parse(options.body) : undefined;
    calls.push({ path, method, body });
    let json: unknown = {};
    if (path === "/api/greenhouse-map" && method === "GET") json = { map: structuredClone(saved), setup: SETUP, posts_available: true };
    else if (path === "/api/greenhouse-map" && method === "PUT") {
      // As the server does: posts are stored with an id and without any draft-only fields.
      saved = {
        ...body.map, updated_at: "2026-12-09T11:00:00.000Z",
        phases: body.map.phases.map((p: any) => ({ ...p, posts: (p.posts ?? []).map((t: any, i: number) => ({ id: `${p.group_id}-${i}`, x_ft: t.x_ft, y_ft: t.y_ft, label: t.label ?? null })) }))
      };
      json = { map: saved };
    }
    return Promise.resolve({ ok: true, status: 200, json: async () => json });
  });
  vi.spyOn(window, "confirm").mockReturnValue(true);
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
const form = () => screen.getByRole("form", { name: "Post line" });
const preview = () => within(form()).getByRole("status", { name: "Post line preview" });
const centre = (el: Element) => [Number(el.getAttribute("x")) + Number(el.getAttribute("width")) / 2, Number(el.getAttribute("y")) + Number(el.getAttribute("height")) / 2];
const previewPosts = () => [...document.querySelectorAll("[data-preview-post]")];
const drawnPosts = () => within(canvas()).queryAllByRole("button", { name: /^Post/ });
const postsPut = (groupId: string) => calls.filter((c) => c.method === "PUT").at(-1)!.body.map.phases.find((p: any) => p.group_id === groupId).posts.map((t: any) => [t.x_ft, t.y_ft, t.label]);
async function type(user: ReturnType<typeof userEvent.setup>, label: string, value: string) {
  const input = within(form()).getByLabelText(label);
  await user.clear(input);
  if (value) await user.type(input, value);
}

async function openBuilder() {
  const user = userEvent.setup();
  render(<GreenhouseMapBuilderPage />);
  await screen.findByRole("group", { name: "Greenhouse map" });
  return user;
}

describe("Map Builder → Place post line", () => {
  it("horizontal rows selected on the map: 16 posts 12 ft apart from 6 ft in, West → East, previewed then placed and saved; each post stays editable", async () => {
    const user = await openBuilder();
    await user.click(within(canvas()).getByRole("button", { name: /^Bay A row 20/ }));
    await user.click(within(canvas()).getByRole("button", { name: /^Bay A row 22/ }));
    await user.click(screen.getByRole("button", { name: "Place post line" }));

    expect(within(form()).getByLabelText("Phase")).toHaveDisplayValue("Bay A");
    expect(within(form()).getByLabelText("First row")).toHaveValue(20);
    expect(within(form()).getByLabelText("Second row")).toHaveValue(22);
    const direction = within(form()).getByLabelText("Direction");
    expect(within(direction).getAllByRole("option").map((o) => o.textContent)).toEqual(["West → East", "East → West"]);
    expect(direction).toHaveDisplayValue("West → East");

    await type(user, "Number of posts", "16");
    await type(user, "Spacing (ft)", "12");
    await type(user, "Start offset (ft)", "6");
    expect(preview()).toHaveTextContent("16 posts, 12 ft apart: first (green) 6 ft from the west end, last (red) 186 ft from it. Uses 186 ft of the 200 ft where the rows overlap.");

    // Live preview on the map: 16 squares, the first and last marked, centred in the walkway (y 5-8 → 6.5).
    const shown = previewPosts();
    expect(shown).toHaveLength(16);
    expect(shown[0]).toHaveAttribute("data-preview-post", "first");
    expect(shown[15]).toHaveAttribute("data-preview-post", "last");
    expect(centre(shown[0])).toEqual([16, 16.5]);
    expect(centre(shown[15])).toEqual([196, 16.5]);
    expect(screen.getByText("First")).toBeInTheDocument();
    expect(screen.getByText("Last")).toBeInTheDocument();
    expect(drawnPosts()).toHaveLength(0); // nothing in the draft yet

    await user.click(within(form()).getByRole("button", { name: "Place posts" }));
    expect(screen.queryByRole("form", { name: "Post line" })).toBeNull();
    expect(previewPosts()).toHaveLength(0);
    expect(screen.getByRole("status", { name: "Post line placed" })).toHaveTextContent("16 posts placed between Bay A rows 20 and 22.");
    expect(drawnPosts()).toHaveLength(16);
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(0); // Save map is the final save

    // Any one of them can be selected and edited like a single post.
    fireEvent.pointerDown(drawnPosts()[3], { button: 0, clientX: 52, clientY: 16.5, pointerId: 1 });
    fireEvent.pointerUp(document.querySelector(".gh-map-viewport")!, { pointerId: 1 });
    const panel = screen.getByRole("group", { name: "Selected post" });
    expect(within(panel).getByLabelText("From phase's west edge (ft)")).toHaveValue(42);
    await user.type(within(panel).getByLabelText("Label (optional)"), "P4");

    await user.click(screen.getByRole("button", { name: "Save map" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Map saved."));
    const posts = postsPut(BAY_A);
    expect(posts.map(([x]: number[]) => x)).toEqual(Array.from({ length: 16 }, (_, i) => 6 + i * 12));
    expect(new Set(posts.map(([, y]: number[]) => y))).toEqual(new Set([6.5]));
    expect(posts[3][2]).toBe("P4");
    // Rows are untouched; after saving there's nothing left to undo.
    expect(calls.at(-2)!.body.map.phases[0].rows).toEqual(MAP.phases[0].rows);
    expect(screen.queryByRole("button", { name: "Undo post line" })).toBeNull();
  });

  it("vertical rows by number, South → North; Undo post line takes the whole line back off; Cancel leaves nothing", async () => {
    const user = await openBuilder();
    await user.click(screen.getByRole("button", { name: "Place post line" }));
    await user.selectOptions(within(form()).getByLabelText("Phase"), "Bay B");
    await type(user, "First row", "3");
    await type(user, "Second row", "2");
    const direction = within(form()).getByLabelText("Direction");
    expect(within(direction).getAllByRole("option").map((o) => o.textContent)).toEqual(["North → South", "South → North"]);
    await user.selectOptions(direction, "South → North");
    await type(user, "Number of posts", "4");
    await type(user, "Spacing (ft)", "20");
    await type(user, "Start offset (ft)", "5");
    expect(preview()).toHaveTextContent("4 posts, 20 ft apart: first (green) 5 ft from the south end, last (red) 65 ft from it. Uses 65 ft of the 100 ft");
    // Rows 2 (x 9-14) and 3 (x 18-23): centred at x 16; from the south end (y 100) northward.
    expect(previewPosts().map(centre)).toEqual([95, 75, 55, 35].map((y) => [250 + 16, 10 + y]));

    // Cancel: the preview goes, the draft is unchanged.
    await user.click(within(form()).getByRole("button", { name: "Cancel" }));
    expect(previewPosts()).toHaveLength(0);
    expect(drawnPosts()).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Save map" })).toBeDisabled();

    // Place it for real, add a single post too, then undo only the line.
    await user.click(screen.getByRole("button", { name: "Place post line" }));
    await user.selectOptions(within(form()).getByLabelText("Phase"), "Bay B");
    await type(user, "First row", "2");
    await type(user, "Second row", "3");
    await user.selectOptions(within(form()).getByLabelText("Direction"), "South → North");
    await type(user, "Number of posts", "4");
    await type(user, "Spacing (ft)", "20");
    await type(user, "Start offset (ft)", "5");
    await user.click(within(form()).getByRole("button", { name: "Place posts" }));
    expect(drawnPosts()).toHaveLength(4);

    await user.click(screen.getByRole("button", { name: "Add post" }));
    fireEvent.click(screen.getByTestId("post-place-layer"), { clientX: 60.4, clientY: 16.6 }); // Bay A, between rows 20 and 22
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(drawnPosts()).toHaveLength(5);

    await user.click(screen.getByRole("button", { name: "Undo post line" }));
    expect(drawnPosts()).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent("Post line undone: 4 posts between Bay B rows 2 and 3 taken off the draft.");
    await user.click(screen.getByRole("button", { name: "Save map" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Map saved."));
    expect(postsPut(BAY_B)).toEqual([]);
    expect(postsPut(BAY_A)).toEqual([[50, 7, null]]);
  });

  it("East → West starts from the east end", async () => {
    const user = await openBuilder();
    await user.click(screen.getByRole("button", { name: "Place post line" }));
    await type(user, "First row", "24");
    await type(user, "Second row", "26");
    await user.selectOptions(within(form()).getByLabelText("Direction"), "East → West");
    await type(user, "Number of posts", "3");
    await type(user, "Spacing (ft)", "12.5");
    await type(user, "Start offset (ft)", "0");
    // Rows 24 (y 16-21) and 26 (y 24-29): centred at y 22.5; from x 200 westward.
    expect(previewPosts().map(centre)).toEqual([200, 187.5, 175].map((x) => [10 + x, 10 + 22.5]));
  });

  it("a line that won't fit says how much space there is and places nothing", async () => {
    const user = await openBuilder();
    await user.click(screen.getByRole("button", { name: "Place post line" }));
    await user.selectOptions(within(form()).getByLabelText("Phase"), "Bay B");
    await type(user, "First row", "1");
    await type(user, "Second row", "2");
    await type(user, "Number of posts", "16");
    await type(user, "Spacing (ft)", "12");
    await type(user, "Start offset (ft)", "6");
    expect(preview()).toHaveTextContent(
      "Won't fit: 16 posts 12 ft apart, starting 6 ft from the north end, need 186 ft, but rows 1 and 2 overlap for only 100 ft north-south. At most 8 posts fit at this spacing and offset."
    );
    expect(within(form()).getByRole("button", { name: "Place posts" })).toBeDisabled();
    expect(previewPosts()).toHaveLength(0);
    fireEvent.submit(form());
    expect(drawnPosts()).toHaveLength(0);
  });

  it("Esc cancels the line; rows that aren't both mapped in the phase are explained", async () => {
    const user = await openBuilder();
    await user.click(screen.getByRole("button", { name: "Place post line" }));
    await type(user, "First row", "20");
    await type(user, "Second row", "21");
    await type(user, "Number of posts", "2");
    await type(user, "Spacing (ft)", "10");
    expect(preview()).toHaveTextContent("Row 21 isn't on the map in this phase.");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("form", { name: "Post line" })).toBeNull();
  });
});
