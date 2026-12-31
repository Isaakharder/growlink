// Mobile Pest Log — mixes beyond the plan, actual amounts, leftovers, rows
// across two tanks, corrections and retries, against an in-memory server
// that follows the same rules as POST /pest/todos/:id/mixes.
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { summarizeMixes, planFromTodo } from "../../lib/pestMixSummary";

const apiFetch = vi.fn();
vi.mock("../../lib/api", () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));
let mockOnline = true;
const enqueue = vi.fn();
vi.mock("../../hooks/useOnlineStatus", () => ({ useOnlineStatus: () => ({ isOnline: mockOnline }) }));
vi.mock("../../services/offlineQueue", () => ({ enqueue: (...a: unknown[]) => enqueue(...a) }));
let mockRole = "owner";
vi.mock("../../contexts/MembershipContext", () => ({ useMembership: () => ({ role: mockRole, permissions: {} }) }));

import { MobilePestLogPage } from "../MobilePestLogPage";

const CHEM = "chem-1";
const PLAN = {
  type: "spray", method: "wanjet", rate_unit: "ml_per_acre", rate_value: 1000,
  total_volume_l: 9300, total_chemical_ml: 4092, tank_volume_l: 600, tank_count: 16,
  chem_per_liter_ml: 0.44, chem_per_full_tank_ml: 264, final_tank_volume_l: 300,
  chem_for_final_tank_ml: 132, is_last_full: false
};

type Mix = Record<string, any>;
let todo: Record<string, any>;
let mixes: Mix[];
let revisions: Mix[];
let posts: Array<Record<string, any>>;
let patches: Array<Record<string, any>>;
let failNextPost: boolean;
let rejectNextPost: boolean;
let failNextComplete: "error" | "lost" | null;
let appliedPosts: Array<Record<string, any>>;
let completeCalls: number;
let records: number;
let deductions: number;

function setup(opts: { rows: number; doneRows?: number; mixesMade?: number; phaseCompleted?: boolean }) {
  const rows = Array.from({ length: opts.rows }, (_, i) => {
    const done = i < (opts.doneRows ?? 0);
    const m = Math.min(Math.floor(i / 2) + 1, opts.mixesMade ?? 1);
    return { rowId: `r${i + 1}`, rowNumber: i + 1, rowLengthM: 50, completed: done, completedAt: done ? "2026-11-27T08:00:00Z" : null, completedByMixNumber: done ? m : null, mixNumbers: done ? [m] : [] };
  });
  todo = {
    id: "todo-1", type: "spray", status: "in_progress", application_date: "2026-11-27", chemical_id: CHEM,
    chemical_snapshot: { id: CHEM, name: "Kontos", rate_unit: "ml_per_acre", rate_value: 1000 },
    target_snapshot: { group_ids: ["g1"], group_names: ["Phase 1"] }, sprayer_snapshot: { name: "Wanjet" }, tank_snapshot: {},
    calculation_snapshot: PLAN, instructions: null, created_at: "2026-11-26T08:00:00Z", completed_at: null,
    progress_snapshot: { phases: [{ phaseId: "g1", phaseName: "Phase 1", completed: opts.phaseCompleted ?? false, completedAt: opts.phaseCompleted ? "2026-11-27T08:00:00Z" : null, rows }] }
  };
  mixes = Array.from({ length: opts.mixesMade ?? 0 }, (_, i) => ({
    id: `m${i + 1}`, client_key: `k${i + 1}`, mix_number: i + 1, status: i + 1 === opts.mixesMade ? "active" : "completed",
    is_extra: i + 1 > 16, planned_water_l: i + 1 === 16 ? 300 : 600, planned_chemicals: [],
    water_l: 600, chemicals: [{ chemical_id: CHEM, name: "Kontos", amount: 264, unit: "ml" }],
    leftover_l: i + 1 === opts.mixesMade ? null : 0, amount_source: "recorded",
    started_at: "2026-11-27T08:00:00Z", ended_at: null, revision: 1
  }));
  revisions = mixes.map((m) => ({ mix_id: m.id, revision: 1, action: "created", before: null, after: { ...m }, reason: null, changed_at: m.started_at }));
  posts = [];
  appliedPosts = [];
  mockRole = "owner";
  mockOnline = true;
  enqueue.mockReset();
  patches = [];
  failNextPost = false;
  rejectNextPost = false;
  failNextComplete = null;
  completeCalls = 0;
  records = 0;
  deductions = 0;
}

const json = (body: unknown, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });

function fakeServer(path: string, init?: { method?: string; body?: string }) {
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(init.body) : null;
  // Copies, as over the network: the page never sees server-side edits it didn't fetch.
  if (path === "/api/pest/todos?status=active") return json(todo.status === "completed" ? [] : [structuredClone(todo)]);
  if (path === "/api/pest/todos?status=completed" && todo.status === "completed") return json([structuredClone(todo)]);
  if (path === "/api/pest/todos?status=completed") return json([]);
  if (path.endsWith("/mixes") && method === "GET") return json({ available: true, mixes, revisions });
  if (path.endsWith("/mixes/applied") && method === "POST") {
    appliedPosts.push(body);
    const m = { id: `m${body.mix_number}`, client_key: body.client_key, mix_number: body.mix_number, status: "completed", is_extra: false,
      planned_water_l: null, planned_chemicals: [], water_l: body.water_l, chemicals: body.chemicals, leftover_l: body.leftover_l,
      amount_source: "recorded", started_at: "2026-11-27T10:00:00Z", ended_at: "2026-11-27T10:00:00Z", revision: 1,
      entry_kind: "applied_record", device_started_at: body.applied_at };
    mixes.push(m);
    return json({ mix: m, created: true, changed: true }, 201);
  }
  if (path.endsWith("/mixes") && method === "POST") {
    posts.push(body);
    if (rejectNextPost) {
      rejectNextPost = false;
      return json({ message: "Leftover can't be more than the tank held." }, 400);
    }
    if (failNextPost) {
      failNextPost = false;
      // The server saved it, but the response never arrived.
      applyMix(body);
      return Promise.reject(new TypeError("Network request failed"));
    }
    return json(applyMix(body), 201);
  }
  if (path.endsWith("/progress")) {
    patches.push(body);
    todo.progress_snapshot = body.progress_snapshot;
    return json({ id: todo.id });
  }
  if (path.endsWith("/complete")) {
    completeCalls++;
    if (failNextComplete === "error") {
      failNextComplete = null;
      return json({ message: "Failed to complete job." }, 500);
    }
    // Same rule as pest_job_complete: one record and one deduction per job;
    // a repeat returns already_completed.
    if (todo.status === "completed") return json({ ok: true, already_completed: true });
    const lost = failNextComplete === "lost";
    failNextComplete = null;
    records++;
    deductions++;
    for (const m of mixes) m.status = "completed";
    const rows = todo.progress_snapshot.phases.flatMap((p: any) => p.rows);
    const summary = summarizeMixes(planFromTodo(todo), mixes.map((m) => ({ ...m, estimated: m.amount_source === "planned_estimate" })) as any, rows, { assumeClosed: true });
    todo.status = "completed";
    // The server saved it, but the response never arrived.
    if (lost) return Promise.reject(new TypeError("Network request failed"));
    return json({ ok: true, todo: { id: todo.id }, mix_summary: summary });
  }
  return json({});
}

function applyMix(b: Record<string, any>) {
  const existing = mixes.find((m) => m.client_key === b.client_key);
  if (existing) {
    const before = { ...existing };
    const changed = before.water_l !== b.water_l || before.chemicals[0]?.amount !== b.chemicals[0]?.amount;
    Object.assign(existing, {
      water_l: b.water_l, chemicals: b.chemicals,
      leftover_l: "leftover_l" in b ? b.leftover_l : existing.leftover_l,
      status: b.status ?? existing.status,
      amount_source: changed || b.confirm ? "recorded" : existing.amount_source,
      revision: existing.revision + 1
    });
    const action = changed ? "corrected" : before.amount_source !== existing.amount_source ? "confirmed" : "leftover";
    revisions.push({ mix_id: existing.id, revision: existing.revision, action, before, after: { ...existing }, reason: b.reason ?? null, changed_at: "2026-11-27T09:00:00Z" });
    return { mix: existing, created: false, changed: true };
  }
  for (const m of mixes) if (m.status === "active") Object.assign(m, { status: "completed", leftover_l: typeof b.previous_leftover_l === "number" ? b.previous_leftover_l : m.leftover_l });
  const m = { id: `m${b.mix_number}`, client_key: b.client_key, mix_number: b.mix_number, status: "active", is_extra: b.mix_number > 16,
    planned_water_l: 600, planned_chemicals: [], water_l: b.water_l, chemicals: b.chemicals, leftover_l: null, amount_source: "recorded",
    started_at: "2026-11-27T09:00:00Z", ended_at: null, revision: 1 };
  mixes.push(m);
  revisions.push({ mix_id: m.id, revision: 1, action: "created", before: null, after: { ...m }, reason: null, changed_at: m.started_at });
  return { mix: m, created: true, changed: true };
}

async function openJob(user: ReturnType<typeof userEvent.setup>) {
  render(<MemoryRouter><MobilePestLogPage /></MemoryRouter>);
  await user.click(await screen.findByRole("button", { name: /Kontos/ }));
  await screen.findByTestId("mix-progress");
}

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockImplementation(fakeServer);
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

describe("Mobile Pest Log mixes", () => {
  it("after all 16 planned mixes, Mix #17 can still be started with actual amounts and the previous tank's leftover", async () => {
    setup({ rows: 40, doneRows: 32, mixesMade: 16 });
    const user = userEvent.setup();
    await openJob(user);
    const card = screen.getByTestId("mix-progress");
    expect(within(card).getByText(/of 16 planned/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Start Mix #17" }));
    const form = screen.getByTestId("mix-form");
    expect(within(form).getByText("Mix #17 — extra mix")).toBeInTheDocument();
    const water = within(form).getByLabelText("Water (L)") as HTMLInputElement;
    expect(water.value).toBe("600");
    expect((within(form).getByLabelText("Kontos (ml)") as HTMLInputElement).value).toBe("264");
    await user.clear(water);
    await user.type(water, "450");
    // The previous tank's leftover must be answered — it is never assumed to be 0.
    await user.click(within(form).getByRole("button", { name: "Save Mix #17" }));
    expect(within(form).getByText(/Enter the leftover \(0 if the tank is empty\), or tick Not known/)).toBeInTheDocument();
    expect(posts).toHaveLength(0);
    await user.type(within(form).getByLabelText(/Left over in Mix #16/), "20");
    await user.click(within(form).getByRole("button", { name: "Save Mix #17" }));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ mix_number: 17, water_l: 450, previous_leftover_l: 20, chemicals: [{ chemical_id: CHEM, amount: 264, unit: "ml" }] });
    // When it was done on the phone, and that it wasn't queued offline (0185).
    expect(posts[0].device_recorded_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(posts[0].recorded_offline).toBe(false);
    expect(await screen.findByText("+1 extra")).toBeInTheDocument();
    expect(screen.getByText("Mix #17")).toBeInTheDocument();
    // The plan baseline was never edited.
    expect(todo.calculation_snapshot).toEqual(PLAN);
  });

  it("a retry after a lost response reuses the same entry (no second mix)", async () => {
    setup({ rows: 4, mixesMade: 1 });
    const user = userEvent.setup();
    await openJob(user);
    await user.click(screen.getByRole("button", { name: "Start Mix #2" }));
    await user.type(screen.getByLabelText(/Left over in Mix #1/), "0");
    failNextPost = true;
    await user.click(screen.getByRole("button", { name: "Save Mix #2" }));
    expect(await screen.findByText(/retrying won't add a second mix/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save Mix #2" }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1].client_key).toBe(posts[0].client_key);
  });

  it("a row finished on the next tank is linked to both", async () => {
    setup({ rows: 4, mixesMade: 1 });
    const user = userEvent.setup();
    await openJob(user);
    await user.click(screen.getByRole("button", { name: "Tank ran out mid-row" }));
    await user.selectOptions(screen.getByLabelText(/Row where Mix #1 ran out/), "r2");
    await user.click(screen.getByRole("button", { name: "Link row and start Mix #2" }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0].progress_snapshot.phases[0].rows[1]).toMatchObject({ completed: false, partial: true, mixNumbers: [1] });

    await user.type(within(screen.getByTestId("mix-form")).getByLabelText(/Left over in Mix #1/), "0");
    await user.click(within(screen.getByTestId("mix-form")).getByRole("button", { name: "Save Mix #2" }));
    await screen.findByText("Mix #2");
    await user.click(screen.getByRole("button", { name: /Row 2/ }));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1].progress_snapshot.phases[0].rows[1]).toMatchObject({ completed: true, mixNumbers: [1, 2], completedByMixNumber: 2 });
    expect(await screen.findByText("Mix #1 → #2 · ½ each (est.)")).toBeInTheDocument();
  });

  it("correcting an entry needs a reason and keeps the original in the history", async () => {
    setup({ rows: 4, mixesMade: 2 });
    const user = userEvent.setup();
    await openJob(user);
    await user.click(screen.getByRole("button", { name: /Previous mixes/ }));
    await user.click(screen.getByRole("button", { name: "Correct Mix #1" }));
    const form = screen.getByTestId("mix-form");
    const water = within(form).getByLabelText("Water (L)");
    await user.clear(water);
    await user.type(water, "560");
    await user.click(within(form).getByRole("button", { name: "Save correction" }));
    expect(within(form).getByText(/Say why/)).toBeInTheDocument();
    expect(posts).toHaveLength(0);
    await user.type(within(form).getByLabelText("Reason for correction"), "Gauge read 560 L");
    await user.click(within(form).getByRole("button", { name: "Save correction" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ client_key: "k1", water_l: 560, reason: "Gauge read 560 L" });
    expect(await screen.findByText("Corrected 1×")).toBeInTheDocument();
    expect(screen.getByText(/water 600 → 560 L/)).toBeInTheDocument();
  });

  it("finishing asks for the last tank's leftover, then shows planned vs actual", async () => {
    setup({ rows: 4, doneRows: 3, mixesMade: 2 });
    const user = userEvent.setup();
    await openJob(user);
    await user.click(screen.getByRole("button", { name: /Row 4/ }));
    const leftover = await screen.findByTestId("leftover-form");
    await user.type(within(leftover).getByLabelText("Leftover (L)"), "100");
    await user.click(within(leftover).getByRole("button", { name: "Save record" }));

    const result = await screen.findByTestId("planned-vs-actual");
    expect(posts.at(-1)).toMatchObject({ client_key: "k2", leftover_l: 100, status: "completed" });
    // 2 × 600 L mixed − 100 L leftover = 1,100 L applied against 9,300 L planned.
    expect(within(result).getByText(/Applied vs plan: −8,200 L \(−88\.2%\) under/)).toBeInTheDocument();
    expect(within(result).getByText(/Mixed vs plan: −8,100 L/)).toBeInTheDocument();
    expect(within(result).getByText("2 mixes made · 16 planned · 100 L left over")).toBeInTheDocument();
  });

  it("a final leftover marked Not known keeps applied unknown instead of reporting it as exact", async () => {
    setup({ rows: 4, doneRows: 3, mixesMade: 2 });
    const user = userEvent.setup();
    await openJob(user);
    await user.click(screen.getByRole("button", { name: /Row 4/ }));
    const leftover = await screen.findByTestId("leftover-form");
    await user.click(within(leftover).getByLabelText("Not known"));
    await user.click(within(leftover).getByRole("button", { name: "Save record" }));

    const result = await screen.findByTestId("planned-vs-actual");
    expect(posts.at(-1)).toMatchObject({ client_key: "k2", leftover_l: null, status: "completed" });
    expect(within(result).getAllByText("Not known")).toHaveLength(2);
    expect(within(result).getByText(/Applied vs plan: not known — leftover not recorded for Mix #2\. At most 1,200 L\./)).toBeInTheDocument();
    expect(within(result).queryByText(/^Applied vs plan: .*(under|over)$/)).toBeNull();
  });

  it("carried-over mixes are labelled planned estimates until confirmed", async () => {
    setup({ rows: 4, doneRows: 2, mixesMade: 2 });
    Object.assign(mixes[0], { amount_source: "planned_estimate", leftover_l: null });
    const user = userEvent.setup();
    await openJob(user);
    expect(within(screen.getByTestId("mix-progress")).getByText(/Mix #1: planned estimates, not confirmed/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Previous mixes/ }));
    expect(screen.getByText("Planned estimate")).toBeInTheDocument();
    expect(document.querySelector(".pest-mix-card--done .pest-mix-unknown")).toHaveTextContent("leftover not recorded");
    await user.click(screen.getByRole("button", { name: "Confirm Mix #1" }));
    const form = screen.getByTestId("mix-form");
    expect(within(form).getByLabelText("Not known")).toBeChecked();
    await user.click(within(form).getByRole("button", { name: "Confirm amounts" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ client_key: "k1", confirm: true, water_l: 600, leftover_l: null });
    await waitFor(() => expect(screen.queryByText("Planned estimate")).toBeNull());
  });
});

// The Pristine job's state: every row checked, the section marked complete,
// and the last tank still open — then the job is closed and reopened.
describe("Finish job / Save record", () => {
  const finishCard = () => screen.getByTestId("finish-job");
  const finishButton = () => within(finishCard()).getByRole("button", { name: "Finish job / Save record" });

  async function reopen(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("button", { name: "← Back" }));
    await user.click(await screen.findByRole("button", { name: /Kontos/ }));
    await screen.findByTestId("mix-progress");
  }

  it("isn't offered while rows remain", async () => {
    setup({ rows: 4, doneRows: 3, mixesMade: 2 });
    await openJob(userEvent.setup());
    expect(screen.queryByTestId("finish-job")).toBeNull();
  });

  it("is visible on a fully checked job after reopening, and asks for the last tank's leftover", async () => {
    setup({ rows: 4, doneRows: 4, mixesMade: 3, phaseCompleted: true });
    const user = userEvent.setup();
    await openJob(user);
    await reopen(user);

    expect(within(finishCard()).getByText("All 4 rows are done")).toBeInTheDocument();
    expect(within(finishCard()).getByText(/Mix #3 is still open/)).toBeInTheDocument();
    await user.click(finishButton());
    const form = within(finishCard()).getByTestId("leftover-form");
    expect(within(form).getByText("Close Mix #3 and save the record")).toBeInTheDocument();
    await user.type(within(form).getByLabelText("Leftover (L)"), "0");
    await user.click(within(form).getByRole("button", { name: "Save record" }));

    expect(await screen.findByTestId("planned-vs-actual")).toBeInTheDocument();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ client_key: "k3", leftover_l: 0, status: "completed" });
    expect(completeCalls).toBe(1);
    expect(records).toBe(1);
    expect(deductions).toBe(1);
  });

  it("a failed save keeps the button with the error; retrying saves once without closing the tank again", async () => {
    setup({ rows: 4, doneRows: 4, mixesMade: 3, phaseCompleted: true });
    const user = userEvent.setup();
    await openJob(user);
    await user.click(finishButton());
    await user.type(within(finishCard()).getByLabelText("Leftover (L)"), "0");
    failNextComplete = "error";
    await user.click(within(finishCard()).getByRole("button", { name: "Save record" }));

    expect(await within(finishCard()).findByRole("alert")).toHaveTextContent("The record wasn't saved: Failed to complete job.");
    expect(records).toBe(0);
    // The tank was closed, so the retry goes straight to saving the record —
    // and the button is still there after reopening the job.
    await reopen(user);
    expect(within(finishCard()).queryByText(/is still open/)).toBeNull();
    await user.click(finishButton());

    expect(await screen.findByTestId("planned-vs-actual")).toBeInTheDocument();
    expect(posts).toHaveLength(1);
    expect(completeCalls).toBe(2);
    expect(records).toBe(1);
    expect(deductions).toBe(1);
  });

  it("a lost response can be retried without a second record or deduction", async () => {
    setup({ rows: 4, doneRows: 4, mixesMade: 3, phaseCompleted: true });
    const user = userEvent.setup();
    await openJob(user);
    await user.click(finishButton());
    await user.type(within(finishCard()).getByLabelText("Leftover (L)"), "0");
    failNextComplete = "lost";
    await user.click(within(finishCard()).getByRole("button", { name: "Save record" }));

    expect(await within(finishCard()).findByRole("alert")).toHaveTextContent(/may not be saved.*can't be saved twice/);
    // The server had saved it: the retry is answered already_completed.
    await user.click(finishButton());
    expect(await screen.findByText(/Spray record saved\./)).toBeInTheDocument();
    expect(completeCalls).toBe(2);
    expect(records).toBe(1);
    expect(deductions).toBe(1);

    // The job has left To Do, so there's nothing left to save twice.
    await waitFor(() => expect(screen.queryByRole("button", { name: /Kontos/ })).toBeNull());
  });

  it("a failed tank close shows its error in the card and keeps the form for a retry", async () => {
    setup({ rows: 4, doneRows: 4, mixesMade: 3, phaseCompleted: true });
    const user = userEvent.setup();
    await openJob(user);
    await user.click(finishButton());
    await user.type(within(finishCard()).getByLabelText("Leftover (L)"), "0");
    rejectNextPost = true;
    await user.click(within(finishCard()).getByRole("button", { name: "Save record" }));

    expect(await within(finishCard()).findByRole("alert")).toHaveTextContent("Mix #3 wasn't closed: Leftover can't be more than the tank held.");
    expect(completeCalls).toBe(0);
    await user.click(within(finishCard()).getByRole("button", { name: "Save record" }));

    expect(await screen.findByTestId("planned-vs-actual")).toBeInTheDocument();
    expect(posts.map((p) => p.client_key)).toEqual(["k3", "k3"]);
    expect(records).toBe(1);
  });

  it("works when the section's 'complete?' prompt was dismissed", async () => {
    setup({ rows: 4, doneRows: 3, mixesMade: 2 });
    vi.mocked(window.confirm).mockReturnValue(false);
    const user = userEvent.setup();
    await openJob(user);
    await user.click(screen.getByRole("button", { name: /Row 4/ }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(todo.progress_snapshot.phases[0].completed).toBe(false);

    vi.mocked(window.confirm).mockReturnValue(true);
    await user.click(finishButton());
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1].progress_snapshot.phases[0].completed).toBe(true);
    await user.type(within(finishCard()).getByLabelText("Leftover (L)"), "0");
    await user.click(within(finishCard()).getByRole("button", { name: "Save record" }));

    expect(await screen.findByTestId("planned-vs-actual")).toBeInTheDocument();
    expect(records).toBe(1);
  });
});

describe("Mobile Pest Log offline tanks (0185)", () => {
  it("a tank started offline is queued with when it was started on the phone and that it was offline", async () => {
    setup({ rows: 4, mixesMade: 1 });
    const user = userEvent.setup();
    await openJob(user);
    // The phone loses its connection; the next render sees it.
    mockOnline = false;
    await user.click(screen.getByRole("button", { name: "Start Mix #2" }));
    await user.type(screen.getByLabelText(/Left over in Mix #1/), "0");
    const before = Date.now();
    await user.click(screen.getByRole("button", { name: "Save Mix #2" }));
    await waitFor(() => expect(enqueue).toHaveBeenCalledTimes(1));
    const queued = enqueue.mock.calls[0][0] as { url: string; body: string };
    expect(queued.url).toBe("/api/pest/todos/todo-1/mixes");
    const body = JSON.parse(queued.body);
    expect(body).toMatchObject({ mix_number: 2, recorded_offline: true });
    expect(new Date(body.device_recorded_at).getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(posts).toHaveLength(0);
  });
});

describe("Mobile Pest Log regulatory hold (0185)", () => {
  it("tells the crew an open job's product can't start new tanks, while work already done can be finished", async () => {
    setup({ rows: 4, mixesMade: 1 });
    todo.chemical_eligibility = { status: "ineligible", allowed: false, reason: "Its registration in CA is suspended.", country: "CA" };
    const user = userEvent.setup();
    await openJob(user);
    const hold = screen.getByRole("alert");
    expect(hold).toHaveTextContent("On hold: no new tanks");
    expect(hold).toHaveTextContent("Its registration in CA is suspended.");
    expect(hold).toHaveTextContent(/Close the tank in use and record its leftover, then complete or cancel the job/);
    // No new tank is offered; the tank in use can still be corrected.
    expect(screen.queryByRole("button", { name: /Start Mix/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tank ran out mid-row" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Correct Mix #1" })).toBeInTheDocument();
  });

  it("an owner records a tank applied before the hold, with when it was applied and why; it is saved finished", async () => {
    setup({ rows: 4, mixesMade: 1 });
    mixes[0].status = "completed";
    todo.chemical_eligibility = { status: "ineligible", allowed: false, reason: "Its registration in CA is suspended.", country: "CA" };
    const user = userEvent.setup();
    await openJob(user);
    expect(screen.getByRole("alert")).toHaveTextContent(/can be recorded below/);
    await user.click(screen.getByRole("button", { name: "Record a tank applied before the hold" }));
    const form = screen.getByTestId("applied-tank-form");
    await user.type(within(form).getByLabelText(/Left over/), "0");
    await user.click(within(form).getByRole("button", { name: "Save Mix #2" }));
    expect(within(form).getByText(/Say why this tank is being recorded now/)).toBeInTheDocument();
    expect(appliedPosts).toHaveLength(0);
    await user.type(within(form).getByLabelText(/Why it's recorded now/), "Phone was offline, applied at 8:00");
    await user.click(within(form).getByRole("button", { name: "Save Mix #2" }));
    await waitFor(() => expect(appliedPosts).toHaveLength(1));
    expect(appliedPosts[0]).toMatchObject({ mix_number: 2, leftover_l: 0, reason: "Phone was offline, applied at 8:00", chemicals: [{ chemical_id: CHEM, unit: "ml" }] });
    expect(appliedPosts[0].applied_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(posts).toHaveLength(0);
    await waitFor(() => expect(screen.queryByTestId("applied-tank-form")).not.toBeInTheDocument());
  });

  it("a crew member on a held job is told to ask an owner or admin, and isn't offered the form", async () => {
    setup({ rows: 4, mixesMade: 1 });
    mixes[0].status = "completed";
    mockRole = "member";
    todo.chemical_eligibility = { status: "ineligible", allowed: false, reason: "Its registration in CA is suspended.", country: "CA" };
    const user = userEvent.setup();
    await openJob(user);
    expect(screen.getByRole("alert")).toHaveTextContent(/ask an owner or admin to record it/);
    expect(screen.queryByRole("button", { name: "Record a tank applied before the hold" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Start Mix/ })).not.toBeInTheDocument();
  });

  it("shows no hold for an allowed product", async () => {
    setup({ rows: 4, mixesMade: 1 });
    todo.chemical_eligibility = { status: "eligible", allowed: true, reason: null, country: "CA" };
    const user = userEvent.setup();
    await openJob(user);
    expect(screen.queryByText("On hold: no new tanks")).not.toBeInTheDocument();
  });
});
