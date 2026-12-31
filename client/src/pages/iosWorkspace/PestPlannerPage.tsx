import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { usePermissions } from "../../hooks/usePermissions";
import { apiFetch } from "../../lib/api";
import { mobilePath } from "../../config/platform";
import {
  formatJobDate,
  isJobEditable,
  jobProductQuantity,
  jobProgressSummary,
  jobTargetSummary,
  type PestJob
} from "../../lib/pestPlanner/jobs";
import {
  PSI_OPTIONS,
  buildPestJobBody,
  calibrationsBySprayer,
  emptyPlanInput,
  formatHoursMinutes,
  planInputFromJob,
  planPestJob,
  rateBasisHint,
  rateOptionsFor,
  rateUnitForChemical,
  type BatchSizePreset,
  type PestPlan,
  type PlanInput,
  type PlannerSetup,
  type SavedPestJob
} from "../../lib/pestPlanner/plan";
import { HeldChemicalsNote } from "../../components/pest/HeldChemicalsNote";
import { M2_TO_ACRES, RATE_UNIT_LABELS, TARGET_VOLUME_UNIT_OPTIONS, type RateUnit, type TargetVolumeUnit } from "../../utils/pestChemicalCalc";
import { getWorkspaceJson, useWorkspaceResource } from "./workspaceData";
import { WorkspacePageFrame } from "./WorkspacePageFrame";

// Compact Pest Planner for the native iOS workspace. Opens on Planned Jobs;
// a job can be reviewed, and — with pest:edit — plans can be created and,
// while nothing has been done on them, edited. Every figure and the saved
// job come from lib/pestPlanner/plan.ts, the calculation desktop uses, and
// are saved through the same routes (POST /api/pest/todos; PUT
// /api/pest/todos/:id to edit), whose server checks apply as on desktop.
// Recording mixes, checking off rows and finishing jobs stay in Pest Log.

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

const loadJobs = () => getWorkspaceJson<PestJob[]>("/api/pest/todos?status=active");

async function optionalJson<T>(path: string): Promise<T | null> {
  try {
    const response = await apiFetch(path);
    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    return null;
  }
}

/** What desktop's planner loads: setup, sprayers, tanks and products are required; the rest only add options. */
async function loadSetup(): Promise<PlannerSetup> {
  const [setup, sprayers, tanks, chemicals, calibrations, robots, nozzleTypes, irrigation] = await Promise.all([
    getWorkspaceJson<{ groups?: PlannerSetup["groups"]; rows?: PlannerSetup["rows"]; rowValves?: PlannerSetup["rowValves"] }>("/api/greenhouse-setup"),
    getWorkspaceJson<PlannerSetup["sprayers"]>("/api/pest/sprayers"),
    getWorkspaceJson<PlannerSetup["tanks"]>("/api/pest/tanks"),
    getWorkspaceJson<PlannerSetup["chemicals"]>("/api/pest/chemicals"),
    optionalJson<Array<{ sprayer_id: string; psi: number; avg_ml_per_min: number }>>("/api/pest/calibrations"),
    optionalJson<PlannerSetup["bogaertsRobots"]>("/api/pest/bogaerts/robots"),
    optionalJson<PlannerSetup["bogaertsNozzleTypes"]>("/api/pest/bogaerts/nozzle-types"),
    optionalJson<{ feedValves?: PlannerSetup["feedValves"] }>("/api/irrigation-setup")
  ]);
  return {
    groups: setup.groups ?? [],
    rows: setup.rows ?? [],
    rowValves: setup.rowValves ?? [],
    feedValves: irrigation?.feedValves ?? [],
    sprayers: sprayers ?? [],
    tanks: tanks ?? [],
    chemicals: chemicals ?? [],
    sprayerCalibrations: calibrationsBySprayer(calibrations ?? []),
    bogaertsRobots: robots ?? [],
    bogaertsNozzleTypes: nozzleTypes ?? []
  };
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const JOB_DATE: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric", year: "numeric" };
const LONG_DATE: Intl.DateTimeFormatOptions = { weekday: "long", month: "long", day: "numeric", year: "numeric" };

const TYPE_LABELS = { spray: "Spray", drench: "Drench" } as const;
const STATUS_LABELS = { pending: "Planned", in_progress: "In progress" } as const;

const RATE_LABELS = RATE_UNIT_LABELS;
const VOLUME_UNIT_LABELS: Record<string, string> = Object.fromEntries(TARGET_VOLUME_UNIT_OPTIONS.map((o) => [o.value, o.label]));

const product = (ml: number, rateUnit: string | null | undefined) => jobProductQuantity({ total_chemical_ml: ml, rate_unit: rateUnit ?? null });
const litres = (l: number) => `${l.toLocaleString(undefined, { maximumFractionDigits: 1 })} L`;
/** A tank's or batch's estimated final mix: 2 decimals, so a small amount of product still shows above the water. */
const mixLitres = (l: number) => `${l.toLocaleString(undefined, { maximumFractionDigits: 2 })} L`;
/** Tanks (or batches) filled completely; a plan's last one is often partial. */
const fullCount = (count: number, isLastFull: boolean) => (isLastFull ? count : Math.max(0, count - 1));

/** A saved job's tanks or batches: full ones with their product, then a partial last one. */
function tankSummary(count: number, perFull: number | null, calc: Record<string, unknown>, unit: string | undefined): string {
  const lastFull = calc.is_last_full;
  const finalL = typeof calc.final_tank_volume_l === "number" ? calc.final_tank_volume_l : null;
  const finalMl = typeof calc.chem_for_final_tank_ml === "number" ? calc.chem_for_final_tank_ml : null;
  if (typeof lastFull !== "boolean") return `${count}${perFull != null ? ` · ${product(perFull, unit)} per full one` : ""}`;
  const full = fullCount(count, lastFull);
  const parts = [String(count)];
  if (full > 0 && perFull != null) parts.push(`${full} full with ${product(perFull, unit)} each`);
  if (!lastFull && finalL != null && finalMl != null) parts.push(`${full > 0 ? "last" : "one"} ${litres(finalL)} with ${product(finalMl, unit)}`);
  return parts.join(" · ");
}

const area = (m2: number) => `${m2.toLocaleString(undefined, { maximumFractionDigits: 1 })} m² · ${(m2 * M2_TO_ACRES).toFixed(3)} acres`;

function Facts({ items, label }: { items: Array<[string, ReactNode] | null | false>; label?: string }) {
  return (
    <dl className="iosws-pest-facts" aria-label={label}>
      {items.filter((i): i is [string, ReactNode] => Boolean(i)).map(([term, value]) => (
        <div key={term}>
          <dt>{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

// ---------------------------------------------------------------------------
// Planned Jobs
// ---------------------------------------------------------------------------

function JobCard({ job, onOpen }: { job: PestJob; onOpen: () => void }) {
  const name = job.chemical_snapshot?.name || "No product";
  const progress = jobProgressSummary(job.progress_snapshot);
  return (
    <li className="iosws-card iosws-pest-job">
      <button type="button" className="iosws-pest-job-open" onClick={onOpen} aria-label={`${name}, ${job.application_date ? formatJobDate(job.application_date, LONG_DATE) : "no date"}`}>
        <span className="iosws-pest-job-date">{job.application_date ? formatJobDate(job.application_date, JOB_DATE) : "No date set"}</span>
        <span className="iosws-pest-job-title">
          <span className="iosws-pest-job-name">{name}</span>
          <span className={`iosws-badge iosws-pest-status iosws-pest-status-${job.status}`}>{STATUS_LABELS[job.status] ?? job.status}</span>
        </span>
        <span className="iosws-pest-job-meta">
          {TYPE_LABELS[job.type] ?? job.type} · {jobTargetSummary(job.target_snapshot)}
        </span>
        <span className="iosws-pest-job-meta">
          {jobProductQuantity(job.calculation_snapshot)}
          {progress !== "—" ? ` · ${progress} done` : ""}
        </span>
      </button>
    </li>
  );
}

function JobDetail({ job, canEdit, onEdit, onBack }: { job: PestJob; canEdit: boolean; onEdit: () => void; onBack: () => void }) {
  const chem = job.chemical_snapshot ?? {};
  const target = (job.target_snapshot ?? {}) as Record<string, unknown>;
  const sprayer = (job.sprayer_snapshot ?? {}) as Record<string, unknown>;
  const calc = (job.calculation_snapshot ?? {}) as Record<string, unknown>;
  const names = (target.target_mode === "valve" ? target.valve_names : target.group_names) as string[] | undefined;
  const editable = isJobEditable(job);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const tankCount = num(calc.tank_count);
  const perTank = num(calc.chem_per_full_tank_ml);
  const unit = (chem.rate_unit ?? calc.rate_unit) as string | undefined;

  return (
    <section className="iosws-pest-detail" aria-labelledby="iosws-pest-detail-title">
      <button type="button" className="iosws-pest-back" onClick={onBack}>
        ‹ Planned Jobs
      </button>
      <h3 id="iosws-pest-detail-title" className="iosws-pest-detail-title">
        {chem.name || "No product"}
      </h3>
      <Facts
        label="Job"
        items={[
          ["Date", job.application_date ? formatJobDate(job.application_date, LONG_DATE) : "No date set"],
          ["Status", STATUS_LABELS[job.status] ?? job.status],
          ["Type", TYPE_LABELS[job.type] ?? job.type],
          chem.rate_value != null && chem.rate_value !== "" ? ["Rate", `${chem.rate_value} ${RATE_LABELS[unit ?? ""] ?? unit ?? ""}`] : null,
          [target.target_mode === "valve" ? "Valves" : "Phases / groups", names && names.length > 0 ? names.join(", ") : jobTargetSummary(job.target_snapshot)],
          num(target.total_m2) != null ? ["Area", area(num(target.total_m2)!)] : null,
          ["Product needed", jobProductQuantity(job.calculation_snapshot)],
          sprayer.method === "wanjet" ? ["Sprayer", `${sprayer.name ?? "Wanjet"}${num(sprayer.speed_m_per_min) ? ` · ${sprayer.speed_m_per_min} m/min` : ""}${num(sprayer.nozzles_open) ? ` · ${sprayer.nozzles_open} nozzles` : ""}`] : null,
          sprayer.method === "bogaerts" ? ["Method", `Bogaerts Qii-Jet · ${sprayer.active_nozzles ?? "?"} nozzles · ${sprayer.pressure_psi ?? "?"} PSI`] : null,
          num(calc.total_volume_l) != null ? [calc.rate_basis ? "Total water" : "Spray volume", litres(num(calc.total_volume_l)!)] : null,
          calc.rate_basis === "final_mix" && num(calc.total_final_mix_l) != null ? ["Final spray volume", `${litres(num(calc.total_final_mix_l)!)} (water + product)`] : null,
          tankCount != null ? [sprayer.method === "bogaerts" ? "Batches" : "Tanks", tankSummary(tankCount, perTank, calc, unit)] : null,
          ["Progress", jobProgressSummary(job.progress_snapshot) === "—" ? "Not started" : `${jobProgressSummary(job.progress_snapshot)} done`],
          job.instructions ? ["Instructions", job.instructions] : null
        ]}
      />
      {canEdit && editable ? (
        <button type="button" className="iosws-pest-primary" onClick={onEdit}>
          Edit plan
        </button>
      ) : null}
      <p className="iosws-note">
        {editable ? "" : "Work on this job has started, so its plan can't be changed. "}
        Mixes, rows and finishing the job are recorded in{" "}
        <Link to={mobilePath("/pest-log")} className="iosws-pest-link">
          Pest Log
        </Link>
        .
      </p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// The plan form
// ---------------------------------------------------------------------------

function Field({ label, children, hint }: { label: string; children: (id: string) => ReactNode; hint?: ReactNode }) {
  const id = useId();
  return (
    <div className="iosws-pest-field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {hint ? <p className="iosws-pest-hint">{hint}</p> : null}
    </div>
  );
}

function Choice<T extends string>({ legend, value, options, onChange }: { legend: string; value: T; options: Array<[T, string]>; onChange: (v: T) => void }) {
  const name = useId();
  return (
    <fieldset className="iosws-pest-choice">
      <legend>{legend}</legend>
      <div className="iosws-pest-choice-options">
        {options.map(([v, label]) => (
          <label key={v} className={value === v ? "iosws-pest-choice-on" : undefined}>
            <input type="radio" name={name} value={v} checked={value === v} onChange={() => onChange(v)} />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Checklist({ legend, items, selected, onToggle }: {
  legend: string;
  items: Array<{ id: string; label: string; note?: string; disabled?: boolean }>;
  selected: string[];
  onToggle: (id: string) => void;
}) {
  return (
    <fieldset className="iosws-pest-checklist">
      <legend>{legend}</legend>
      {items.length === 0 ? <p className="iosws-pest-hint">None set up yet.</p> : null}
      {items.map((item) => (
        <label key={item.id} className={item.disabled ? "iosws-pest-check-disabled" : undefined}>
          <input type="checkbox" checked={selected.includes(item.id)} disabled={item.disabled} onChange={() => onToggle(item.id)} />
          <span className="iosws-pest-check-label">{item.label}</span>
          {item.note ? <span className="iosws-pest-check-note">{item.note}</span> : null}
        </label>
      ))}
    </fieldset>
  );
}

const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

/** Why the plan can't be reviewed yet; null when it can. */
function reviewBlockedReason(input: PlanInput, plan: PestPlan, setup: PlannerSetup): string | null {
  if (input.applicationType === "") return "Choose Spray or Drench.";
  if (input.chemicalId === "") return "Choose a product.";
  if (!plan.selectedChemical) {
    const name = setup.chemicals.find((c) => c.id === input.chemicalId)?.name ?? "The saved product";
    return `${name} is no longer active or in stock. Choose another product.`;
  }
  if (!plan.hasTargetArea) return input.targetMode === "valve" ? "Choose at least one valve." : "Choose at least one phase or group.";
  if (plan.createJobBlockedReason) return plan.createJobBlockedReason;
  return plan.canCreateJob ? null : "Complete the plan to review it.";
}

function PlanForm({ setup, input, onChange, onReview, onCancel, editing }: {
  setup: PlannerSetup;
  input: PlanInput;
  onChange: (next: PlanInput) => void;
  onReview: () => void;
  onCancel: () => void;
  editing: boolean;
}) {
  const plan = useMemo(() => planPestJob(setup, input), [setup, input]);
  const set = (patch: Partial<PlanInput>) => onChange({ ...input, ...patch });
  const blocked = reviewBlockedReason(input, plan, setup);
  const rateOptions = rateOptionsFor(plan.selectedChemical, input.applicationType);
  const rateHint = rateBasisHint(input.rateUnit);
  const spray = input.applicationType === "spray";

  return (
    <form
      className="iosws-pest-form"
      aria-label={editing ? "Edit plan" : "New plan"}
      onSubmit={(e) => {
        e.preventDefault();
        if (!blocked) onReview();
      }}
    >
      <button type="button" className="iosws-pest-back" onClick={onCancel}>
        ‹ {editing ? "Cancel editing" : "Planned Jobs"}
      </button>
      <h3 className="iosws-pest-detail-title">{editing ? "Edit plan" : "New plan"}</h3>

      <section className="iosws-pest-step" aria-label="Application">
        <Choice
          legend="Application"
          value={input.applicationType || ("" as never)}
          options={[["spray", "Spray"], ["drench", "Drench"]]}
          onChange={(v) => set({ applicationType: v })}
        />
        <Field label="Date">
          {(id) => <input id={id} type="date" value={input.applicationDate} onChange={(e) => set({ applicationDate: e.target.value })} />}
        </Field>
        <Field label="Product" hint={plan.selectedChemical ? [plan.selectedChemical.chemical_type, plan.selectedChemical.phi ? `PHI ${plan.selectedChemical.phi}` : null, `${plan.selectedChemical.inventory_qty} ${plan.selectedChemical.inventory_unit} in stock`].filter(Boolean).join(" · ") : undefined}>
          {(id) => (
            <select
              id={id}
              value={input.chemicalId}
              onChange={(e) => {
                const chemical = plan.availableChemicals.find((c) => c.id === e.target.value) ?? null;
                set({ chemicalId: e.target.value, rateUnit: rateUnitForChemical(input.rateUnit, chemical) });
              }}
            >
              <option value="">Choose a product…</option>
              {input.chemicalId && !plan.selectedChemical ? <option value={input.chemicalId}>{setup.chemicals.find((c) => c.id === input.chemicalId)?.name ?? "Saved product"} (unavailable)</option> : null}
              {plan.availableChemicals.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <HeldChemicalsNote chemicals={setup.chemicals} className="iosws-pest-held" />
        <div className="iosws-pest-pair">
          <Field label="Rate">
            {(id) => <input id={id} type="number" inputMode="decimal" min="0" step="any" value={input.rateValue} onChange={(e) => set({ rateValue: e.target.value })} />}
          </Field>
          <Field label="Rate unit">
            {(id) => (
              <select id={id} value={input.rateUnit} onChange={(e) => set({ rateUnit: e.target.value as RateUnit })}>
                {rateOptions.map((o) => (
                  <option key={o.value} value={o.value} disabled={o.disabled}>
                    {o.label}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        {rateHint ? <p className="iosws-pest-hint">{rateHint}</p> : null}
      </section>

      <section className="iosws-pest-step" aria-label="Target">
        <Choice legend="Target" value={input.targetMode} options={[["phase", "By phase"], ["valve", "By valve"]]} onChange={(v) => set({ targetMode: v })} />
        {input.targetMode === "phase" ? (
          <Checklist
            legend="Phases and groups"
            items={setup.groups.map((g) => {
              const m2 = (plan.rowsByGroupId[g.id] ?? []).reduce((sum, r) => sum + (r.width_meters ?? 0) * (r.length_meters ?? 0), 0);
              return { id: g.id, label: g.name, note: m2 > 0 ? `${m2.toLocaleString(undefined, { maximumFractionDigits: 1 })} m²` : "No row sizes" };
            })}
            selected={input.selectedGroupIds}
            onToggle={(id) => set({ selectedGroupIds: toggle(input.selectedGroupIds, id) })}
          />
        ) : (
          <Checklist
            legend="Feed valves"
            items={setup.feedValves.map((v) => ({ id: v.id, label: v.name, disabled: !plan.valveIdsWithRows.has(v.id), note: plan.valveIdsWithRows.has(v.id) ? undefined : "No linked rows" }))}
            selected={input.selectedValveIds}
            onToggle={(id) => set({ selectedValveIds: toggle(input.selectedValveIds, id) })}
          />
        )}
        {plan.hasTargetArea ? <p className="iosws-pest-hint">Total area: {area(plan.totalM2)}</p> : null}
      </section>

      {spray ? (
        <section className="iosws-pest-step" aria-label="Spray method">
          <Choice legend="Method" value={input.sprayMethod} options={[["wanjet", "Wanjet"], ["bogaerts", "Bogaerts Qii-Jet"]]} onChange={(v) => set({ sprayMethod: v })} />
          {input.sprayMethod === "wanjet" ? (
            <>
              <Field label="Sprayer">
                {(id) => (
                  <select
                    id={id}
                    value={input.sprayerId}
                    onChange={(e) => {
                      // As desktop: a new sprayer starts with all its nozzles open and its speed and PSI unset.
                      const sprayer = setup.sprayers.find((s) => s.id === e.target.value);
                      set({ sprayerId: e.target.value, nozzlesOpen: sprayer ? String(sprayer.nozzle_count) : "", spraySpeed: "", selectedPsi: "" });
                    }}
                  >
                    <option value="">Choose a sprayer…</option>
                    {setup.sprayers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              {plan.selectedSprayer ? (
                <>
                  <div className="iosws-pest-pair">
                    <Field label="Speed (m/min)">
                      {(id) => (
                        <select id={id} value={input.spraySpeed} onChange={(e) => set({ spraySpeed: e.target.value })}>
                          <option value="">Choose…</option>
                          {plan.speedOptions.map((v) => (
                            <option key={v} value={String(v)}>
                              {v}
                            </option>
                          ))}
                        </select>
                      )}
                    </Field>
                    <Field label="Nozzles open" hint={plan.nozzlesOpenError ?? `of ${plan.selectedSprayer.nozzle_count}`}>
                      {(id) => <input id={id} type="number" inputMode="numeric" min="1" step="1" value={input.nozzlesOpen} onChange={(e) => set({ nozzlesOpen: e.target.value })} />}
                    </Field>
                  </div>
                  <Field label="PSI" hint={plan.sprayCalc?.psiOutOfRange ? "Outside the calibrated range: using the nearest calibration." : undefined}>
                    {(id) => (
                      <select id={id} value={input.selectedPsi} onChange={(e) => set({ selectedPsi: e.target.value })}>
                        <option value="">Rated flow ({plan.selectedSprayer!.nozzle_psi} PSI)</option>
                        {PSI_OPTIONS.map((p) => (
                          <option key={p} value={String(p)}>
                            {p}
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>
                </>
              ) : null}
            </>
          ) : (
            <>
              <div className="iosws-pest-pair">
                <Field label="Target spray volume">
                  {(id) => <input id={id} type="number" inputMode="decimal" min="0" step="any" value={input.targetVolumeValue} onChange={(e) => set({ targetVolumeValue: e.target.value })} />}
                </Field>
                <Field label="Volume unit">
                  {(id) => (
                    <select id={id} value={input.targetVolumeUnit} onChange={(e) => set({ targetVolumeUnit: e.target.value as TargetVolumeUnit })}>
                      {TARGET_VOLUME_UNIT_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
              </div>
              <div className="iosws-pest-pair">
                <Field label="Active nozzles">
                  {(id) => <input id={id} type="number" inputMode="numeric" min="1" step="1" value={input.activeNozzles} onChange={(e) => set({ activeNozzles: e.target.value })} />}
                </Field>
                <Field label="Pressure (PSI)">
                  {(id) => <input id={id} type="number" inputMode="decimal" min="0" step="any" value={input.pressurePsi} onChange={(e) => set({ pressurePsi: e.target.value })} />}
                </Field>
              </div>
              {setup.bogaertsNozzleTypes.length > 0 ? (
                <Field label="Nozzle type (optional)">
                  {(id) => (
                    <select id={id} value={input.nozzleTypeId} onChange={(e) => set({ nozzleTypeId: e.target.value })}>
                      <option value="">None recorded</option>
                      {setup.bogaertsNozzleTypes.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.name}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
              ) : null}
              <Choice legend="Mixing" value={input.mixingMethod} options={[["tote", "Tote mix"], ["robot", "Robot mix"]]} onChange={(v) => set({ mixingMethod: v })} />
              <Choice<BatchSizePreset>
                legend="Batch size"
                value={input.batchSizePreset}
                options={[["1000", "1000 L"], ["600", "600 L"], ["300", "300 L"], ["custom", "Custom"]]}
                onChange={(v) => set({ batchSizePreset: v })}
              />
              {input.batchSizePreset === "custom" ? (
                <Field label="Custom batch size (L)">
                  {(id) => <input id={id} type="number" inputMode="decimal" min="0" step="any" value={input.customBatchSizeL} onChange={(e) => set({ customBatchSizeL: e.target.value })} />}
                </Field>
              ) : null}
              <Checklist
                legend="Robots"
                items={setup.bogaertsRobots.map((r) => ({ id: r.id, label: r.name, note: `${r.tank_volume_liters} L` }))}
                selected={input.selectedRobotIds}
                onToggle={(id) => set({ selectedRobotIds: toggle(input.selectedRobotIds, id) })}
              />
            </>
          )}
        </section>
      ) : null}

      <section className="iosws-pest-step" aria-label="Instructions">
        <Field label="Instructions for the operator (optional)">
          {(id) => <textarea id={id} rows={3} value={input.instructions} onChange={(e) => set({ instructions: e.target.value })} />}
        </Field>
      </section>

      <div className="iosws-pest-actions">
        {blocked ? (
          <p className="iosws-pest-hint" role="status">
            {blocked}
          </p>
        ) : null}
        <button type="submit" className="iosws-pest-primary" disabled={blocked !== null}>
          Review plan
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Summary before saving
// ---------------------------------------------------------------------------

function PlanSummary({ setup, input, editing, saving, error, onBack, onSave }: {
  setup: PlannerSetup;
  input: PlanInput;
  editing: boolean;
  saving: boolean;
  error: string | null;
  onBack: () => void;
  onSave: () => void;
}) {
  const plan = useMemo(() => planPestJob(setup, input), [setup, input]);
  const chem = plan.selectedChemical;
  const unit = input.rateUnit;
  const needed = plan.chemicalNeededResult;
  const wanjet = input.applicationType === "spray" && input.sprayMethod === "wanjet";
  const bogaerts = input.applicationType === "spray" && input.sprayMethod === "bogaerts";
  const targets = input.targetMode === "valve" ? plan.selectedValveNames : plan.selectedGroupNames;
  // A concentration rate: the volumes are planned water, and each tank/batch
  // is listed below with its water, product and estimated final mix shown
  // separately (plan.mixVolumes), plus a warning past a configured capacity.
  const conc = plan.concentrationResult;
  const finalMix = conc?.basis === "final_mix";
  const mixOf = (waterL: number, ml: number, each = "") => `${litres(waterL)} with ${product(ml, unit)}${each}`;
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);

  return (
    <section className="iosws-pest-summary" aria-labelledby="iosws-pest-summary-title">
      <button type="button" className="iosws-pest-back" onClick={onBack} disabled={saving}>
        ‹ Back to the plan
      </button>
      <h3 id="iosws-pest-summary-title" className="iosws-pest-detail-title" tabIndex={-1} ref={headingRef}>
        Plan summary
      </h3>
      <p className="iosws-pest-hint">Check the plan before {editing ? "saving your changes" : "creating the job"}.</p>
      <Facts
        label="Plan details"
        items={[
          ["Date", input.applicationDate ? formatJobDate(input.applicationDate, LONG_DATE) : "—"],
          ["Application", input.applicationType ? TYPE_LABELS[input.applicationType] : "—"],
          ["Product", chem ? chem.name : "—"],
          ["Rate", `${input.rateValue || "—"} ${RATE_LABELS[unit] ?? unit}`],
          conc ? ["Rate applied to", finalMix ? "Final mixed volume (water + product)" : "Planned water volume"] : null,
          [input.targetMode === "valve" ? "Valves" : "Phases / groups", targets.join(", ") || "—"],
          ["Area", area(plan.totalM2)],
          conc ? ["Total water", litres(conc.totalWaterL)] : null,
          conc && finalMix ? ["Final spray volume", `${litres(conc.totalFinalMixL)} (water + product)`] : null,
          ["Product needed", needed ? product(needed.ml, unit) : "—"],
          wanjet && plan.selectedSprayer ? ["Sprayer", `${plan.selectedSprayer.name}${input.spraySpeed ? ` · ${input.spraySpeed} m/min` : ""} · ${plan.nozzlesOpenNum} nozzles${input.selectedPsi ? ` · ${input.selectedPsi} PSI` : ""}`] : null,
          wanjet && plan.sprayCalc && !conc ? ["Spray volume", litres(plan.sprayCalc.totalVolumeL)] : null,
          wanjet && plan.sprayCalc ? ["Spray time", formatHoursMinutes(plan.sprayCalc.sprayTimeHours)] : null,
          wanjet && plan.tankCalc ? ["Tanks", `${plan.tankCalc.tankCount} · ${plan.effectiveTankName ?? "tank"} (${plan.effectiveTankVolume} L)`] : null,
          wanjet && plan.tankCalc && !conc && fullCount(plan.tankCalc.tankCount, plan.tankCalc.isLastFull) > 0
            ? [`Full tank${fullCount(plan.tankCalc.tankCount, plan.tankCalc.isLastFull) === 1 ? "" : "s"}`, `${fullCount(plan.tankCalc.tankCount, plan.tankCalc.isLastFull)} × ${mixOf(plan.effectiveTankVolume ?? 0, plan.tankCalc.chemPerFullTankMl, " each")}`]
            : null,
          wanjet && plan.tankCalc && !conc && !plan.tankCalc.isLastFull ? [plan.tankCalc.tankCount === 1 ? "Tank mix" : "Last tank", mixOf(plan.tankCalc.finalTankVolumeL, plan.tankCalc.chemForFinalTankMl)] : null,
          bogaerts ? ["Method", `Bogaerts Qii-Jet · ${input.activeNozzles} nozzles · ${input.pressurePsi} PSI${plan.selectedNozzleType ? ` · ${plan.selectedNozzleType.name}` : ""}`] : null,
          bogaerts ? ["Target volume", `${input.targetVolumeValue} ${VOLUME_UNIT_LABELS[input.targetVolumeUnit] ?? input.targetVolumeUnit}`] : null,
          bogaerts && plan.totalSolutionL != null && !conc ? ["Spray volume", litres(plan.totalSolutionL)] : null,
          bogaerts && plan.bogaertsMixPlan ? ["Batches", `${plan.bogaertsMixPlan.totalBatchCount} · ${plan.resolvedBatchSizeL} L batch size (${input.mixingMethod === "robot" ? "robot mix" : "tote mix"})`] : null,
          bogaerts && plan.bogaertsMixPlan && !conc && fullCount(plan.bogaertsMixPlan.totalBatchCount, plan.bogaertsMixPlan.isLastFull) > 0
            ? [`Full batch${fullCount(plan.bogaertsMixPlan.totalBatchCount, plan.bogaertsMixPlan.isLastFull) === 1 ? "" : "es"}`, `${fullCount(plan.bogaertsMixPlan.totalBatchCount, plan.bogaertsMixPlan.isLastFull)} × ${mixOf(plan.resolvedBatchSizeL, plan.bogaertsMixPlan.chemPerFullBatchMl, " each")}`]
            : null,
          bogaerts && plan.bogaertsMixPlan && !conc && !plan.bogaertsMixPlan.isLastFull ? [plan.bogaertsMixPlan.totalBatchCount === 1 ? "Batch mix" : "Last batch", mixOf(plan.bogaertsMixPlan.finalBatchVolumeL, plan.bogaertsMixPlan.chemForFinalBatchMl)] : null,
          bogaerts && plan.selectedRobots.length > 0 ? ["Robots", plan.selectedRobots.map((r) => r.name).join(", ")] : null,
          bogaerts && conc && plan.tankCapacityL != null ? ["Onboard capacity", litres(plan.tankCapacityL)] : null,
          input.instructions.trim() ? ["Instructions", input.instructions.trim()] : null
        ]}
      />
      {conc
        ? plan.mixVolumes.map((m) => {
            const noun = wanjet ? "tank" : "batch";
            const title =
              m.kind === "partial"
                ? plan.mixVolumes.length === 1 ? `${wanjet ? "Tank" : "Batch"} mix` : `Last ${noun}`
                : m.count === 1 ? `Full ${noun}` : `${m.count} full ${wanjet ? "tanks" : "batches"}, each`;
            return (
              <Fragment key={m.kind}>
                <h4 className="iosws-pest-subtitle">{title}</h4>
                <Facts
                  label={title}
                  items={[
                    ["Water", litres(m.waterL)],
                    ["Product", product(m.productMl, unit)],
                    ["Estimated final mix", `${mixLitres(m.finalMixL)}${m.overCapacityL != null ? " (over capacity)" : ""}`]
                  ]}
                />
              </Fragment>
            );
          })
        : null}
      {plan.capacityWarning ? <p className="iosws-notice iosws-notice-stale">{plan.capacityWarning}</p> : null}
      {plan.perValveBreakdown.length > 0 && input.applicationType === "drench" ? (
        <>
          <h4 className="iosws-pest-subtitle">By valve</h4>
          <Facts label="Product by valve" items={plan.perValveBreakdown.map((v) => [v.valveName, v.hasRows ? `${product(v.ml, unit)} · ${v.m2.toLocaleString(undefined, { maximumFractionDigits: 1 })} m²` : "No linked rows"])} />
        </>
      ) : null}
      {plan.groupsWithNoDimensions.length > 0 ? (
        <p className="iosws-notice iosws-notice-stale">
          {plan.groupsWithNoDimensions.map((g) => g.name).join(", ")} {plan.groupsWithNoDimensions.length === 1 ? "has" : "have"} no row sizes in Greenhouse Setup, so{" "}
          {plan.groupsWithNoDimensions.length === 1 ? "it adds" : "they add"} no area.
        </p>
      ) : null}
      {wanjet && !plan.sprayCalc ? <p className="iosws-notice iosws-notice-stale">No spray run yet: choose a speed and nozzles, and make sure the rows have lengths.</p> : null}
      {error ? (
        <p className="iosws-notice iosws-notice-error" role="alert">
          {error}
        </p>
      ) : null}
      <button type="button" className="iosws-pest-primary" onClick={onSave} disabled={saving} aria-busy={saving}>
        {saving ? "Saving…" : editing ? "Save changes" : `Create ${input.applicationType === "spray" ? "spray" : "drench"} job`}
      </button>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Create / edit, with the setup loaded on demand
// ---------------------------------------------------------------------------

function PlanEditor({ job, onDone, onCancel }: { job: PestJob | null; onDone: (message: string) => void; onCancel: () => void }) {
  const { state, refresh } = useWorkspaceResource("pest-planner-setup", loadSetup);
  const [input, setInput] = useState<PlanInput>(() => (job ? planInputFromJob(job as unknown as SavedPestJob) : emptyPlanInput()));
  const [step, setStep] = useState<"form" | "summary">("form");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saveLock = useRef(false);

  async function save(setup: PlannerSetup) {
    if (saveLock.current) return;
    saveLock.current = true;
    setSaving(true);
    setError(null);
    try {
      const body = buildPestJobBody(input, planPestJob(setup, input));
      const response = await apiFetch(job ? `/api/pest/todos/${job.id}` : "/api/pest/todos", {
        method: job ? "PUT" : "POST",
        body: JSON.stringify(body)
      });
      if (!response.ok) {
        const reply = (await response.json().catch(() => null)) as { message?: string } | null;
        throw new Error(reply?.message ?? "The plan couldn't be saved. Try again.");
      }
      const when = input.applicationDate ? ` for ${formatJobDate(input.applicationDate, { month: "long", day: "numeric" })}` : "";
      onDone(job ? `Plan updated${when}.` : `${input.applicationType === "spray" ? "Spray" : "Drench"} job planned${when}. It's now in Pest Log.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The plan couldn't be saved. Try again.");
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }

  if (state.status === "loading") return <p className="iosws-status" role="status">Loading planner setup…</p>;
  if (state.status === "error") {
    return (
      <div className={`iosws-notice ${state.forbidden ? "iosws-notice-forbidden" : "iosws-notice-error"}`} role="alert">
        <p>{state.forbidden ? "You don't have access to the planner's setup." : "Couldn't load the planner's setup."}</p>
        {state.forbidden ? null : (
          <button type="button" className="iosws-retry" onClick={() => void refresh()}>
            Try again
          </button>
        )}
        <button type="button" className="iosws-pest-back" onClick={onCancel}>
          ‹ Planned Jobs
        </button>
      </div>
    );
  }
  const setup = state.data;
  return step === "form" ? (
    <PlanForm setup={setup} input={input} onChange={setInput} editing={job !== null} onCancel={onCancel} onReview={() => setStep("summary")} />
  ) : (
    <PlanSummary setup={setup} input={input} editing={job !== null} saving={saving} error={error} onBack={() => setStep("form")} onSave={() => void save(setup)} />
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

type View = { kind: "list" } | { kind: "job"; id: string } | { kind: "new" } | { kind: "edit"; id: string };

export default function PestPlannerPage() {
  const { can } = usePermissions();
  const canEdit = can("pest:edit");
  const { state, refresh } = useWorkspaceResource("pest-planned-jobs", loadJobs);
  const [view, setView] = useState<View>({ kind: "list" });
  const [message, setMessage] = useState<string | null>(null);
  const top = useRef<HTMLDivElement>(null);

  const go = (next: View) => {
    setView(next);
    if (next.kind !== "list") setMessage(null);
    top.current?.scrollIntoView?.({ block: "start" });
  };

  return (
    <div ref={top}>
      <WorkspacePageFrame
        title="Pest Planner"
        subtitle="Planned Jobs, and plans for spray and drench jobs."
        state={state}
        onRefresh={() => void refresh()}
        loadingText="Loading planned jobs…"
        errorText="Couldn't load planned jobs. Check your connection and try again."
        forbiddenText="You don't have access to pest planning."
      >
        {(jobs) => {
          const list = Array.isArray(jobs) ? jobs : [];
          const open = view.kind === "job" || view.kind === "edit" ? list.find((j) => j.id === view.id) ?? null : null;

          if (view.kind === "new" || (view.kind === "edit" && open)) {
            return (
              <PlanEditor
                key={view.kind === "edit" ? view.id : "new"}
                job={view.kind === "edit" ? open : null}
                onCancel={() => go(view.kind === "edit" ? { kind: "job", id: view.id } : { kind: "list" })}
                onDone={(done) => {
                  void refresh();
                  setView({ kind: "list" });
                  setMessage(done);
                }}
              />
            );
          }
          if (view.kind === "job" && open) {
            return <JobDetail job={open} canEdit={canEdit} onBack={() => go({ kind: "list" })} onEdit={() => go({ kind: "edit", id: open.id })} />;
          }

          return (
            <section aria-labelledby="iosws-pest-jobs-title">
              <div className="iosws-pest-head">
                <h3 id="iosws-pest-jobs-title" className="iosws-section-title">
                  Planned Jobs
                </h3>
                {canEdit ? (
                  <button type="button" className="iosws-pest-primary iosws-pest-new" onClick={() => go({ kind: "new" })}>
                    New plan
                  </button>
                ) : null}
              </div>
              {message ? (
                <p className="iosws-notice iosws-pest-saved" role="status">
                  {message}
                </p>
              ) : null}
              {list.length === 0 ? (
                <p className="iosws-empty">No planned jobs. {canEdit ? "Tap New plan to plan a spray or drench." : ""}</p>
              ) : (
                <ul className="iosws-card-list" aria-label="Planned Jobs">
                  {list.map((job) => (
                    <JobCard key={job.id} job={job} onOpen={() => go({ kind: "job", id: job.id })} />
                  ))}
                </ul>
              )}
            </section>
          );
        }}
      </WorkspacePageFrame>
    </div>
  );
}
