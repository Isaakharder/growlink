import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "../lib/api";
import {
  type RateUnit,
  type TargetVolumeUnit,
  LIQUID_RATE_OPTIONS,
  DRY_RATE_OPTIONS,
  TARGET_VOLUME_UNIT_OPTIONS,
  IMPERIAL_GALLON_TO_L,
  M2_TO_FT2,
  M2_TO_HECTARES,
  M2_TO_ACRES,
  roundTo,
  isDryChemical,
  computeChemicalMl,
  computeChemicalNeeded,
  computeSprayVolumeLPerAcre,
  convertTargetVolumeToLPerAcre,
  computeMixPlan
} from "../utils/pestChemicalCalc";

type SetupGroup = {
  id: string;
  type: string;
  name: string;
  status: string;
};

type SetupRow = {
  id: string;
  group_id: string;
  row_number?: number;
  width_meters: number | null;
  length_meters: number | null;
};

type FeedValve = { id: string; name: string; };
type RowValveLink = { id: string; valve_id: string; row_id: string; };

type SprayerTank = { id: string; name: string; volume_liters: number };

type Sprayer = {
  id: string;
  name: string;
  nozzle_count: number;
  nozzle_volume_l_per_min: number;
  nozzle_psi: number;
  speed_m_per_min: number | null;
  min_speed_m_per_min: number | null;
  max_speed_m_per_min: number | null;
  speed_step_m_per_min: number | null;
  has_tank: boolean;
  tank_volume_liters: number | null;
  tank_id: string | null;
  tank: SprayerTank | null;
};

type Tank = {
  id: string;
  name: string;
  volume_liters: number;
  active: boolean;
};

type SprayMethod = "wanjet" | "bogaerts";

type BogaertsRobot = {
  id: string;
  name: string;
  tank_volume_liters: number;
  active: boolean;
};

type BogaertsNozzleType = {
  id: string;
  name: string;
  color: string | null;
  spray_tip_code: string | null;
  active: boolean;
};

type BatchSizePreset = "1000" | "600" | "300" | "custom";

type CalibrationPoint = {
  psi: number;
  avg_ml_per_min: number;
};

type ChemicalType = "fungicide" | "insecticide" | "herbicide" | "pesticide";

type Chemical = {
  id: string;
  name: string;
  active: boolean;
  inventory_qty: number;
  inventory_unit: string;
  pest_target: string;
  notes: string | null;
  rei?: string | null;
  phi: string | null;
  chemical_group: string | null;
  chemical_type: ChemicalType | null;
  active_ingredients: string | null;
  registration_number: string | null;
  label_pdf_path: string | null;
};

type ApplicationType = "drench" | "spray";

const PSI_OPTIONS: number[] = [];
for (let p = 40; p <= 1000; p += 5) PSI_OPTIONS.push(p);

function formatHoursMinutes(hours: number): string {
  const totalMinutes = Math.round(hours * 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h > 0 && m > 0) return `${h} hr ${m} min`;
  if (h > 0) return `${h} hr`;
  return `${m} min`;
}

function rowAreaM2(row: SetupRow): number {
  return (row.width_meters ?? 0) * (row.length_meters ?? 0);
}

function interpolateFlowPerNozzle(psi: number, points: CalibrationPoint[]): number | null {
  if (points.length === 0) return null;
  const sorted = [...points].sort((a, b) => a.psi - b.psi);
  if (psi <= sorted[0].psi) return sorted[0].avg_ml_per_min / 1000;
  if (psi >= sorted[sorted.length - 1].psi) return sorted[sorted.length - 1].avg_ml_per_min / 1000;
  const exact = sorted.find((p) => p.psi === psi);
  if (exact) return exact.avg_ml_per_min / 1000;
  const lower = sorted.filter((p) => p.psi < psi).pop()!;
  const upper = sorted.find((p) => p.psi > psi)!;
  const t = (psi - lower.psi) / (upper.psi - lower.psi);
  return (lower.avg_ml_per_min + t * (upper.avg_ml_per_min - lower.avg_ml_per_min)) / 1000;
}

// ── Planned Jobs types ────────────────────────────────────────────────────────

type TodoChemSnap  = { name?: string; rate_value?: number | null; rate_unit?: string | null };
type TodoTargetSnap = { target_mode?: string; valve_names?: string[]; group_names?: string[]; total_m2?: number | null };
type TodoCalcSnap  = { total_chemical_ml?: number | null; rate_unit?: string | null };
type TodoProgSnap  = {
  type?: string;
  phases?: Array<{ completed: boolean }>;
  valves?: Array<{ completed: boolean }>;
};

type PestTodo = {
  id: string;
  type: "spray" | "drench";
  status: "pending" | "in_progress";
  application_date: string | null;
  chemical_snapshot: TodoChemSnap;
  target_snapshot: TodoTargetSnap;
  calculation_snapshot: TodoCalcSnap;
  progress_snapshot: TodoProgSnap;
  created_at: string;
};

// ── Planned Jobs helpers ───────────────────────────────────────────────────────

function todoProgressSummary(prog: TodoProgSnap | null): string {
  if (!prog) return "—";
  if (prog.type === "valve_drench" && Array.isArray(prog.valves) && prog.valves.length > 0) {
    const done = prog.valves.filter((v) => v.completed).length;
    return `${done}/${prog.valves.length} valves`;
  }
  if (Array.isArray(prog.phases) && prog.phases.length > 0) {
    const done = prog.phases.filter((p) => p.completed).length;
    return `${done}/${prog.phases.length} phases`;
  }
  return "—";
}

function todoTargetSummary(target: TodoTargetSnap | null): string {
  if (!target) return "—";
  if (target.target_mode === "valve" && Array.isArray(target.valve_names) && target.valve_names.length > 0) {
    const names = target.valve_names;
    return names.length <= 3 ? names.join(", ") : `${names.length} valves`;
  }
  if (Array.isArray(target.group_names) && target.group_names.length > 0) {
    const names = target.group_names;
    return names.length <= 3 ? names.join(", ") : `${names.length} groups`;
  }
  if (target.total_m2 != null) return `${target.total_m2.toFixed(1)} m²`;
  return "—";
}

function todoChemQuantity(calc: TodoCalcSnap | null): string {
  if (!calc) return "—";
  const raw = calc.total_chemical_ml;
  if (raw == null || !Number.isFinite(raw)) return "—";
  const ru = calc.rate_unit ?? "";
  const dry = ru.startsWith("g_") || ru.startsWith("kg_");
  if (dry) return raw >= 1000 ? `${(raw / 1000).toFixed(2)} kg` : `${Math.round(raw)} g`;
  return raw >= 1000 ? `${(raw / 1000).toFixed(2)} L` : `${raw.toFixed(1)} ml`;
}

function formatTodoDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  } catch {
    return iso;
  }
}

export function PestPlannerPage() {
  const [groups, setGroups] = useState<SetupGroup[]>([]);
  const [rows, setRows] = useState<SetupRow[]>([]);
  const [sprayers, setSprayers] = useState<Sprayer[]>([]);
  const [tanks, setTanks] = useState<Tank[]>([]);
  const [chemicals, setChemicals] = useState<Chemical[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // ── Tab state
  type PlannerTab = "create" | "planned";
  // ?tab=planned&job=<id> (from a Dashboard reminder) opens Planned Jobs with that job highlighted.
  // Read once at mount from the URL (works with or without a router around the page).
  const [{ focusJobId, openPlanned }] = useState(() => {
    const params = new URLSearchParams(typeof window === "undefined" ? "" : window.location.search);
    const job = params.get("job");
    return { focusJobId: job, openPlanned: params.get("tab") === "planned" || Boolean(job) };
  });
  const [activeTab, setActiveTab] = useState<PlannerTab>(openPlanned ? "planned" : "create");
  // Focus the job's row once, whenever it actually mounts (the jobs table can
  // appear after the page's own loading state, so an effect could miss it).
  const focusedJobOnceRef = useRef(false);
  const focusJobRow = useCallback((row: HTMLTableRowElement | null) => {
    if (!row || focusedJobOnceRef.current) return;
    focusedJobOnceRef.current = true;
    row.scrollIntoView?.({ block: "center" });
    row.focus({ preventScroll: true });
  }, []);

  // ── Planned application date (defaults to today in local time)
  const [applicationDate, setApplicationDate] = useState<string>(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  });

  // ── Planned Jobs state
  const [todos, setTodos]           = useState<PestTodo[]>([]);
  const [todosLoading, setTLdg]     = useState(false);
  const [todosError, setTErr]       = useState<string | null>(null);
  const todosFetchedRef             = useRef(false);

  const loadTodos = useCallback(async () => {
    setTLdg(true);
    setTErr(null);
    try {
      const res = await apiFetch("/api/pest/todos?status=active");
      if (!res.ok) throw new Error(`Failed to load jobs (${res.status})`);
      setTodos((await res.json()) as PestTodo[]);
    } catch (err) {
      setTErr(err instanceof Error ? err.message : "Failed to load jobs");
    } finally {
      setTLdg(false);
    }
  }, []);

  // Fetch once when the Planned Jobs tab is first opened
  useEffect(() => {
    if (activeTab !== "planned" || todosFetchedRef.current) return;
    todosFetchedRef.current = true;
    void loadTodos();
  }, [activeTab, loadTodos]);

  // ── Target area selection
  const [targetMode, setTargetMode] = useState<"phase" | "valve">("phase");
  const [selectedGroupIds, setSelectedGroupIds] = useState<string[]>([]);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const [feedValves, setFeedValves] = useState<FeedValve[]>([]);
  const [rowValves, setRowValves] = useState<RowValveLink[]>([]);
  const [selectedValveIds, setSelectedValveIds] = useState<string[]>([]);

  // ── Application details
  const [applicationType, setApplicationType] = useState<ApplicationType | "">("");
  const [rateValue, setRateValue] = useState("");
  const [rateUnit, setRateUnit] = useState<RateUnit>("ml_per_acre");

  // ── Sprayer
  const [sprayerId, setSprayerId] = useState("");
  const [nozzlesOpen, setNozzlesOpen] = useState("");
  const [spraySpeed, setSpraySpeed] = useState("");
  const [selectedPsi, setSelectedPsi] = useState("");
  const [sprayerCalibrations, setSprayerCalibrations] = useState<Record<string, CalibrationPoint[]>>({});

  // ── Sprayer / Method + Bogaerts Qii-Jet
  const [sprayMethod, setSprayMethod] = useState<SprayMethod>("wanjet");
  const [bogaertsRobots, setBogaertsRobots] = useState<BogaertsRobot[]>([]);
  const [bogaertsNozzleTypes, setBogaertsNozzleTypes] = useState<BogaertsNozzleType[]>([]);
  const [targetVolumeValue, setTargetVolumeValue] = useState("");
  const [targetVolumeUnit, setTargetVolumeUnit] = useState<TargetVolumeUnit>("L_per_acre");
  const [activeNozzles, setActiveNozzles] = useState("");
  const [nozzleTypeId, setNozzleTypeId] = useState("");
  const [pressurePsi, setPressurePsi] = useState("");
  const [mixingMethod, setMixingMethod] = useState<"tote" | "robot">("tote");
  const [batchSizePreset, setBatchSizePreset] = useState<BatchSizePreset>("600");
  const [customBatchSizeL, setCustomBatchSizeL] = useState("");
  const [selectedRobotIds, setSelectedRobotIds] = useState<string[]>([]);

  // ── Chemical
  const [chemicalId, setChemicalId] = useState("");
  const [labelLoading, setLabelLoading] = useState(false);

  // ── Save as To Do
  const [instructions, setInstructions] = useState("");
  const [todoSaving, setTodoSaving] = useState(false);
  const [todoSavedMessage, setTodoSavedMessage] = useState("");

  useEffect(() => {
    async function load() {
      setLoading(true);
      setError(null);

      try {
        const [setupRes, sprayersRes, tanksRes, chemicalsRes, calsRes, bogaertsRobotsRes, bogaertsNozzleTypesRes] = await Promise.all([
          apiFetch("/api/greenhouse-setup"),
          apiFetch("/api/pest/sprayers"),
          apiFetch("/api/pest/tanks"),
          apiFetch("/api/pest/chemicals"),
          apiFetch("/api/pest/calibrations"),
          apiFetch("/api/pest/bogaerts/robots"),
          apiFetch("/api/pest/bogaerts/nozzle-types")
        ]);

        if (!setupRes.ok || !sprayersRes.ok || !tanksRes.ok || !chemicalsRes.ok) {
          throw new Error("Failed to load planner data");
        }

        const setupData = (await setupRes.json()) as {
          groups: SetupGroup[];
          rows: SetupRow[];
          rowValves?: RowValveLink[];
        };
        const sprayersData = (await sprayersRes.json()) as Sprayer[];
        const tanksData = (await tanksRes.json()) as Tank[];
        const chemicalsData = (await chemicalsRes.json()) as Chemical[];

        setGroups(setupData.groups ?? []);
        setRows(setupData.rows ?? []);
        setRowValves(setupData.rowValves ?? []);
        setSprayers(sprayersData);
        setTanks(tanksData);
        setChemicals(chemicalsData);

        if (calsRes.ok) {
          const calsData = (await calsRes.json()) as Array<{
            sprayer_id: string;
            psi: number;
            avg_ml_per_min: number;
          }>;
          const bySprayerId: Record<string, CalibrationPoint[]> = {};
          for (const row of calsData) {
            if (!bySprayerId[row.sprayer_id]) bySprayerId[row.sprayer_id] = [];
            bySprayerId[row.sprayer_id].push({ psi: row.psi, avg_ml_per_min: row.avg_ml_per_min });
          }
          setSprayerCalibrations(bySprayerId);
        }

        // Non-fatal: an org that hasn't set up Bogaerts equipment yet should
        // still get a working (empty) Bogaerts method, not a broken planner.
        if (bogaertsRobotsRes.ok) {
          setBogaertsRobots((await bogaertsRobotsRes.json()) as BogaertsRobot[]);
        }
        if (bogaertsNozzleTypesRes.ok) {
          setBogaertsNozzleTypes((await bogaertsNozzleTypesRes.json()) as BogaertsNozzleType[]);
        }
      } catch (loadError) {
        setError(
          loadError instanceof Error ? loadError.message : "Failed to load planner data"
        );
      } finally {
        setLoading(false);
      }
    }

    void load();
  }, []);

  useEffect(() => {
    async function loadValves() {
      try {
        const res = await apiFetch("/api/irrigation-setup");
        if (!res.ok) return;
        const data = (await res.json()) as { feedValves: FeedValve[] };
        setFeedValves(data.feedValves ?? []);
      } catch {
        // supplemental — silently ignore
      }
    }
    void loadValves();
  }, []);

  // ── Group selection ────────────────────────────────────────────────────────

  const selectedGroupIdsSet = useMemo(
    () => new Set(selectedGroupIds),
    [selectedGroupIds]
  );

  const allSelected = groups.length > 0 && selectedGroupIds.length === groups.length;
  const someSelected =
    selectedGroupIds.length > 0 && selectedGroupIds.length < groups.length;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someSelected;
    }
  }, [someSelected]);

  function toggleGroup(id: string) {
    setSelectedGroupIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return Array.from(next);
    });
  }

  function toggleAll() {
    if (allSelected) {
      setSelectedGroupIds([]);
    } else {
      setSelectedGroupIds(groups.map((g) => g.id));
    }
  }

  // ── Area derivations ───────────────────────────────────────────────────────

  const rowsByGroupId = useMemo(() => {
    const map: Record<string, SetupRow[]> = {};
    for (const row of rows) {
      if (!map[row.group_id]) map[row.group_id] = [];
      map[row.group_id].push(row);
    }
    return map;
  }, [rows]);

  const rowById = useMemo(() => {
    const map: Record<string, SetupRow> = {};
    for (const row of rows) map[row.id] = row;
    return map;
  }, [rows]);

  const areaByGroupId = useMemo(() => {
    const result: Record<string, number> = {};
    for (const id of selectedGroupIds) {
      const groupRows = rowsByGroupId[id] ?? [];
      result[id] = groupRows.reduce((sum, r) => sum + rowAreaM2(r), 0);
    }
    return result;
  }, [selectedGroupIds, rowsByGroupId]);

  // Rows linked to the currently selected valves (valve mode).
  const valveTargetRows = useMemo(() => {
    if (targetMode !== "valve" || selectedValveIds.length === 0) return [];
    const valveSet = new Set(selectedValveIds);
    return rowValves
      .filter((rv) => valveSet.has(rv.valve_id))
      .map((rv) => rowById[rv.row_id])
      .filter((r): r is SetupRow => r !== undefined);
  }, [targetMode, selectedValveIds, rowValves, rowById]);

  const totalM2 = useMemo(() => {
    if (targetMode === "valve") {
      return valveTargetRows.reduce((sum, r) => sum + rowAreaM2(r), 0);
    }
    return Object.values(areaByGroupId).reduce((sum, a) => sum + a, 0);
  }, [targetMode, valveTargetRows, areaByGroupId]);

  // Sum of length_meters across every row in every selected group/valve.
  // This is the actual linear distance the sprayer travels.
  const totalRowLengthMeters = useMemo(() => {
    if (targetMode === "valve") {
      return valveTargetRows.reduce((sum, r) => sum + (r.length_meters ?? 0), 0);
    }
    let total = 0;
    for (const id of selectedGroupIds) {
      for (const row of rowsByGroupId[id] ?? []) {
        total += row.length_meters ?? 0;
      }
    }
    return total;
  }, [targetMode, valveTargetRows, selectedGroupIds, rowsByGroupId]);

  const groupsWithNoDimensions = useMemo(
    () =>
      selectedGroupIds
        .map((id) => groups.find((g) => g.id === id))
        .filter((g): g is SetupGroup => g !== undefined && areaByGroupId[g.id] === 0),
    [selectedGroupIds, groups, areaByGroupId]
  );

  const selectedGroupNames = useMemo(
    () =>
      selectedGroupIds
        .map((id) => groups.find((g) => g.id === id)?.name ?? "")
        .filter(Boolean),
    [selectedGroupIds, groups]
  );

  const selectedValveNames = useMemo(
    () =>
      selectedValveIds
        .map((id) => feedValves.find((v) => v.id === id)?.name ?? "")
        .filter(Boolean),
    [selectedValveIds, feedValves]
  );

  // ── Valve selection ────────────────────────────────────────────────────────

  const selectAllValvesRef = useRef<HTMLInputElement>(null);

  const valveIdsWithRows = useMemo(
    () => new Set(rowValves.map((rv) => rv.valve_id)),
    [rowValves]
  );

  const allValvesSelected = feedValves.length > 0 && selectedValveIds.length === feedValves.length;
  const someValvesSelected = selectedValveIds.length > 0 && selectedValveIds.length < feedValves.length;

  useEffect(() => {
    if (selectAllValvesRef.current) {
      selectAllValvesRef.current.indeterminate = someValvesSelected;
    }
  }, [someValvesSelected]);

  function toggleValve(id: string) {
    setSelectedValveIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return Array.from(next);
    });
  }

  function toggleAllValves() {
    if (allValvesSelected) setSelectedValveIds([]);
    else setSelectedValveIds(feedValves.map((v) => v.id));
  }

  // ── Application rate calculation ───────────────────────────────────────────

  const chemicalNeededResult = useMemo(
    () => computeChemicalNeeded(totalM2, Number(rateValue), rateUnit),
    [rateValue, rateUnit, totalM2]
  );

  const perValveBreakdown = useMemo(() => {
    if (targetMode !== "valve" || selectedValveIds.length === 0) return [];
    if (!chemicalNeededResult) return [];
    const rate = Number(rateValue);
    if (!Number.isFinite(rate) || rate <= 0) return [];

    return selectedValveIds.map((valveId) => {
      const valve = feedValves.find((v) => v.id === valveId);
      const valveName = valve?.name ?? "Unknown";
      const linkedLinks = rowValves.filter((rv) => rv.valve_id === valveId);
      const valveRows = linkedLinks
        .map((rv) => rowById[rv.row_id])
        .filter((r): r is SetupRow => r !== undefined);

      if (valveRows.length === 0) {
        return { valveId, valveName, hasRows: false, m2: 0, ml: 0 };
      }
      const m2 = valveRows.reduce((sum, r) => sum + rowAreaM2(r), 0);
      const ml = computeChemicalMl(m2, rate, rateUnit);
      return { valveId, valveName, hasRows: true, m2, ml };
    });
  }, [targetMode, selectedValveIds, feedValves, rowValves, rowById, rateValue, rateUnit, chemicalNeededResult]);

  // ── Sprayer derivations ────────────────────────────────────────────────────

  const selectedSprayer = useMemo(
    () => sprayers.find((s) => s.id === sprayerId) ?? null,
    [sprayers, sprayerId]
  );

  // Generate speed options from the sprayer's min/max/step range.
  // Falls back to the legacy single speed_m_per_min for old records.
  const speedOptions = useMemo<number[]>(() => {
    if (!selectedSprayer) return [];
    const { min_speed_m_per_min: min, max_speed_m_per_min: max, speed_step_m_per_min: step, speed_m_per_min: legacy } = selectedSprayer;
    if (min != null && max != null && min < max) {
      const inc = step != null && step > 0 ? step : 1;
      const opts: number[] = [];
      for (let v = min; v <= max + 1e-9; v += inc) {
        opts.push(Math.round(v * 1000) / 1000);
      }
      return opts;
    }
    if (legacy != null && legacy > 0) return [legacy];
    return [];
  }, [selectedSprayer]);

  // Effective tank volume: built-in on sprayer, or a linked standalone tank.
  const effectiveTankVolume = useMemo<number | null>(() => {
    if (!selectedSprayer) return null;
    if (selectedSprayer.has_tank && selectedSprayer.tank_volume_liters != null) {
      return selectedSprayer.tank_volume_liters;
    }
    // prefer the joined tank object returned by the API; fall back to tanks list
    const linkedTank = selectedSprayer.tank ?? tanks.find((t) => t.id === selectedSprayer.tank_id);
    return linkedTank?.volume_liters ?? null;
  }, [selectedSprayer, tanks]);

  const effectiveTankName = useMemo<string | null>(() => {
    if (!selectedSprayer) return null;
    if (selectedSprayer.has_tank) return "Built-in tank";
    const linkedTank = selectedSprayer.tank ?? tanks.find((t) => t.id === selectedSprayer.tank_id);
    return linkedTank?.name ?? null;
  }, [selectedSprayer, tanks]);

  const nozzlesOpenNum = useMemo(() => {
    const n = Number(nozzlesOpen);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 0;
  }, [nozzlesOpen]);

  const nozzlesOpenError = useMemo(() => {
    if (!selectedSprayer || !nozzlesOpen) return null;
    const n = Number(nozzlesOpen);
    if (!Number.isInteger(n) || n < 1) return "Nozzles open must be 1 or greater.";
    if (n > selectedSprayer.nozzle_count)
      return `Cannot exceed sprayer nozzle count (${selectedSprayer.nozzle_count}).`;
    return null;
  }, [nozzlesOpen, selectedSprayer]);

  // Spray run calculations — only valid when sprayer + nozzles are set
  // and row lengths are known. Returns null when any input is missing/invalid.
  const sprayCalc = useMemo(() => {
    if (!selectedSprayer || nozzlesOpenNum < 1 || nozzlesOpenError) return null;
    if (totalRowLengthMeters <= 0) return null;

    const speed = Number(spraySpeed);
    if (!Number.isFinite(speed) || speed <= 0) return null;

    const psiNum = Number(selectedPsi);
    const calibPoints = sprayerCalibrations[selectedSprayer.id] ?? [];
    const calibFlow =
      Number.isFinite(psiNum) && psiNum > 0
        ? interpolateFlowPerNozzle(psiNum, calibPoints)
        : null;

    const flowPerNozzle = calibFlow ?? selectedSprayer.nozzle_volume_l_per_min;
    const usingCalibration = calibFlow !== null;

    const sortedCalib = [...calibPoints].sort((a, b) => a.psi - b.psi);
    const psiOutOfRange =
      usingCalibration &&
      sortedCalib.length > 0 &&
      (psiNum < sortedCalib[0].psi || psiNum > sortedCalib[sortedCalib.length - 1].psi);

    const sprayTimeMinutes = totalRowLengthMeters / speed;
    const totalFlowLPerMin = flowPerNozzle * nozzlesOpenNum;
    const totalVolumeL = sprayTimeMinutes * totalFlowLPerMin;

    return {
      sprayTimeMinutes,
      sprayTimeHours: sprayTimeMinutes / 60,
      totalFlowLPerMin,
      totalVolumeL,
      flowPerNozzle,
      usingCalibration,
      psiOutOfRange
    };
  }, [selectedSprayer, nozzlesOpenNum, nozzlesOpenError, totalRowLengthMeters, spraySpeed, selectedPsi, sprayerCalibrations]);

  const tankCalc = useMemo(() => {
    if (!sprayCalc || !effectiveTankVolume || !chemicalNeededResult) return null;
    const plan = computeMixPlan(sprayCalc.totalVolumeL, chemicalNeededResult.ml, effectiveTankVolume);
    if (!plan) return null;

    return {
      tankCount: plan.totalBatchCount,
      chemPerLiterMl: plan.chemPerLiterMl,
      chemPerFullTankMl: plan.chemPerFullBatchMl,
      finalTankVolumeL: plan.finalBatchVolumeL,
      chemForFinalTankMl: plan.chemForFinalBatchMl,
      isLastFull: plan.isLastFull
    };
  }, [sprayCalc, effectiveTankVolume, chemicalNeededResult]);

  // ── Bogaerts Qii-Jet derivations ────────────────────────────────────────────

  const selectedNozzleType = useMemo(
    () => bogaertsNozzleTypes.find((n) => n.id === nozzleTypeId) ?? null,
    [bogaertsNozzleTypes, nozzleTypeId]
  );

  const activeNozzlesNum = useMemo(() => {
    const n = Number(activeNozzles);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 0;
  }, [activeNozzles]);

  // Target Spray Volume can be entered as L/acre or imp gal/acre — confirmed
  // directly from the physical Qii-Jet display, see IMPERIAL_GALLON_TO_L.
  // Normalize to L/acre once here so every downstream calc only reasons in liters.
  const targetVolumeLPerAcre = useMemo(() => {
    const raw = Number(targetVolumeValue);
    if (!Number.isFinite(raw) || raw <= 0) return null;
    return convertTargetVolumeToLPerAcre(raw, targetVolumeUnit);
  }, [targetVolumeValue, targetVolumeUnit]);

  // SPRAY VOLUME — independent of the product rate; area x target L/acre only.
  // The Qii-Jet robot is calibrated in acres, so this must always be
  // (area in acres) x (L/acre) — never a hectare-based step.
  const totalSolutionL = useMemo(
    () => (targetVolumeLPerAcre != null ? computeSprayVolumeLPerAcre(totalM2, targetVolumeLPerAcre) : null),
    [totalM2, targetVolumeLPerAcre]
  );

  const resolvedBatchSizeL = useMemo(() => {
    if (batchSizePreset === "custom") {
      const n = Number(customBatchSizeL);
      return Number.isFinite(n) && n > 0 ? n : 0;
    }
    return Number(batchSizePreset);
  }, [batchSizePreset, customBatchSizeL]);

  // MIXING — divides the two independent totals above into batches. Never
  // re-derives total solution or total chemical from anything else.
  const bogaertsMixPlan = useMemo(() => {
    if (!chemicalNeededResult || totalSolutionL == null || totalSolutionL <= 0) return null;
    if (resolvedBatchSizeL <= 0) return null;
    return computeMixPlan(totalSolutionL, chemicalNeededResult.ml, resolvedBatchSizeL);
  }, [chemicalNeededResult, totalSolutionL, resolvedBatchSizeL]);

  const selectedRobots = useMemo(
    () => bogaertsRobots.filter((r) => selectedRobotIds.includes(r.id)),
    [bogaertsRobots, selectedRobotIds]
  );

  const totalOnboardCapacityL = useMemo(
    () => selectedRobots.reduce((sum, r) => sum + r.tank_volume_liters, 0),
    [selectedRobots]
  );

  function toggleRobot(id: string) {
    setSelectedRobotIds((prev) =>
      prev.includes(id) ? prev.filter((r) => r !== id) : [...prev, id]
    );
  }

  // Validates the normalized L/acre figure rather than the raw entry, so an
  // imp gal/acre entry is checked against the same value the mixing plan uses.
  //
  // Nozzle type is deliberately NOT required. Nozzle flow calibration is not
  // implemented in this version — nozzle type is recorded on the job for the
  // robot operator's reference and feeds no calculation (see the note rendered
  // under the Bogaerts Qii-Jet Setup card). Requiring it made Create Spray Job
  // permanently un-clickable for any org with no pest_bogaerts_nozzle_types
  // rows, because the Nozzle Type select is not rendered at all when that list
  // is empty — there was no way to satisfy the condition from the UI.
  const bogaertsInputsValid =
    targetVolumeLPerAcre != null && targetVolumeLPerAcre > 0 &&
    Number.isInteger(activeNozzlesNum) && activeNozzlesNum >= 1 &&
    Number.isFinite(Number(pressurePsi)) && Number(pressurePsi) > 0 &&
    resolvedBatchSizeL > 0;

  function handleSprayerChange(id: string) {
    setSprayerId(id);
    const s = sprayers.find((sp) => sp.id === id);
    setNozzlesOpen(s ? String(s.nozzle_count) : "");
    setSpraySpeed("");
    setSelectedPsi("");
  }

  // ── Chemical derivations ───────────────────────────────────────────────────

  const availableChemicals = useMemo(
    () =>
      chemicals
        .filter((c) => c.active && c.inventory_qty > 0)
        .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase())),
    [chemicals]
  );

  const selectedChemical = useMemo(
    () => availableChemicals.find((c) => c.id === chemicalId) ?? null,
    [availableChemicals, chemicalId]
  );

  useEffect(() => {
    if (!selectedChemical) return;
    const dry = isDryChemical(selectedChemical.inventory_unit);
    setRateUnit((prev) => {
      const prevIsDry = prev.startsWith("g_") || prev.startsWith("kg_");
      if (dry && !prevIsDry) return "g_per_acre";
      if (!dry && prevIsDry) return "ml_per_acre";
      return prev;
    });
  }, [selectedChemical]);

  const currentRateOptions = useMemo(
    () => (selectedChemical && isDryChemical(selectedChemical.inventory_unit) ? DRY_RATE_OPTIONS : LIQUID_RATE_OPTIONS),
    [selectedChemical]
  );

  const hasTargetArea =
    targetMode === "valve" ? selectedValveIds.length > 0 : selectedGroupIds.length > 0;

  // Card is visible as soon as type + area are chosen so the operator sees what's next.
  const showCreateJobCard = applicationType !== "" && hasTargetArea;

  // Button is only enabled when chemical is also selected (required for the todo payload).
  const canCreateJob =
    showCreateJobCard &&
    chemicalId !== "" &&
    applicationDate !== "" &&
    (applicationType === "drench" ||
      (sprayMethod === "wanjet" && selectedSprayer !== null) ||
      (sprayMethod === "bogaerts" && bogaertsInputsValid));

  // A disabled Create Job button with no explanation is indistinguishable from
  // a bug (and was one — see bogaertsInputsValid above). Name the single unmet
  // condition so the operator can fix it without guessing. Returns null when
  // the "Select a chemical" message above the button already covers it.
  const createJobBlockedReason = useMemo(() => {
    if (!showCreateJobCard || canCreateJob || chemicalId === "") return null;
    if (applicationDate === "") return "Set an application date in Application Details.";
    if (applicationType === "spray" && sprayMethod === "wanjet" && !selectedSprayer) {
      return "Select a sprayer in Sprayer Details.";
    }
    if (applicationType === "spray" && sprayMethod === "bogaerts") {
      if (targetVolumeLPerAcre == null || targetVolumeLPerAcre <= 0) {
        return "Enter a Target Spray Volume greater than 0 in Bogaerts Qii-Jet Setup.";
      }
      if (!Number.isInteger(activeNozzlesNum) || activeNozzlesNum < 1) {
        return "Enter Active Nozzles (1 or more) in Bogaerts Qii-Jet Setup.";
      }
      if (!Number.isFinite(Number(pressurePsi)) || Number(pressurePsi) <= 0) {
        return "Enter a Pressure (PSI) greater than 0 in Bogaerts Qii-Jet Setup.";
      }
      if (resolvedBatchSizeL <= 0) return "Choose a batch size in Mixing.";
    }
    return null;
  }, [
    showCreateJobCard, canCreateJob, chemicalId, applicationDate, applicationType,
    sprayMethod, selectedSprayer, targetVolumeLPerAcre, activeNozzlesNum,
    pressurePsi, resolvedBatchSizeL
  ]);

  const createJobLabel =
    applicationType === "spray"
      ? "Create Spray Job"
      : applicationType === "drench"
        ? "Create Drench Job"
        : "Create Job";

  const jobCreatedMessage =
    applicationType === "spray"
      ? "Spray job created. Open Pest Log on mobile to view it."
      : "Drench job created. Open Pest Log on mobile to view it.";

  async function handleSaveTodo() {
    if (!canCreateJob) return;
    setTodoSaving(true);
    setTodoSavedMessage("");
    setError(null);

    const chemical_snapshot = selectedChemical
      ? {
          id: selectedChemical.id,
          name: selectedChemical.name,
          chemical_type: selectedChemical.chemical_type,
          phi: selectedChemical.phi,
          chemical_group: selectedChemical.chemical_group,
          rate_value: rateValue || null,
          rate_unit: rateUnit
        }
      : {};

    const target_snapshot =
      targetMode === "valve"
        ? {
            target_mode: "valve",
            valve_ids: selectedValveIds,
            valve_names: selectedValveNames,
            total_m2: totalM2,
            total_row_length_meters: totalRowLengthMeters
          }
        : {
            target_mode: "phase",
            group_ids: selectedGroupIds,
            group_names: selectedGroupNames,
            total_m2: totalM2,
            total_row_length_meters: totalRowLengthMeters
          };

    const isBogaertsSpray = applicationType === "spray" && sprayMethod === "bogaerts";
    const isWanjetSpray = applicationType === "spray" && sprayMethod === "wanjet";

    const sprayer_snapshot =
      isWanjetSpray && selectedSprayer
        ? {
            method: "wanjet",
            id: selectedSprayer.id,
            name: selectedSprayer.name,
            nozzle_count: selectedSprayer.nozzle_count,
            nozzle_volume_l_per_min: selectedSprayer.nozzle_volume_l_per_min,
            nozzle_psi: selectedSprayer.nozzle_psi,
            speed_m_per_min: Number(spraySpeed) || null,
            nozzles_open: nozzlesOpenNum,
            selected_psi: Number(selectedPsi) || null,
            flow_per_nozzle_l_per_min: sprayCalc?.flowPerNozzle ?? selectedSprayer.nozzle_volume_l_per_min
          }
        : isBogaertsSpray
          ? {
              method: "bogaerts",
              nozzle_type_id: nozzleTypeId || null,
              nozzle_type_name: selectedNozzleType?.name ?? null,
              active_nozzles: activeNozzlesNum,
              pressure_psi: Number(pressurePsi) || null,
              // target_volume_value/target_volume_unit record exactly what the
              // operator entered/selected (unambiguous audit trail);
              // target_volume_l_per_acre is always the normalized-to-liters
              // value used in the actual calculation — never reinterpret it.
              target_volume_value: Number(targetVolumeValue) || null,
              target_volume_unit: targetVolumeUnit,
              target_volume_l_per_acre: targetVolumeLPerAcre,
              robot_ids: selectedRobotIds,
              robot_names: selectedRobots.map((r) => r.name)
            }
          : {};

    const tank_snapshot =
      isWanjetSpray && effectiveTankVolume != null
        ? {
            name: effectiveTankName ?? "Tank",
            volume_liters: effectiveTankVolume,
            is_builtin: selectedSprayer?.has_tank ?? false
          }
        : isBogaertsSpray
          ? {
              mixing_method: mixingMethod,
              batch_size_l: resolvedBatchSizeL || null,
              robots_in_use: selectedRobotIds.length,
              total_onboard_capacity_l: selectedRobots.length > 0 ? totalOnboardCapacityL : null
            }
          : {};

    const calc_base = chemicalNeededResult
      ? {
          total_chemical_ml: chemicalNeededResult.ml,
          total_chemical_l: chemicalNeededResult.L,
          rate_value: rateValue ? Number(rateValue) : null,
          rate_unit: rateUnit,
          area_label: chemicalNeededResult.areaLabel
        }
      : {};

    const calculation_snapshot = isWanjetSpray && sprayCalc
      ? {
          ...calc_base,
          type: "spray",
          method: "wanjet",
          total_volume_l: sprayCalc.totalVolumeL,
          spray_time_minutes: sprayCalc.sprayTimeMinutes,
          spray_time_hours: sprayCalc.sprayTimeHours,
          total_flow_l_per_min: sprayCalc.totalFlowLPerMin,
          tank_volume_l: effectiveTankVolume,
          tank_count: tankCalc?.tankCount ?? null,
          chem_per_liter_ml: tankCalc?.chemPerLiterMl ?? null,
          chem_per_full_tank_ml: tankCalc?.chemPerFullTankMl ?? null,
          final_tank_volume_l: tankCalc?.finalTankVolumeL ?? null,
          chem_for_final_tank_ml: tankCalc?.chemForFinalTankMl ?? null,
          is_last_full: tankCalc?.isLastFull ?? null
        }
      : isBogaertsSpray
        ? {
            ...calc_base,
            type: "spray",
            method: "bogaerts",
            target_volume_value: Number(targetVolumeValue) || null,
            target_volume_unit: targetVolumeUnit,
            target_volume_l_per_acre: targetVolumeLPerAcre,
            // "tank_*" key names are the pre-existing generic batch-plan fields
            // (see pest_control_todos.calculation_snapshot) — reused here so a
            // Bogaerts batch plan is a batch plan, not a parallel shape.
            total_volume_l: totalSolutionL,
            tank_volume_l: resolvedBatchSizeL || null,
            tank_count: bogaertsMixPlan?.totalBatchCount ?? null,
            chem_per_liter_ml: bogaertsMixPlan?.chemPerLiterMl ?? null,
            chem_per_full_tank_ml: bogaertsMixPlan?.chemPerFullBatchMl ?? null,
            final_tank_volume_l: bogaertsMixPlan?.finalBatchVolumeL ?? null,
            chem_for_final_tank_ml: bogaertsMixPlan?.chemForFinalBatchMl ?? null,
            is_last_full: bogaertsMixPlan?.isLastFull ?? null
          }
        : { ...calc_base, type: applicationType };

    // For valve-drench plans, pre-build the progress snapshot so mobile can show
    // per-valve cards immediately without needing a greenhouse-setup lookup.
    const progress_snapshot =
      applicationType === "drench" &&
      targetMode === "valve" &&
      chemicalNeededResult &&
      perValveBreakdown.length > 0
        ? {
            type: "valve_drench",
            valves: perValveBreakdown.map((v) => ({
              valveId: v.valveId,
              valveName: v.valveName,
              areaM2: v.m2,
              productAmount: v.ml,
              productUnit: chemicalNeededResult.unit,
              completed: false,
              completedAt: null
            }))
          }
        : null;

    try {
      const res = await apiFetch("/api/pest/todos", {
        method: "POST",
        body: JSON.stringify({
          type: applicationType,
          application_date: applicationDate || null,
          chemical_id: chemicalId || null,
          chemical_snapshot,
          target_snapshot,
          sprayer_snapshot,
          tank_snapshot,
          calculation_snapshot,
          progress_snapshot,
          instructions: instructions.trim() || null
        })
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(body?.message ?? "Failed to save plan");
      }
      setTodoSavedMessage(jobCreatedMessage);
      setInstructions("");
      setApplicationType("");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Failed to save plan");
    } finally {
      setTodoSaving(false);
    }
  }

  async function viewChemicalLabel(id: string) {
    setLabelLoading(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/pest/chemicals/${id}/label-url`);
      if (!res.ok) throw new Error("Failed to get label URL");
      const { url } = (await res.json()) as { url: string };
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (viewError) {
      setError(viewError instanceof Error ? viewError.message : "Failed to open label");
    } finally {
      setLabelLoading(false);
    }
  }

  if (loading) {
    return (
      <section className="page-shell">
        <header>
          <h1>Pest Control Planner</h1>
        </header>
        <p>Loading...</p>
      </section>
    );
  }

  return (
    <section className="page-shell">
      <header>
        <h1>Pest Control Planner</h1>
        <p>Plan spray runs using greenhouse area, sprayer specs, and chemical inventory.</p>
      </header>

      {error ? <p className="form-error">{error}</p> : null}

      {/* ── Tab bar */}
      {(() => {
        const tabBtn = (tab: "create" | "planned", label: string) => (
          <button
            key={tab}
            type="button"
            onClick={() => setActiveTab(tab)}
            style={{
              padding: "0.5rem 1rem",
              border: "none",
              borderBottom: activeTab === tab ? "2px solid var(--accent, #2a7f2a)" : "2px solid transparent",
              background: "transparent",
              cursor: "pointer",
              fontWeight: activeTab === tab ? 600 : 400,
              color: activeTab === tab ? "var(--accent, #2a7f2a)" : "var(--text-muted)",
              fontSize: "0.9rem",
            }}
          >
            {label}
          </button>
        );
        return (
          <div style={{ display: "flex", gap: "0.25rem", marginBottom: "1.25rem", borderBottom: "1px solid var(--border)" }}>
            {tabBtn("create",  "Create Job")}
            {tabBtn("planned", "Planned Jobs")}
          </div>
        );
      })()}

      {/* ── Planned Jobs tab */}
      {activeTab === "planned" ? (
        <div className="coming-soon-card">
          <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", marginBottom: "0.75rem" }}>
            <h2 style={{ margin: 0, fontSize: "1rem" }}>Planned Jobs</h2>
            <button
              type="button"
              className="secondary"
              style={{ fontSize: "0.8em", padding: "0.25rem 0.65rem" }}
              disabled={todosLoading}
              onClick={() => void loadTodos()}
            >
              {todosLoading ? "Refreshing…" : "Refresh"}
            </button>
          </div>

          {todosError ? <p className="form-error">{todosError}</p> : null}

          {todosLoading && todos.length === 0 ? (
            <p style={{ color: "var(--text-muted)" }}>Loading jobs…</p>
          ) : todos.length === 0 ? (
            <p style={{ color: "var(--text-muted)" }}>
              No pending or in-progress jobs. Create a job on the Create Job tab.
            </p>
          ) : (
            <div className="varieties-table-wrapper">
              <table className="varieties-table">
                <thead>
                  <tr>
                    <th>Chemical</th>
                    <th>Type</th>
                    <th>Status</th>
                    <th>Apply Date</th>
                    <th>Progress</th>
                    <th>Target</th>
                    <th>Chemical required</th>
                    <th>Created</th>
                  </tr>
                </thead>
                <tbody>
                  {todos.map((todo) => {
                    const chemName = todo.chemical_snapshot?.name ?? "—";
                    const progress = todoProgressSummary(todo.progress_snapshot);
                    const target   = todoTargetSummary(todo.target_snapshot);
                    const qty      = todoChemQuantity(todo.calculation_snapshot);
                    const isInProgress = todo.status === "in_progress";
                    return (
                      <tr
                        key={todo.id}
                        className={todo.id === focusJobId ? "pest-planner-job-focused" : undefined}
                        data-testid={`pest-job-${todo.id}`}
                        ref={todo.id === focusJobId ? focusJobRow : undefined}
                        tabIndex={todo.id === focusJobId ? -1 : undefined}
                        aria-label={todo.id === focusJobId ? `${chemName} (opened from a reminder)` : undefined}
                      >
                        <td><strong>{chemName}</strong></td>
                        <td>
                          <span className="pest-todo-type-badge" data-type={todo.type}>
                            {todo.type === "spray" ? "Spray" : "Drench"}
                          </span>
                        </td>
                        <td>
                          <span
                            style={{
                              display: "inline-block",
                              padding: "0.15rem 0.55rem",
                              borderRadius: "999px",
                              fontSize: "0.75em",
                              fontWeight: 600,
                              background: isInProgress ? "var(--brand-soft, #d8f3eb)" : "var(--surface-soft, #f2f6f4)",
                              color: isInProgress ? "var(--brand, #0f7660)" : "var(--text-muted)",
                              border: `1px solid ${isInProgress ? "var(--brand, #0f7660)" : "var(--border)"}`,
                              whiteSpace: "nowrap",
                            }}
                          >
                            {isInProgress ? "In Progress" : "Not Started"}
                          </span>
                        </td>
                        <td style={{ fontSize: "0.85em", whiteSpace: "nowrap" }}>
                          {todo.application_date ? formatTodoDate(todo.application_date) : <span style={{ color: "var(--text-muted)" }}>—</span>}
                        </td>
                        <td style={{ fontSize: "0.88em", whiteSpace: "nowrap" }}>{progress}</td>
                        <td style={{ fontSize: "0.85em", maxWidth: "160px" }}>{target}</td>
                        <td style={{ fontSize: "0.88em", whiteSpace: "nowrap" }}>{qty}</td>
                        <td style={{ fontSize: "0.85em", color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                          {formatTodoDate(todo.created_at)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {/* ── Create Job tab — existing planner content (unchanged) ────────────── */}
      {activeTab === "create" ? <>

      {/* ── 3-card top row ───────────────────────────────── */}
      <div className="pest-planner-card-grid">
        {/* ── 1. Application Details ──────────────────── */}
        <div className="coming-soon-card">
          <h2>1. Application Details</h2>

          <div className="varieties-form" style={{ marginTop: "0.65rem", gridTemplateColumns: "1fr" }}>
            <label>
              Application Date
              <input
                type="date"
                required
                value={applicationDate}
                onChange={(e) => setApplicationDate(e.target.value)}
              />
            </label>

            <label>
              Application type
              <select
                value={applicationType}
                onChange={(event) =>
                  setApplicationType(event.target.value as ApplicationType | "")
                }
              >
                <option value="">— Select —</option>
                <option value="drench">Drench</option>
                <option value="spray">Spray</option>
              </select>
            </label>

            {applicationType ? (
              <p
                style={{
                  fontSize: "0.8em",
                  color: "var(--text-muted)",
                  margin: "0.1rem 0 0"
                }}
              >
                {applicationType === "drench"
                  ? "Drench — calculate product by area only"
                  : "Spray — calculate product + water requirements"}
              </p>
            ) : null}

            <label style={{ marginTop: "0.75rem" }}>
              Chemical
              <select
                value={chemicalId}
                onChange={(event) => setChemicalId(event.target.value)}
              >
                <option value="">Select a chemical…</option>
                {availableChemicals.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.chemical_type ? ` (${c.chemical_type})` : ""}
                  </option>
                ))}
              </select>
            </label>

            <label style={{ marginTop: "0.75rem" }}>
              Application rate
              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "center" }}>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={rateValue}
                  placeholder="e.g. 400"
                  onChange={(event) => setRateValue(event.target.value)}
                  style={{ flex: "1 1 80px", minWidth: 0 }}
                />
                <select
                  value={rateUnit}
                  onChange={(event) => setRateUnit(event.target.value as RateUnit)}
                  style={{ flex: "1 1 120px", minWidth: 0 }}
                >
                  {currentRateOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </label>
          </div>

          {/* Result card or placeholder */}
          {chemicalNeededResult ? (
            <div
              style={{
                background: "var(--brand-soft)",
                border: "1px solid var(--brand)",
                borderRadius: "10px",
                padding: "0.9rem 1rem",
                marginTop: "0.85rem",
                textAlign: "center"
              }}
            >
              <p
                style={{
                  fontSize: "0.68rem",
                  fontWeight: 700,
                  letterSpacing: "0.08em",
                  textTransform: "uppercase",
                  color: "var(--brand)",
                  margin: 0
                }}
              >
                Total Product Needed
              </p>
              <p
                style={{
                  fontSize: "1.75rem",
                  fontWeight: 800,
                  margin: "0.4rem 0 0",
                  lineHeight: 1.1,
                  color: "var(--text)"
                }}
              >
                {roundTo(chemicalNeededResult.ml, 0).toLocaleString()} {chemicalNeededResult.unit}
              </p>
              <p
                style={{
                  fontSize: "1.05rem",
                  fontWeight: 600,
                  margin: "0.2rem 0 0",
                  color: "var(--text)"
                }}
              >
                {roundTo(chemicalNeededResult.L, 3)} {chemicalNeededResult.unitLarge}
              </p>
              <p
                style={{
                  fontSize: "0.78rem",
                  marginTop: "0.45rem",
                  color: "var(--text-muted)"
                }}
              >
                Based on {chemicalNeededResult.areaLabel}
              </p>
            </div>
          ) : (
            <p
              style={{
                fontSize: "0.82em",
                color: "var(--text-muted)",
                marginTop: "0.65rem"
              }}
            >
              {!applicationType
                ? "Select application type, target area, and rate to calculate product needed."
                : totalM2 === 0
                ? "Add row dimensions in Greenhouse Setup to calculate product needed."
                : "Enter an application rate to calculate product needed."}
            </p>
          )}

          {perValveBreakdown.length > 0 && chemicalNeededResult ? (
            <div
              style={{
                marginTop: "0.75rem",
                borderTop: "1px solid var(--border)",
                paddingTop: "0.6rem"
              }}
            >
              <p
                style={{
                  fontSize: "0.7rem",
                  fontWeight: 700,
                  letterSpacing: "0.06em",
                  textTransform: "uppercase",
                  color: "var(--text-muted)",
                  margin: "0 0 0.45rem"
                }}
              >
                By valve
              </p>
              <div style={{ display: "flex", flexDirection: "column", gap: "0.3rem" }}>
                {perValveBreakdown.map((item) => (
                  <div
                    key={item.valveId}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "baseline",
                      gap: "0.5rem",
                      fontSize: "0.85rem"
                    }}
                  >
                    <span style={{ color: "var(--text-muted)" }}>{item.valveName}</span>
                    {item.hasRows ? (
                      <span>
                        <strong>
                          {chemicalNeededResult.unit === "g"
                            ? (Math.round(item.ml / 5) * 5).toLocaleString()
                            : roundTo(item.ml, 1).toLocaleString()}{" "}
                          {chemicalNeededResult.unit}
                        </strong>
                        <span
                          style={{
                            fontSize: "0.78em",
                            color: "var(--text-muted)",
                            marginLeft: "0.3rem"
                          }}
                        >
                          ({roundTo(item.m2, 1)} m²)
                        </span>
                      </span>
                    ) : (
                      <span style={{ fontSize: "0.8em", color: "var(--text-muted)" }}>
                        No linked rows
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>

        {/* ── 2. Chemical Details ─────────────────────── */}
        <div className="coming-soon-card">
          <h2>2. Chemical Details</h2>

          {!selectedChemical ? (
            <p style={{ fontSize: "0.85em", color: "var(--text-muted)", marginTop: "0.5rem" }}>
              Select a chemical in Application Details to view label and inventory information.
            </p>
          ) : (
            <div
              className="greenhouse-group-stats"
              style={{
                marginTop: "0.75rem",
                gridTemplateColumns: "repeat(2, minmax(0, 1fr))"
              }}
            >
              {selectedChemical.chemical_type ? (
                <div className="greenhouse-stat-item">
                  <span className="greenhouse-stat-label">Type</span>
                  <span className="greenhouse-stat-value">
                    {selectedChemical.chemical_type.charAt(0).toUpperCase() +
                      selectedChemical.chemical_type.slice(1)}
                  </span>
                </div>
              ) : null}

              {selectedChemical.chemical_group ? (
                <div className="greenhouse-stat-item">
                  <span className="greenhouse-stat-label">Group</span>
                  <span className="greenhouse-stat-value">
                    {selectedChemical.chemical_group}
                  </span>
                </div>
              ) : null}

              {selectedChemical.rei ? (
                <div className="greenhouse-stat-item">
                  <span className="greenhouse-stat-label">REI</span>
                  <span className="greenhouse-stat-value">{selectedChemical.rei}</span>
                </div>
              ) : null}

              {selectedChemical.phi ? (
                <div className="greenhouse-stat-item">
                  <span className="greenhouse-stat-label">PHI</span>
                  <span className="greenhouse-stat-value">{selectedChemical.phi}</span>
                </div>
              ) : null}

              {selectedChemical.pest_target ? (
                <div className="greenhouse-stat-item" style={{ gridColumn: "1 / -1" }}>
                  <span className="greenhouse-stat-label">Target pest</span>
                  <span className="greenhouse-stat-value">{selectedChemical.pest_target}</span>
                </div>
              ) : null}

              {selectedChemical.active_ingredients ? (
                <div className="greenhouse-stat-item" style={{ gridColumn: "1 / -1" }}>
                  <span className="greenhouse-stat-label">Active ingredients</span>
                  <span className="greenhouse-stat-value">
                    {selectedChemical.active_ingredients}
                  </span>
                </div>
              ) : null}

              {selectedChemical.registration_number ? (
                <div className="greenhouse-stat-item">
                  <span className="greenhouse-stat-label">Reg. No.</span>
                  <span className="greenhouse-stat-value">
                    {selectedChemical.registration_number}
                  </span>
                </div>
              ) : null}

              <div className="greenhouse-stat-item">
                <span className="greenhouse-stat-label">In stock</span>
                <span className="greenhouse-stat-value">
                  {selectedChemical.inventory_qty} {selectedChemical.inventory_unit}
                </span>
              </div>

              {selectedChemical.notes ? (
                <div className="greenhouse-stat-item" style={{ gridColumn: "1 / -1" }}>
                  <span className="greenhouse-stat-label">Notes</span>
                  <span className="greenhouse-stat-value">{selectedChemical.notes}</span>
                </div>
              ) : null}

              {selectedChemical.label_pdf_path ? (
                <div className="greenhouse-stat-item" style={{ gridColumn: "1 / -1" }}>
                  <span className="greenhouse-stat-label">Label</span>
                  <span className="greenhouse-stat-value">
                    <button
                      type="button"
                      className="secondary"
                      style={{ fontSize: "0.78em", padding: "0.2rem 0.5rem" }}
                      disabled={labelLoading}
                      onClick={() => void viewChemicalLabel(selectedChemical.id)}
                    >
                      {labelLoading ? "Opening…" : "View PDF"}
                    </button>
                  </span>
                </div>
              ) : null}
            </div>
          )}
        </div>

        {/* ── 3. Target Area ──────────────────────────── */}
        <div className="coming-soon-card" style={{ display: "flex", flexDirection: "column" }}>
          <h2>3. Target Area</h2>

          {/* Mode toggle */}
          <div style={{ display: "flex", gap: "0.4rem", marginTop: "0.75rem" }}>
            {(["phase", "valve"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setTargetMode(mode)}
                style={{
                  padding: "0.3rem 0.85rem",
                  borderRadius: "8px",
                  border: "1px solid var(--border)",
                  background: targetMode === mode ? "var(--brand)" : "var(--surface)",
                  color: targetMode === mode ? "#fff" : "var(--text)",
                  fontWeight: targetMode === mode ? 600 : 400,
                  cursor: "pointer",
                  fontSize: "0.85em"
                }}
              >
                {mode === "phase" ? "By Phase" : "By Valve"}
              </button>
            ))}
          </div>

          {targetMode === "phase" ? (
            groups.length === 0 ? (
              <p style={{ marginTop: "0.65rem" }}>No greenhouse groups configured. Add groups in Greenhouse Setup.</p>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "0.5rem",
                    marginTop: "0.75rem",
                    fontWeight: 600,
                    cursor: "pointer",
                    fontSize: "0.9em"
                  }}
                >
                  <input
                    ref={selectAllRef}
                    type="checkbox"
                    checked={allSelected}
                    onChange={toggleAll}
                  />
                  All greenhouse groups
                </label>

                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "0.25rem",
                    paddingLeft: "0.25rem",
                    marginTop: "0.35rem",
                    flex: 1,
                    minHeight: 0,
                    overflowY: "auto"
                  }}
                >
                  {groups.map((g) => (
                    <label
                      key={g.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "0.4rem",
                        cursor: "pointer",
                        fontSize: "0.88em"
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={selectedGroupIdsSet.has(g.id)}
                        onChange={() => toggleGroup(g.id)}
                      />
                      {g.name}
                      <span style={{ fontSize: "0.82em", color: "var(--text-muted)" }}>
                        {g.type.charAt(0).toUpperCase() + g.type.slice(1)}
                      </span>
                    </label>
                  ))}
                </div>

                {selectedGroupIds.length === 0 ? (
                  <p style={{ marginTop: "0.65rem", fontSize: "0.85em" }}>
                    Select at least one group.
                  </p>
                ) : (
                  <>
                    <p style={{ marginTop: "0.6rem", fontSize: "0.82em" }}>
                      <strong>
                        {selectedGroupIds.length} group
                        {selectedGroupIds.length !== 1 ? "s" : ""} selected
                      </strong>
                      {selectedGroupNames.length <= 3
                        ? `: ${selectedGroupNames.join(", ")}`
                        : null}
                    </p>

                    {groupsWithNoDimensions.length > 0 ? (
                      <p
                        style={{
                          marginTop: "0.2rem",
                          fontSize: "0.78em",
                          color: "var(--text-muted)"
                        }}
                      >
                        No dimensions for{" "}
                        {groupsWithNoDimensions.map((g) => g.name).join(", ")}.
                      </p>
                    ) : null}

                    {totalM2 > 0 ? (
                      <div
                        className="greenhouse-group-stats"
                        style={{
                          marginTop: "0.65rem",
                          gridTemplateColumns: "repeat(2, minmax(0, 1fr))"
                        }}
                      >
                        <div className="greenhouse-stat-item">
                          <span className="greenhouse-stat-label">m²</span>
                          <span className="greenhouse-stat-value">
                            {roundTo(totalM2, 2).toLocaleString()}
                          </span>
                        </div>
                        <div className="greenhouse-stat-item">
                          <span className="greenhouse-stat-label">ft²</span>
                          <span className="greenhouse-stat-value">
                            {roundTo(totalM2 * M2_TO_FT2, 1).toLocaleString()}
                          </span>
                        </div>
                        <div className="greenhouse-stat-item">
                          <span className="greenhouse-stat-label">ha</span>
                          <span className="greenhouse-stat-value">
                            {roundTo(totalM2 * M2_TO_HECTARES, 4)}
                          </span>
                        </div>
                        <div className="greenhouse-stat-item">
                          <span className="greenhouse-stat-label">acres</span>
                          <span className="greenhouse-stat-value">
                            {roundTo(totalM2 * M2_TO_ACRES, 4)}
                          </span>
                        </div>
                      </div>
                    ) : (
                      <p style={{ marginTop: "0.5rem", fontSize: "0.82em" }}>
                        No row dimensions recorded. Add width and length in Greenhouse Setup.
                      </p>
                    )}
                  </>
                )}
              </div>
            )
          ) : feedValves.length === 0 ? (
            <p style={{ marginTop: "0.75rem", fontSize: "0.85em" }}>
              No irrigation valves configured. Add valves in Irrigation Setup first.
            </p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "0.5rem",
                  marginTop: "0.75rem"
                }}
              >
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "0.4rem",
                    fontWeight: 600,
                    cursor: "pointer",
                    fontSize: "0.9em",
                    flex: 1
                  }}
                >
                  <input
                    ref={selectAllValvesRef}
                    type="checkbox"
                    checked={allValvesSelected}
                    onChange={toggleAllValves}
                  />
                  All valves
                </label>
                {selectedValveIds.length > 0 ? (
                  <button
                    type="button"
                    className="secondary"
                    style={{ fontSize: "0.78em", padding: "0.2rem 0.5rem" }}
                    onClick={() => setSelectedValveIds([])}
                  >
                    Clear
                  </button>
                ) : null}
              </div>

              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "0.25rem",
                  paddingLeft: "0.25rem",
                  marginTop: "0.35rem",
                  flex: 1,
                  minHeight: 0,
                  overflowY: "auto"
                }}
              >
                {feedValves.map((v) => {
                  const hasRows = valveIdsWithRows.has(v.id);
                  return (
                    <label
                      key={v.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "0.4rem",
                        cursor: hasRows ? "pointer" : "default",
                        fontSize: "0.88em",
                        opacity: hasRows ? 1 : 0.55
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={selectedValveIds.includes(v.id)}
                        disabled={!hasRows}
                        onChange={() => toggleValve(v.id)}
                      />
                      {v.name}
                      {!hasRows ? (
                        <span style={{ fontSize: "0.82em", color: "var(--text-muted)" }}>
                          (No rows linked)
                        </span>
                      ) : null}
                    </label>
                  );
                })}
              </div>

              {selectedValveIds.length === 0 ? (
                <p style={{ marginTop: "0.65rem", fontSize: "0.85em" }}>
                  Select at least one valve.
                </p>
              ) : (
                <>
                  <p style={{ marginTop: "0.6rem", fontSize: "0.82em" }}>
                    <strong>
                      {selectedValveIds.length} valve
                      {selectedValveIds.length !== 1 ? "s" : ""} selected
                    </strong>
                    {selectedValveNames.length <= 3
                      ? `: ${selectedValveNames.join(", ")}`
                      : null}
                  </p>

                  {totalM2 > 0 ? (
                    <div
                      className="greenhouse-group-stats"
                      style={{
                        marginTop: "0.65rem",
                        gridTemplateColumns: "repeat(2, minmax(0, 1fr))"
                      }}
                    >
                      <div className="greenhouse-stat-item">
                        <span className="greenhouse-stat-label">m²</span>
                        <span className="greenhouse-stat-value">
                          {roundTo(totalM2, 2).toLocaleString()}
                        </span>
                      </div>
                      <div className="greenhouse-stat-item">
                        <span className="greenhouse-stat-label">ft²</span>
                        <span className="greenhouse-stat-value">
                          {roundTo(totalM2 * M2_TO_FT2, 1).toLocaleString()}
                        </span>
                      </div>
                      <div className="greenhouse-stat-item">
                        <span className="greenhouse-stat-label">ha</span>
                        <span className="greenhouse-stat-value">
                          {roundTo(totalM2 * M2_TO_HECTARES, 4)}
                        </span>
                      </div>
                      <div className="greenhouse-stat-item">
                        <span className="greenhouse-stat-label">acres</span>
                        <span className="greenhouse-stat-value">
                          {roundTo(totalM2 * M2_TO_ACRES, 4)}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <p style={{ marginTop: "0.5rem", fontSize: "0.82em" }}>
                      No row dimensions recorded for the linked rows. Add width and length in
                      Greenhouse Setup.
                    </p>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ── Sprayer / Method (Spray only) ─────────────────── */}
      {applicationType === "spray" ? (
        <div className="coming-soon-card">
          <h2>Sprayer / Method</h2>
          <div style={{ display: "flex", gap: "0.4rem", marginTop: "0.75rem" }}>
            {(["wanjet", "bogaerts"] as const).map((method) => (
              <button
                key={method}
                type="button"
                onClick={() => setSprayMethod(method)}
                style={{
                  padding: "0.3rem 0.85rem",
                  borderRadius: "8px",
                  border: "1px solid var(--border)",
                  background: sprayMethod === method ? "var(--brand)" : "var(--surface)",
                  color: sprayMethod === method ? "#fff" : "var(--text)",
                  fontWeight: sprayMethod === method ? 600 : 400,
                  cursor: "pointer",
                  fontSize: "0.85em"
                }}
              >
                {method === "wanjet" ? "Wanjet" : "Bogaerts Qii-Jet"}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {/* ── Sprayer & Water Details (Wanjet only) ─────────── */}
      {applicationType === "spray" && sprayMethod === "wanjet" ? (
        <div className="coming-soon-card">
          <h2>Sprayer Details</h2>

          {sprayers.length === 0 ? (
            <p>No sprayers configured. Add sprayers in Pest Control Setup.</p>
          ) : (
            <>
              {/* Sprayer select + nozzles open — 1-column to prevent stretch */}
              <div
                className="varieties-form"
                style={{ gridTemplateColumns: "1fr" }}
              >
                <label>
                  Sprayer
                  <select
                    value={sprayerId}
                    onChange={(event) => handleSprayerChange(event.target.value)}
                  >
                    <option value="">Select a sprayer…</option>
                    {sprayers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label>
                  Sprayer speed
                  <select
                    value={spraySpeed}
                    disabled={!selectedSprayer || speedOptions.length === 0}
                    onChange={(event) => setSpraySpeed(event.target.value)}
                  >
                    <option value="">
                      {!selectedSprayer
                        ? "Select a sprayer first"
                        : speedOptions.length === 0
                          ? "No speed range configured"
                          : "Select speed…"}
                    </option>
                    {speedOptions.map((v) => (
                      <option key={v} value={String(v)}>
                        {v} m/min
                      </option>
                    ))}
                  </select>
                </label>

                {selectedSprayer ? (
                  <label>
                    Nozzles open
                    <input
                      type="number"
                      min="1"
                      max={selectedSprayer.nozzle_count}
                      step="1"
                      value={nozzlesOpen}
                      onChange={(event) => setNozzlesOpen(event.target.value)}
                    />
                  </label>
                ) : null}

                {selectedSprayer ? (
                  <label>
                    PSI
                    <select
                      value={selectedPsi}
                      onChange={(event) => setSelectedPsi(event.target.value)}
                    >
                      <option value="">Select PSI…</option>
                      {PSI_OPTIONS.map((psi) => (
                        <option key={psi} value={String(psi)}>
                          {psi} PSI
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
              </div>

              {selectedSprayer ? (
                <>
                  {/* Sprayer spec stats */}
                  <div
                    className="greenhouse-group-stats"
                    style={{
                      marginTop: "0.65rem",
                      gridTemplateColumns: "repeat(2, minmax(0, 1fr))"
                    }}
                  >
                    <div className="greenhouse-stat-item">
                      <span className="greenhouse-stat-label">Nozzles (total)</span>
                      <span className="greenhouse-stat-value">
                        {selectedSprayer.nozzle_count}
                      </span>
                    </div>
                    <div className="greenhouse-stat-item">
                      <span className="greenhouse-stat-label">Flow/nozzle</span>
                      <span className="greenhouse-stat-value">
                        {sprayCalc
                          ? `${roundTo(sprayCalc.flowPerNozzle, 4)} L/min`
                          : `${selectedSprayer.nozzle_volume_l_per_min} L/min`}
                      </span>
                    </div>
                    <div className="greenhouse-stat-item">
                      <span className="greenhouse-stat-label">Nozzles open</span>
                      <span className="greenhouse-stat-value">{nozzlesOpenNum || "—"}</span>
                    </div>
                    <div className="greenhouse-stat-item">
                      <span className="greenhouse-stat-label">Total flow rate</span>
                      <span className="greenhouse-stat-value">
                        {sprayCalc ? `${roundTo(sprayCalc.totalFlowLPerMin, 3)} L/min` : "—"}
                      </span>
                    </div>
                  </div>

                  {selectedPsi !== "" && sprayCalc && !sprayCalc.usingCalibration ? (
                    <p style={{ fontSize: "0.82em", color: "var(--text-muted)", marginTop: "0.4rem" }}>
                      Using default sprayer flow. Calibrate this sprayer for PSI-based estimates.
                    </p>
                  ) : null}

                  {sprayCalc?.psiOutOfRange ? (
                    <p style={{ fontSize: "0.82em", color: "var(--text-muted)", marginTop: "0.4rem" }}>
                      Estimate uses nearest calibrated PSI.
                    </p>
                  ) : null}

                  {nozzlesOpenError ? (
                    <p className="form-error" style={{ marginTop: "0.5rem" }}>
                      {nozzlesOpenError}
                    </p>
                  ) : null}

                  {/* Spray run summary */}
                  <div
                    style={{
                      marginTop: "1rem",
                      borderTop: "1px solid var(--border)",
                      paddingTop: "0.85rem"
                    }}
                  >
                    <p
                      style={{
                        fontSize: "0.72rem",
                        fontWeight: 700,
                        letterSpacing: "0.06em",
                        textTransform: "uppercase",
                        color: "var(--text-muted)",
                        margin: "0 0 0.6rem"
                      }}
                    >
                      Spray Run Estimate
                    </p>

                    {!hasTargetArea ? (
                      <p style={{ fontSize: "0.85em", color: "var(--text-muted)" }}>
                        Select target area in step 3.
                      </p>
                    ) : totalRowLengthMeters === 0 ? (
                      <p style={{ fontSize: "0.85em", color: "var(--text-muted)" }}>
                        Add row lengths in Greenhouse Setup to calculate spray time and
                        volume.
                      </p>
                    ) : sprayCalc ? (
                      <div
                        className="greenhouse-group-stats"
                        style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}
                      >
                        <div className="greenhouse-stat-item">
                          <span className="greenhouse-stat-label">Total row length</span>
                          <span className="greenhouse-stat-value">
                            {roundTo(totalRowLengthMeters, 1).toLocaleString()} m
                          </span>
                        </div>
                        <div className="greenhouse-stat-item">
                          <span className="greenhouse-stat-label">Total flow rate</span>
                          <span className="greenhouse-stat-value">
                            {roundTo(sprayCalc.totalFlowLPerMin, 2)} L/min
                          </span>
                        </div>
                        <div className="greenhouse-stat-item">
                          <span className="greenhouse-stat-label">Spray time</span>
                          <span className="greenhouse-stat-value">
                            {roundTo(sprayCalc.sprayTimeMinutes, 1)} min
                          </span>
                        </div>
                        <div className="greenhouse-stat-item">
                          <span className="greenhouse-stat-label">Spray time (hrs)</span>
                          <span className="greenhouse-stat-value">
                            {formatHoursMinutes(sprayCalc.sprayTimeHours)}
                          </span>
                        </div>
                        <div
                          className="greenhouse-stat-item"
                          style={{ gridColumn: "1 / -1" }}
                        >
                          <span className="greenhouse-stat-label">
                            Total spray volume
                          </span>
                          <span
                            className="greenhouse-stat-value"
                            style={{ fontSize: "1.1rem", color: "var(--brand)" }}
                          >
                            {roundTo(sprayCalc.totalVolumeL, 1).toLocaleString()} L
                          </span>
                        </div>
                      </div>
                    ) : (
                      <p style={{ fontSize: "0.85em", color: "var(--text-muted)" }}>
                        Select a sprayer and set nozzles open to calculate spray run.
                      </p>
                    )}
                  </div>

                  {/* Tank mix breakdown */}
                  {sprayCalc && (
                    <div
                      style={{
                        marginTop: "1rem",
                        borderTop: "1px solid var(--border)",
                        paddingTop: "0.85rem"
                      }}
                    >
                      <p
                        style={{
                          fontSize: "0.72rem",
                          fontWeight: 700,
                          letterSpacing: "0.06em",
                          textTransform: "uppercase",
                          color: "var(--text-muted)",
                          margin: "0 0 0.5rem"
                        }}
                      >
                        Tank Mix
                      </p>

                      {effectiveTankVolume == null ? (
                        <p style={{ fontSize: "0.85em", color: "var(--text-muted)" }}>
                          No tank configured for this sprayer. Add a built-in or separate tank in Pest Control Setup.
                        </p>
                      ) : (
                        <>
                          <p style={{ fontSize: "0.85em", marginBottom: "0.5rem" }}>
                            {effectiveTankName ?? "Tank"}: {effectiveTankVolume} L
                          </p>

                          {tankCalc ? (
                            <div
                              className="greenhouse-group-stats"
                              style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}
                            >
                              <div className="greenhouse-stat-item">
                                <span className="greenhouse-stat-label">Tanks needed</span>
                                <span className="greenhouse-stat-value" style={{ fontSize: "1.1rem", color: "var(--brand)" }}>
                                  {tankCalc.tankCount}
                                </span>
                              </div>
                              <div className="greenhouse-stat-item">
                                <span className="greenhouse-stat-label">Chemical per L water</span>
                                <span className="greenhouse-stat-value">
                                  {roundTo(tankCalc.chemPerLiterMl, 3)} {chemicalNeededResult?.isDry ? "g/L" : "ml/L"}
                                </span>
                              </div>
                              <div className="greenhouse-stat-item" style={{ gridColumn: "1 / -1" }}>
                                <span className="greenhouse-stat-label">
                                  Full tank ({effectiveTankVolume} L water)
                                </span>
                                <span className="greenhouse-stat-value">
                                  {roundTo(tankCalc.chemPerFullTankMl, 1)} {chemicalNeededResult?.isDry ? "g" : "ml"} chemical
                                </span>
                              </div>
                              {!tankCalc.isLastFull && (
                                <div className="greenhouse-stat-item" style={{ gridColumn: "1 / -1" }}>
                                  <span className="greenhouse-stat-label">
                                    Final tank ({roundTo(tankCalc.finalTankVolumeL, 1)} L water)
                                  </span>
                                  <span className="greenhouse-stat-value">
                                    {roundTo(tankCalc.chemForFinalTankMl, 1)} {chemicalNeededResult?.isDry ? "g" : "ml"} chemical
                                  </span>
                                </div>
                              )}
                            </div>
                          ) : (
                            <p style={{ fontSize: "0.85em", color: "var(--text-muted)" }}>
                              Enter chemical rate in Application Details to calculate mix.
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  )}

                  <p
                    style={{
                      fontSize: "0.78em",
                      color: "var(--text-muted)",
                      marginTop: "0.6rem"
                    }}
                  >
                    Estimates assume the sprayer travels every row at constant speed.
                    Confirm actual volume requirements before filling tanks.
                  </p>
                </>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {/* ── Bogaerts Qii-Jet Setup + Mixing — side by side on desktop ────── */}
      {applicationType === "spray" && sprayMethod === "bogaerts" ? (
        <div className="pest-planner-card-grid-2">
          <div className="coming-soon-card pest-planner-compact-card">
            <h2>Bogaerts Qii-Jet Setup</h2>

            <div className="varieties-form" style={{ marginTop: "0.55rem", gridTemplateColumns: "minmax(0, 1fr)", gap: "0.5rem" }}>
              <label style={{ minWidth: 0 }}>
                Target Spray Volume
                <div style={{ display: "flex", gap: "0.4rem", minWidth: 0 }}>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    placeholder="e.g. 400"
                    value={targetVolumeValue}
                    onChange={(e) => setTargetVolumeValue(e.target.value)}
                    style={{ flex: "1 1 auto", minWidth: 0 }}
                  />
                  <select
                    value={targetVolumeUnit}
                    onChange={(e) => setTargetVolumeUnit(e.target.value as TargetVolumeUnit)}
                    style={{ flex: "0 0 auto", width: "9rem" }}
                  >
                    {TARGET_VOLUME_UNIT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>
              </label>
              <p style={{ fontSize: "0.78em", color: "var(--text-muted)", margin: "0.05rem 0 0" }}>
                The total carrier/spray solution to apply per acre — independent of the
                product rate above. This is not the chemical dose.
                {targetVolumeUnit === "imp_gal_per_acre" && targetVolumeLPerAcre != null
                  ? ` imp gal/acre is Imperial gallons (1 imp gal = ${IMPERIAL_GALLON_TO_L} L) — equal to ${roundTo(targetVolumeLPerAcre, 2).toLocaleString()} L/acre.`
                  : ""}
              </p>

              <label>
                Active Nozzles
                <input
                  type="number"
                  min="1"
                  step="1"
                  placeholder="e.g. 14"
                  value={activeNozzles}
                  onChange={(e) => setActiveNozzles(e.target.value)}
                />
              </label>

              <label>
                Nozzle Type
                {bogaertsNozzleTypes.filter((n) => n.active).length === 0 ? (
                  <p style={{ fontSize: "0.82em", color: "var(--text-muted)", margin: "0.25rem 0 0" }}>
                    No nozzle types configured. Add them in Pest Control Setup.
                  </p>
                ) : (
                  <select value={nozzleTypeId} onChange={(e) => setNozzleTypeId(e.target.value)}>
                    <option value="">Select a nozzle type…</option>
                    {bogaertsNozzleTypes.filter((n) => n.active).map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.name}
                        {n.spray_tip_code ? ` (${n.spray_tip_code})` : ""}
                      </option>
                    ))}
                  </select>
                )}
              </label>

              <label>
                Pressure (PSI)
                <input
                  type="number"
                  min="0"
                  step="0.1"
                  placeholder="e.g. 126"
                  value={pressurePsi}
                  onChange={(e) => setPressurePsi(e.target.value)}
                />
              </label>
            </div>

            <p style={{ fontSize: "0.78em", color: "var(--text-muted)", marginTop: "0.6rem" }}>
              Nozzle flow calibration is not yet configured in GrowLink — active nozzles, nozzle
              type, and pressure are recorded here for the robot setup and job record, but are
              not used to validate or calculate flow in this version.
            </p>
          </div>

          {/* ── Bogaerts Mixing ────────────────────────────────── */}
          <div className="coming-soon-card pest-planner-compact-card">
            <h2>Mixing</h2>

            <div style={{ display: "flex", gap: "0.4rem", marginTop: "0.6rem" }}>
              {(["tote", "robot"] as const).map((method) => (
                <button
                  key={method}
                  type="button"
                  onClick={() => setMixingMethod(method)}
                  style={{
                    padding: "0.3rem 0.85rem",
                    borderRadius: "8px",
                    border: "1px solid var(--border)",
                    background: mixingMethod === method ? "var(--brand)" : "var(--surface)",
                    color: mixingMethod === method ? "#fff" : "var(--text)",
                    fontWeight: mixingMethod === method ? 600 : 400,
                    cursor: "pointer",
                    fontSize: "0.85em"
                  }}
                >
                  {method === "tote" ? "Tote Mix" : "Robot Mix"}
                </button>
              ))}
            </div>
            <p style={{ fontSize: "0.78em", color: "var(--text-muted)", margin: "0.35rem 0 0" }}>
              {mixingMethod === "tote"
                ? "Mixed in a separate tote, then used to fill robot tanks."
                : "Mixed directly in the robot's onboard tank."}
            </p>

            <div style={{ marginTop: "0.7rem" }}>
              <p style={{ fontWeight: 600, fontSize: "0.9em", margin: "0 0 0.35rem" }}>Batch Size</p>
              <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                {(["1000", "600", "300", "custom"] as const).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setBatchSizePreset(preset)}
                    style={{
                      padding: "0.3rem 0.85rem",
                      borderRadius: "8px",
                      border: "1px solid var(--border)",
                      background: batchSizePreset === preset ? "var(--brand)" : "var(--surface)",
                      color: batchSizePreset === preset ? "#fff" : "var(--text)",
                      fontWeight: batchSizePreset === preset ? 600 : 400,
                      cursor: "pointer",
                      fontSize: "0.85em"
                    }}
                  >
                    {preset === "custom" ? "Custom" : `${preset} L`}
                  </button>
                ))}
              </div>
              {batchSizePreset === "custom" ? (
                <label style={{ display: "block", marginTop: "0.5rem", maxWidth: "200px" }}>
                  Custom batch size (L)
                  <input
                    type="number"
                    min="0"
                    step="any"
                    placeholder="e.g. 450"
                    value={customBatchSizeL}
                    onChange={(e) => setCustomBatchSizeL(e.target.value)}
                  />
                </label>
              ) : null}
            </div>

            <div style={{ marginTop: "0.7rem" }}>
              <p style={{ fontWeight: 600, fontSize: "0.9em", margin: "0 0 0.35rem" }}>
                Robots in Use <span style={{ fontWeight: 400, color: "var(--text-muted)" }}>(optional — for reference only)</span>
              </p>
              {bogaertsRobots.filter((r) => r.active).length === 0 ? (
                <p style={{ fontSize: "0.85em", color: "var(--text-muted)" }}>
                  No Bogaerts robots configured. Add them in Pest Control Setup.
                </p>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "0.3rem" }}>
                  {bogaertsRobots.filter((r) => r.active).map((r) => (
                    <label key={r.id} style={{ display: "flex", alignItems: "center", gap: "0.4rem", fontSize: "0.88em", cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={selectedRobotIds.includes(r.id)}
                        onChange={() => toggleRobot(r.id)}
                      />
                      {r.name} ({r.tank_volume_liters} L)
                    </label>
                  ))}
                </div>
              )}
              {selectedRobots.length > 0 ? (
                <p style={{ fontSize: "0.82em", color: "var(--text-muted)", marginTop: "0.5rem" }}>
                  {selectedRobots.length} robot{selectedRobots.length !== 1 ? "s" : ""} × onboard tank
                  {" = "}
                  <strong>{roundTo(totalOnboardCapacityL, 0)} L</strong> total onboard capacity
                  {resolvedBatchSizeL > 0 && Math.abs(resolvedBatchSizeL - totalOnboardCapacityL) < 0.001
                    ? ` — this batch size is one complete fill of ${selectedRobots.length === 1 ? "this robot" : "both robots"}.`
                    : ""}
                </p>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {/* ── Bogaerts results: JOB TOTAL / MIXING INSTRUCTIONS — side by side ── */}
      {applicationType === "spray" && sprayMethod === "bogaerts" ? (
        <div className="pest-planner-card-grid-2">
          <div className="coming-soon-card pest-planner-compact-card">
            <h2>Job Total</h2>
            {totalM2 <= 0 ? (
              <p style={{ fontSize: "0.85em", color: "var(--text-muted)", marginTop: "0.5rem" }}>
                Select a target area to calculate job totals.
              </p>
            ) : (
              <div className="greenhouse-group-stats" style={{ marginTop: "0.55rem", gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}>
                <div className="greenhouse-stat-item">
                  <span className="greenhouse-stat-label">Area (m²)</span>
                  <span className="greenhouse-stat-value">{roundTo(totalM2, 2).toLocaleString()}</span>
                </div>
                <div className="greenhouse-stat-item">
                  <span className="greenhouse-stat-label">Area (ha)</span>
                  <span className="greenhouse-stat-value">{roundTo(totalM2 * M2_TO_HECTARES, 4)}</span>
                </div>
                <div className="greenhouse-stat-item">
                  <span className="greenhouse-stat-label">Area (acres)</span>
                  <span className="greenhouse-stat-value">{roundTo(totalM2 * M2_TO_ACRES, 4)}</span>
                </div>
                <div className="greenhouse-stat-item">
                  <span className="greenhouse-stat-label">Area (ft²)</span>
                  <span className="greenhouse-stat-value">{roundTo(totalM2 * M2_TO_FT2, 1).toLocaleString()}</span>
                </div>
                <div className="greenhouse-stat-item" style={{ gridColumn: "1 / -1" }}>
                  <span className="greenhouse-stat-label">Total chemical required</span>
                  <span className="greenhouse-stat-value" style={{ fontSize: "1.1rem", color: "var(--brand)" }}>
                    {chemicalNeededResult
                      ? `${roundTo(chemicalNeededResult.ml, 0).toLocaleString()} ${chemicalNeededResult.unit} (${roundTo(chemicalNeededResult.L, 3)} ${chemicalNeededResult.unitLarge})`
                      : "Enter a chemical rate above."}
                  </span>
                </div>
                <div className="greenhouse-stat-item" style={{ gridColumn: "1 / -1" }}>
                  <span className="greenhouse-stat-label">Total solution required</span>
                  <span className="greenhouse-stat-value" style={{ fontSize: "1.1rem", color: "var(--brand)" }}>
                    {totalSolutionL != null
                      ? `${roundTo(totalSolutionL, 1).toLocaleString()} L`
                      : "Enter a Target Spray Volume above."}
                  </span>
                </div>
              </div>
            )}
          </div>

          <div className="coming-soon-card pest-planner-compact-card">
            <h2>Mixing Instructions</h2>
            {!chemicalNeededResult || totalSolutionL == null || totalSolutionL <= 0 ? (
              <p style={{ fontSize: "0.85em", color: "var(--text-muted)", marginTop: "0.5rem" }}>
                Enter a chemical rate and Target Spray Volume to calculate the mixing plan.
              </p>
            ) : resolvedBatchSizeL <= 0 ? (
              <p style={{ fontSize: "0.85em", color: "var(--text-muted)", marginTop: "0.5rem" }}>
                Select or enter a batch size to calculate the mixing plan.
              </p>
            ) : bogaertsMixPlan ? (
              <div className="greenhouse-group-stats" style={{ marginTop: "0.55rem", gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}>
                <div className="greenhouse-stat-item">
                  <span className="greenhouse-stat-label">Batch size</span>
                  <span className="greenhouse-stat-value">{roundTo(resolvedBatchSizeL, 1)} L</span>
                </div>
                <div className="greenhouse-stat-item">
                  <span className="greenhouse-stat-label">Concentration</span>
                  <span className="greenhouse-stat-value">
                    {roundTo(bogaertsMixPlan.chemPerLiterMl, 3)} {chemicalNeededResult.isDry ? "g/L" : "ml/L"}
                  </span>
                </div>
                <div className="greenhouse-stat-item">
                  <span className="greenhouse-stat-label">Full batches</span>
                  <span className="greenhouse-stat-value">{bogaertsMixPlan.fullBatchCount}</span>
                </div>
                <div className="greenhouse-stat-item">
                  <span className="greenhouse-stat-label">Chemical per full batch</span>
                  <span className="greenhouse-stat-value">
                    {roundTo(bogaertsMixPlan.chemPerFullBatchMl, 1)} {chemicalNeededResult.isDry ? "g" : "ml"}
                  </span>
                </div>
                {!bogaertsMixPlan.isLastFull ? (
                  <>
                    <div className="greenhouse-stat-item">
                      <span className="greenhouse-stat-label">Final batch</span>
                      <span className="greenhouse-stat-value">{roundTo(bogaertsMixPlan.finalBatchVolumeL, 1)} L</span>
                    </div>
                    <div className="greenhouse-stat-item">
                      <span className="greenhouse-stat-label">Chemical for final batch</span>
                      <span className="greenhouse-stat-value">
                        {roundTo(bogaertsMixPlan.chemForFinalBatchMl, 1)} {chemicalNeededResult.isDry ? "g" : "ml"}
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="greenhouse-stat-item" style={{ gridColumn: "1 / -1" }}>
                    <span className="greenhouse-stat-label">Final batch</span>
                    <span className="greenhouse-stat-value">Divides evenly — every batch is a full {roundTo(resolvedBatchSizeL, 1)} L batch.</span>
                  </div>
                )}
                <div className="greenhouse-stat-item" style={{ gridColumn: "1 / -1" }}>
                  <span className="greenhouse-stat-label">Total batches</span>
                  <span className="greenhouse-stat-value" style={{ fontSize: "1.1rem", color: "var(--brand)" }}>
                    {bogaertsMixPlan.totalBatchCount}
                  </span>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* ── Bogaerts Robot Setup — small standalone summary, not full-width ── */}
      {applicationType === "spray" && sprayMethod === "bogaerts" ? (
        <div className="coming-soon-card pest-planner-compact-card pest-planner-narrow-card">
          <h2>Bogaerts Robot Setup</h2>
          <div className="greenhouse-group-stats" style={{ marginTop: "0.55rem", gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}>
            <div className="greenhouse-stat-item" style={{ gridColumn: "1 / -1" }}>
              <span className="greenhouse-stat-label">Application Volume</span>
              <span className="greenhouse-stat-value" style={{ fontSize: "1.1rem", color: "var(--brand)" }}>
                {targetVolumeValue
                  ? `${targetVolumeValue} ${targetVolumeUnit === "imp_gal_per_acre" ? "imp gal/acre" : "L/acre"}`
                  : "—"}
              </span>
              {targetVolumeUnit === "imp_gal_per_acre" && targetVolumeLPerAcre != null ? (
                <span style={{ fontSize: "0.78em", color: "var(--text-muted)" }}>
                  ({roundTo(targetVolumeLPerAcre, 2).toLocaleString()} L/acre)
                </span>
              ) : null}
            </div>
            <div className="greenhouse-stat-item">
              <span className="greenhouse-stat-label">Pressure</span>
              <span className="greenhouse-stat-value">
                {pressurePsi ? `${pressurePsi} PSI` : "—"}
              </span>
            </div>
            <div className="greenhouse-stat-item">
              <span className="greenhouse-stat-label">Active Nozzles</span>
              <span className="greenhouse-stat-value">{activeNozzlesNum || "—"}</span>
            </div>
            <div className="greenhouse-stat-item" style={{ gridColumn: "1 / -1" }}>
              <span className="greenhouse-stat-label">Nozzle Type</span>
              <span className="greenhouse-stat-value">{selectedNozzleType?.name ?? "—"}</span>
            </div>
          </div>
        </div>
      ) : null}

      {/* ── Create Job ───────────────────────────────────── */}
      {showCreateJobCard ? (
        <div className="coming-soon-card" style={{ marginTop: "1rem" }}>
          <h2>{createJobLabel}</h2>
          <p style={{ fontSize: "0.85em", color: "var(--text-muted)", marginTop: "0.2rem" }}>
            Sends the full plan to the mobile Pest Log so the operator can see exactly what to mix.
          </p>

          {!chemicalId ? (
            <p style={{ fontSize: "0.85em", color: "var(--text-muted)", marginTop: "0.65rem" }}>
              Select a chemical in Application Details before creating a job.
            </p>
          ) : (
            <div className="varieties-form" style={{ marginTop: "0.75rem", gridTemplateColumns: "1fr" }}>
              <label>
                Instructions for operator (optional)
                <textarea
                  rows={3}
                  value={instructions}
                  placeholder="e.g. Start from north end of Phase 1. Wear full PPE."
                  onChange={(e) => setInstructions(e.target.value)}
                  style={{ resize: "vertical", fontFamily: "inherit" }}
                />
              </label>
            </div>
          )}

          <div style={{ marginTop: "0.75rem", display: "flex", gap: "0.75rem", alignItems: "center", flexWrap: "wrap" }}>
            <button
              type="button"
              className="primary-action-button"
              disabled={!canCreateJob || todoSaving}
              onClick={() => void handleSaveTodo()}
            >
              {todoSaving ? "Saving…" : createJobLabel}
            </button>
            {todoSavedMessage ? (
              <p style={{ fontSize: "0.85em", color: "var(--brand)", margin: 0 }}>
                {todoSavedMessage}
              </p>
            ) : null}
            {createJobBlockedReason ? (
              <p style={{ fontSize: "0.85em", color: "var(--text-muted)", margin: 0 }}>
                {createJobBlockedReason}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* ── Safety note ─────────────────────────────────── */}
      <div className="coming-soon-card">
        <p>Always confirm label rates and legal requirements before spraying.</p>
      </div>

      </> : null}
    </section>
  );
}
