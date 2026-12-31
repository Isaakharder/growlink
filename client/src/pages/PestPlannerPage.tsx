import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "../lib/api";
import {
  type RateUnit,
  type TargetVolumeUnit,
  TARGET_VOLUME_UNIT_OPTIONS,
  IMPERIAL_GALLON_TO_L,
  M2_TO_FT2,
  M2_TO_HECTARES,
  M2_TO_ACRES,
  roundTo
} from "../utils/pestChemicalCalc";

import {
  PSI_OPTIONS,
  buildPestJobBody,
  formatHoursMinutes,
  planPestJob,
  rateBasisHint,
  rateOptionsFor,
  rateUnitForChemical,
  type BatchSizePreset,
  type BogaertsNozzleType,
  type BogaertsRobot,
  type CalibrationPoint,
  type Chemical,
  type FeedValve,
  type RowValveLink,
  type SetupGroup,
  type SetupRow,
  type Sprayer,
  type SprayMethod,
  type Tank
} from "../lib/pestPlanner/plan";
import { HeldChemicalsNote } from "../components/pest/HeldChemicalsNote";
import {
  formatJobDate as formatTodoDate,
  jobProductQuantity as todoChemQuantity,
  jobProgressSummary as todoProgressSummary,
  jobTargetSummary as todoTargetSummary,
  type PestJob as PestTodo
} from "../lib/pestPlanner/jobs";

type ApplicationType = "drench" | "spray";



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

  // ── Valve selection ────────────────────────────────────────────────────────

  const selectAllValvesRef = useRef<HTMLInputElement>(null);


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

  // ── The plan: every figure below comes from the shared calculation
  // (lib/pestPlanner/plan.ts), which the iOS planner uses too.
  const planInput = {
    applicationType, applicationDate, chemicalId, rateValue, rateUnit, targetMode, selectedGroupIds, selectedValveIds,
    sprayMethod, sprayerId, nozzlesOpen, spraySpeed, selectedPsi, targetVolumeValue, targetVolumeUnit, activeNozzles,
    nozzleTypeId, pressurePsi, mixingMethod, batchSizePreset, customBatchSizeL, selectedRobotIds, instructions
  };
  const plan = useMemo(
    () =>
      planPestJob(
        { groups, rows, rowValves, feedValves, sprayers, tanks, chemicals, sprayerCalibrations, bogaertsRobots, bogaertsNozzleTypes },
        {
          applicationType, applicationDate, chemicalId, rateValue, rateUnit, targetMode, selectedGroupIds, selectedValveIds,
          sprayMethod, sprayerId, nozzlesOpen, spraySpeed, selectedPsi, targetVolumeValue, targetVolumeUnit, activeNozzles,
          nozzleTypeId, pressurePsi, mixingMethod, batchSizePreset, customBatchSizeL, selectedRobotIds, instructions
        }
      ),
    [
      groups, rows, rowValves, feedValves, sprayers, tanks, chemicals, sprayerCalibrations, bogaertsRobots, bogaertsNozzleTypes,
      applicationType, applicationDate, chemicalId, rateValue, rateUnit, targetMode, selectedGroupIds, selectedValveIds,
      sprayMethod, sprayerId, nozzlesOpen, spraySpeed, selectedPsi, targetVolumeValue, targetVolumeUnit, activeNozzles,
      nozzleTypeId, pressurePsi, mixingMethod, batchSizePreset, customBatchSizeL, selectedRobotIds, instructions
    ]
  );
  const {
    rowsByGroupId, areaByGroupId, totalM2, totalRowLengthMeters, groupsWithNoDimensions, valveIdsWithRows,
    chemicalNeededResult, perValveBreakdown, selectedSprayer, speedOptions, effectiveTankVolume, effectiveTankName,
    nozzlesOpenNum, nozzlesOpenError, sprayCalc, tankCalc, selectedNozzleType, activeNozzlesNum, targetVolumeLPerAcre,
    totalSolutionL, resolvedBatchSizeL, bogaertsMixPlan, selectedRobots, totalOnboardCapacityL, availableChemicals,
    selectedChemical, showCreateJobCard, canCreateJob, createJobBlockedReason, selectedGroupNames, selectedValveNames, hasTargetArea,
    rateBasis, concentrationResult, capacityWarning
  } = plan;
  const rateHint = rateBasisHint(rateUnit);
  /** "1,010.1 L estimated final mix" for a concentration rate: the planned water plus the product added to it. */
  const finalMixNote = (waterL: number, productMl: number) =>
    rateBasis !== "area" ? ` · ${roundTo(waterL + productMl / 1000, 1).toLocaleString()} L estimated final mix` : "";
  /** Shown, never blocking, when a tank's or batch's estimated final mix is more than its configured capacity. */
  const capacityNotice = capacityWarning ? (
    <p
      className="pest-planner-capacity-warning"
      style={{
        fontSize: "0.85em",
        margin: "0.6rem 0 0",
        padding: "0.55rem 0.7rem",
        borderRadius: "8px",
        border: "1px solid #f2d58a",
        background: "#fff8e6",
        color: "#6b4e00"
      }}
    >
      {capacityWarning}
    </p>
  ) : null;

  function toggleRobot(id: string) {
    setSelectedRobotIds((prev) =>
      prev.includes(id) ? prev.filter((r) => r !== id) : [...prev, id]
    );
  }

  function handleSprayerChange(id: string) {
    setSprayerId(id);
    const s = sprayers.find((sp) => sp.id === id);
    setNozzlesOpen(s ? String(s.nozzle_count) : "");
    setSpraySpeed("");
    setSelectedPsi("");
  }

  // A dry product takes a weight rate, a liquid one a volume rate.
  useEffect(() => {
    if (!selectedChemical) return;
    setRateUnit((prev) => rateUnitForChemical(prev, selectedChemical));
  }, [selectedChemical]);

  const currentRateOptions = useMemo(() => rateOptionsFor(selectedChemical, applicationType), [selectedChemical, applicationType]);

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

    try {
      const res = await apiFetch("/api/pest/todos", {
        method: "POST",
        body: JSON.stringify(buildPestJobBody(planInput, plan))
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
            <HeldChemicalsNote chemicals={chemicals} />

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
                    <option key={opt.value} value={opt.value} disabled={opt.disabled}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </label>
            {rateHint ? (
              <p style={{ fontSize: "0.8em", color: "var(--text-muted)", margin: "0.1rem 0 0" }}>{rateHint}</p>
            ) : null}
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
                : rateBasis !== "area" && applicationType === "spray"
                ? createJobBlockedReason ?? "Enter the rate and complete the spray setup below: the product amount is worked out from the planned water volume."
                : rateBasis !== "area"
                ? "Per-water and % v/v rates are for spray jobs. Choose a per-acre or per-hectare rate for a drench."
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
                            {rateBasis === "area" ? "Total spray volume" : "Total spray volume (planned water)"}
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
                                  {finalMixNote(effectiveTankVolume, tankCalc.chemPerFullTankMl)}
                                </span>
                              </div>
                              {!tankCalc.isLastFull && (
                                <div className="greenhouse-stat-item" style={{ gridColumn: "1 / -1" }}>
                                  <span className="greenhouse-stat-label">
                                    Final tank ({roundTo(tankCalc.finalTankVolumeL, 1)} L water)
                                  </span>
                                  <span className="greenhouse-stat-value">
                                    {roundTo(tankCalc.chemForFinalTankMl, 1)} {chemicalNeededResult?.isDry ? "g" : "ml"} chemical
                                    {finalMixNote(tankCalc.finalTankVolumeL, tankCalc.chemForFinalTankMl)}
                                  </span>
                                </div>
                              )}
                              {capacityNotice ? <div style={{ gridColumn: "1 / -1" }}>{capacityNotice}</div> : null}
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
                  <span className="greenhouse-stat-label">
                    {rateBasis === "area" ? "Total solution required" : "Total solution required (planned water)"}
                  </span>
                  <span className="greenhouse-stat-value" style={{ fontSize: "1.1rem", color: "var(--brand)" }}>
                    {totalSolutionL != null
                      ? `${roundTo(totalSolutionL, 1).toLocaleString()} L`
                      : "Enter a Target Spray Volume above."}
                  </span>
                </div>
                {rateBasis === "final_mix" && concentrationResult ? (
                  <div className="greenhouse-stat-item" style={{ gridColumn: "1 / -1" }}>
                    <span className="greenhouse-stat-label">Final spray volume (water + product)</span>
                    <span className="greenhouse-stat-value">{roundTo(concentrationResult.totalFinalMixL, 1).toLocaleString()} L</span>
                  </div>
                ) : null}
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
                    {finalMixNote(resolvedBatchSizeL, bogaertsMixPlan.chemPerFullBatchMl)}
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
                        {finalMixNote(bogaertsMixPlan.finalBatchVolumeL, bogaertsMixPlan.chemForFinalBatchMl)}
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
                {capacityNotice ? <div style={{ gridColumn: "1 / -1" }}>{capacityNotice}</div> : null}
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
