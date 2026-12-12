// A small in-memory Plant Stages API for page tests: answers the same
// routes the server has, applies the same rules (in order, no future
// dates, read-only when tracking is off), and records every request.
import { datesProblem, nextStageFor, type Fixture } from "./plantStagesFixture";

export type Call = { method: string; path: string; body: Record<string, unknown> | null };

export function createPlantStagesApi(fixture: Fixture) {
  const calls: Call[] = [];
  const state = structuredClone(fixture);

  function describe(b: Fixture["batches"][number]) {
    const v = state.varieties.find((x) => x.id === b.variety_id)!;
    const days = (a: string | null, c: string | null) =>
      a && c ? Math.round((Date.parse(c) - Date.parse(a)) / 86_400_000) : null;
    return {
      ...b,
      variety_name: v.name,
      product_code: v.product_code,
      crop_name: v.crop_name,
      tracking: v.track_stages,
      next_stage: nextStageFor(b),
      planting: b.planting_id ? state.plantings.find((p) => p.id === b.planting_id) ?? null : null,
      days_to_emergence: days(b.seeded_on, b.first_emerged_on),
      days_emergence_to_transplant: days(b.first_emerged_on, b.transplanted_on),
      days_seeding_to_greenhouse: days(b.seeded_on, b.placed_in_greenhouse_on)
    };
  }

  const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status });

  async function apiFetch(path: string, options: RequestInit = {}) {
    const method = (options.method ?? "GET").toUpperCase();
    const body = options.body ? (JSON.parse(String(options.body)) as Record<string, unknown>) : null;
    calls.push({ method, path, body });
    const url = new URL(path, "http://test");

    if (url.pathname === "/api/plant-stages/batches" && method === "GET") {
      const season = url.searchParams.get("season");
      const status = url.searchParams.get("status") ?? "all";
      const list = state.batches
        .filter((b) => !season || season === "all" || b.season === Number(season))
        .filter((b) => status === "all" || b.status === status)
        .map(describe);
      return json({ today: state.today, seasons: [...new Set(state.batches.map((b) => b.season))].sort((a, b) => b - a), varieties: state.varieties, batches: list });
    }
    if (url.pathname === "/api/plant-stages/batches" && method === "POST") {
      const v = state.varieties.find((x) => x.id === body?.variety_id)!;
      if (!v.track_stages) return json({ message: `Track plant stages is off for ${v.name}.` }, 409);
      const season = Number(body?.season);
      const used = state.batches.filter((b) => b.variety_id === v.id && b.season === season).length;
      const batch = {
        id: `new-${state.batches.length + 1}`,
        variety_id: v.id,
        planting_id: null,
        season,
        label: (body?.label as string) ?? `Batch ${used + 1}`,
        status: "active" as const,
        notes: null,
        seeded_on: (body?.seeded_on as string | null) ?? null,
        first_emerged_on: null,
        transplanted_on: null,
        placed_in_greenhouse_on: null
      };
      state.batches.push(batch);
      return json(describe(batch), 201);
    }
    const one = url.pathname.match(/^\/api\/plant-stages\/batches\/([^/]+)(\/plantings)?$/);
    if (one) {
      const batch = state.batches.find((b) => b.id === one[1]);
      if (!batch) return json({ message: "Batch not found" }, 404);
      if (one[2]) return json(state.plantings.filter((p) => p.variety_id === batch.variety_id));
      const v = state.varieties.find((x) => x.id === batch.variety_id)!;
      if (!v.track_stages) return json({ message: `Track plant stages is off for ${v.name}.` }, 409);
      if (method === "PATCH") {
        const next = { ...batch, ...body } as typeof batch;
        const problem = datesProblem(next, state.today);
        if (problem) return json({ message: problem }, 400);
        Object.assign(batch, next);
        return json(describe(batch));
      }
      if (method === "DELETE") {
        state.batches.splice(state.batches.indexOf(batch), 1);
        return json(null, 204);
      }
    }
    if (url.pathname === "/api/plant-stages/report") {
      const season = url.searchParams.get("season");
      const rows = state.batches.filter((b) => !season || season === "all" || b.season === Number(season)).map(describe);
      const crops: { product_code: string; crop_name: string; varieties: { variety_id: string; variety_name: string; tracking: boolean; batches: typeof rows }[] }[] = [];
      for (const r of rows) {
        let crop = crops.find((c) => c.product_code === r.product_code);
        if (!crop) crops.push((crop = { product_code: r.product_code, crop_name: r.crop_name, varieties: [] }));
        let variety = crop.varieties.find((x) => x.variety_id === r.variety_id);
        if (!variety) crop.varieties.push((variety = { variety_id: r.variety_id, variety_name: r.variety_name, tracking: r.tracking, batches: [] }));
        variety.batches.push(r);
      }
      return json({ season: season === "all" ? null : Number(season), seasons: [...new Set(state.batches.map((b) => b.season))], crops });
    }
    return json([]);
  }

  return { apiFetch, calls, state };
}
