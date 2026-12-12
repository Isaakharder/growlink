// The forms desktop and mobile Plant Stages share: log a stage (the next one
// by default, dated today), correct any of a batch's dates, and start a
// batch. Each checks the dates as they are typed (in order, none in the
// future) and the server checks them again when they are saved.
import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import {
  STAGES,
  TRANSPLANTED_HINT,
  datesOf,
  datesProblem,
  formatStageDate,
  loadLinkablePlantings,
  stageLabel,
  type LinkablePlanting,
  type BatchChanges,
  type NewBatch,
  type PlantStageBatch,
  type StageKey,
  type StageVariety
} from "../../lib/plantStages";

type Variant = "desktop" | "mobile";

function stageOptionLabel(key: StageKey, withHint: boolean) {
  return key === "transplanted_on" && withHint ? `${stageLabel(key)} (${TRANSPLANTED_HINT})` : stageLabel(key);
}

function useSubmit<T>(action: (value: T) => Promise<unknown>) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(value: T) {
    setSaving(true);
    setError(null);
    try {
      await action(value);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save.");
      return false;
    } finally {
      setSaving(false);
    }
  }
  return { saving, error, setError, run };
}

/** Log one stage: the next one by default, dated today; any stage can be picked. */
export function LogStageForm({
  batch,
  today,
  onSave,
  onCancel,
  variant = "desktop"
}: {
  batch: PlantStageBatch;
  today: string;
  onSave: (changes: BatchChanges) => Promise<unknown>;
  onCancel?: () => void;
  variant?: Variant;
}) {
  const ids = useId();
  const [stage, setStage] = useState<StageKey>(batch.next_stage ?? "placed_in_greenhouse_on");
  const [date, setDate] = useState(today);
  const { saving, error, run } = useSubmit(onSave);
  const existing = batch[stage];
  const problem = date ? datesProblem({ ...datesOf(batch), [stage]: date }, today) : "Choose a date.";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (problem) return;
    await run({ [stage]: date });
  }

  return (
    <form className={`plant-stages-form plant-stages-form--${variant}`} onSubmit={submit} noValidate>
      <label htmlFor={`${ids}-stage`}>Stage</label>
      <select id={`${ids}-stage`} value={stage} onChange={(e) => setStage(e.target.value as StageKey)}>
        {STAGES.map((s) => (
          <option key={s.key} value={s.key}>
            {stageOptionLabel(s.key, true)}
            {batch[s.key] ? ` — ${formatStageDate(batch[s.key])}` : ""}
          </option>
        ))}
      </select>
      <label htmlFor={`${ids}-date`}>Date</label>
      <input id={`${ids}-date`} type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} required />
      {existing ? (
        <p className="plant-stages-note">
          {stageLabel(stage)} is logged as {formatStageDate(existing)}; saving replaces it.
        </p>
      ) : null}
      {problem && date ? (
        <p className="plant-stages-warning" role="alert">
          {problem}
        </p>
      ) : null}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="plant-stages-actions">
        <button type="submit" className="plant-stages-primary" disabled={saving || Boolean(problem)}>
          {saving ? "Saving…" : `Save ${stageLabel(stage)}`}
        </button>
        {onCancel ? (
          <button type="button" className="plant-stages-secondary" onClick={onCancel}>
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  );
}

/** Correct a batch's dates: change any of them, or clear one (a skipped or unknown stage). */
export function BatchDatesForm({
  batch,
  today,
  onSave,
  onCancel,
  variant = "desktop"
}: {
  batch: PlantStageBatch;
  today: string;
  onSave: (changes: BatchChanges) => Promise<unknown>;
  onCancel?: () => void;
  variant?: Variant;
}) {
  const ids = useId();
  const [dates, setDates] = useState(() => datesOf(batch));
  const { saving, error, run } = useSubmit(onSave);
  const changed = STAGES.filter((s) => (dates[s.key] ?? null) !== (batch[s.key] ?? null));
  const problem = datesProblem(dates, today);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (problem || changed.length === 0) return;
    await run(Object.fromEntries(changed.map((s) => [s.key, dates[s.key] || null])) as BatchChanges);
  }

  return (
    <form className={`plant-stages-form plant-stages-form--${variant}`} onSubmit={submit} noValidate>
      <p className="plant-stages-note">Leave a stage blank if it was skipped or the date wasn't recorded.</p>
      {STAGES.map((s) => (
        <div key={s.key} className="plant-stages-date-row">
          <label htmlFor={`${ids}-${s.key}`}>{stageOptionLabel(s.key, variant === "desktop")}</label>
          <div className="plant-stages-date-input">
            <input
              id={`${ids}-${s.key}`}
              type="date"
              value={dates[s.key] ?? ""}
              max={today}
              onChange={(e) => setDates((d) => ({ ...d, [s.key]: e.target.value || null }))}
            />
            {dates[s.key] ? (
              <button
                type="button"
                className="plant-stages-secondary"
                onClick={() => setDates((d) => ({ ...d, [s.key]: null }))}
                aria-label={`Clear ${s.label}`}
              >
                Clear
              </button>
            ) : null}
          </div>
        </div>
      ))}
      {problem ? (
        <p className="plant-stages-warning" role="alert">
          {problem}
        </p>
      ) : null}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="plant-stages-actions">
        <button type="submit" className="plant-stages-primary" disabled={saving || Boolean(problem) || changed.length === 0}>
          {saving ? "Saving…" : "Save dates"}
        </button>
        {onCancel ? (
          <button type="button" className="plant-stages-secondary" onClick={onCancel}>
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  );
}

/** Start a batch at seeding (or with no date yet): no rows or planting needed. */
export function StartBatchForm({
  varieties,
  today,
  onStart,
  onCancel,
  variant = "desktop"
}: {
  varieties: StageVariety[];
  today: string;
  onStart: (body: NewBatch) => Promise<unknown>;
  onCancel?: () => void;
  variant?: Variant;
}) {
  const ids = useId();
  const tracked = useMemo(
    () =>
      varieties
        .filter((v) => v.track_stages && v.status === "active")
        .sort((a, b) => a.crop_name.localeCompare(b.crop_name) || a.name.localeCompare(b.name)),
    [varieties]
  );
  const crops = useMemo(() => Array.from(new Set(tracked.map((v) => v.crop_name))), [tracked]);
  const [pickedVariety, setVarietyId] = useState(tracked[0]?.id ?? "");
  const varietyId = tracked.some((v) => v.id === pickedVariety) ? pickedVariety : tracked[0]?.id ?? "";
  const [seeded, setSeeded] = useState(today);
  const [season, setSeason] = useState(today.slice(0, 4));
  const [seasonTouched, setSeasonTouched] = useState(false);
  const [label, setLabel] = useState("");
  const { saving, error, setError, run } = useSubmit(onStart);

  const problem = seeded ? datesProblem({ seeded_on: seeded, first_emerged_on: null, transplanted_on: null, placed_in_greenhouse_on: null }, today) : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!varietyId) {
      setError("Choose a variety.");
      return;
    }
    const year = Number(season);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      setError("Season must be a year, like 2026.");
      return;
    }
    if (problem) return;
    await run({ variety_id: varietyId, season: year, seeded_on: seeded || null, ...(label.trim() ? { label: label.trim() } : {}) });
  }

  if (tracked.length === 0) {
    return (
      <div className={`plant-stages-form plant-stages-form--${variant}`}>
        <p className="plant-stages-note">
          No variety tracks plant stages yet. Turn on <strong>Track plant stages</strong> for a variety in Setup → Varieties.
        </p>
        {onCancel ? (
          <div className="plant-stages-actions">
            <button type="button" className="plant-stages-secondary" onClick={onCancel}>
              Close
            </button>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <form className={`plant-stages-form plant-stages-form--${variant}`} onSubmit={submit} noValidate>
      <label htmlFor={`${ids}-variety`}>Variety</label>
      <select id={`${ids}-variety`} value={varietyId} onChange={(e) => setVarietyId(e.target.value)}>
        {crops.map((crop) => (
          <optgroup key={crop} label={crop}>
            {tracked
              .filter((v) => v.crop_name === crop)
              .map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
          </optgroup>
        ))}
      </select>
      <label htmlFor={`${ids}-seeded`}>Seeded</label>
      <div className="plant-stages-date-input">
        <input
          id={`${ids}-seeded`}
          type="date"
          value={seeded}
          max={today}
          onChange={(e) => {
            setSeeded(e.target.value);
            if (!seasonTouched && e.target.value) setSeason(e.target.value.slice(0, 4));
          }}
        />
        {seeded ? (
          <button type="button" className="plant-stages-secondary" onClick={() => setSeeded("")} aria-label="Clear Seeded">
            Clear
          </button>
        ) : null}
      </div>
      {!seeded ? <p className="plant-stages-note">No seeding date: you can add it later.</p> : null}
      <label htmlFor={`${ids}-season`}>Season</label>
      <input
        id={`${ids}-season`}
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        value={season}
        onChange={(e) => {
          setSeasonTouched(true);
          setSeason(e.target.value);
        }}
      />
      <label htmlFor={`${ids}-label`}>Batch name (optional)</label>
      <input
        id={`${ids}-label`}
        type="text"
        value={label}
        maxLength={60}
        placeholder="Batch 1, Batch 2… if left blank"
        onChange={(e) => setLabel(e.target.value)}
      />
      {problem ? (
        <p className="plant-stages-warning" role="alert">
          {problem}
        </p>
      ) : null}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="plant-stages-actions">
        <button type="submit" className="plant-stages-primary" disabled={saving || Boolean(problem)}>
          {saving ? "Starting…" : "Start batch"}
        </button>
        {onCancel ? (
          <button type="button" className="plant-stages-secondary" onClick={onCancel}>
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  );
}

/**
 * A batch's name and season, and its planting: a batch is often started
 * before rows are assigned, and linked to its variety's planting later.
 */
export function BatchDetailsForm({
  batch,
  onSave,
  onCancel,
  variant = "desktop"
}: {
  batch: PlantStageBatch;
  onSave: (changes: BatchChanges) => Promise<unknown>;
  onCancel?: () => void;
  variant?: Variant;
}) {
  const ids = useId();
  const [label, setLabel] = useState(batch.label);
  const [season, setSeason] = useState(String(batch.season));
  const [plantingId, setPlantingId] = useState(batch.planting_id ?? "");
  const [plantings, setPlantings] = useState<LinkablePlanting[] | null>(null);
  const [plantingsError, setPlantingsError] = useState<string | null>(null);
  const { saving, error, setError, run } = useSubmit(onSave);

  useEffect(() => {
    let live = true;
    loadLinkablePlantings(batch.id)
      .then((list) => live && setPlantings(list))
      .catch((e: unknown) => live && setPlantingsError(e instanceof Error ? e.message : "Couldn't load plantings."));
    return () => {
      live = false;
    };
  }, [batch.id]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const year = Number(season);
    if (!label.trim()) {
      setError("Batch name is required.");
      return;
    }
    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      setError("Season must be a year, like 2026.");
      return;
    }
    const changes: BatchChanges = {};
    if (label.trim() !== batch.label) changes.label = label.trim();
    if (year !== batch.season) changes.season = year;
    if ((plantingId || null) !== batch.planting_id) changes.planting_id = plantingId || null;
    if (Object.keys(changes).length === 0) {
      onCancel?.();
      return;
    }
    await run(changes);
  }

  return (
    <form className={`plant-stages-form plant-stages-form--${variant}`} onSubmit={submit} noValidate>
      <label htmlFor={`${ids}-label`}>Batch name</label>
      <input id={`${ids}-label`} type="text" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} />
      <label htmlFor={`${ids}-season`}>Season</label>
      <input id={`${ids}-season`} type="text" inputMode="numeric" pattern="[0-9]*" value={season} onChange={(e) => setSeason(e.target.value)} />
      <label htmlFor={`${ids}-planting`}>Planting</label>
      <select
        id={`${ids}-planting`}
        value={plantingId}
        onChange={(e) => setPlantingId(e.target.value)}
        disabled={plantings === null && !plantingsError}
        aria-describedby={`${ids}-planting-hint`}
      >
        <option value="">Not linked yet</option>
        {batch.planting && !plantings?.some((p) => p.id === batch.planting?.id) ? (
          <option value={batch.planting.id}>Planned {formatStageDate(batch.planting.planting_date)}</option>
        ) : null}
        {(plantings ?? []).map((p) => (
          <option key={p.id} value={p.id}>
            Planned {formatStageDate(p.planting_date)}
            {p.pull_out_date ? ` – ${formatStageDate(p.pull_out_date)}` : ""}
          </option>
        ))}
      </select>
      <p id={`${ids}-planting-hint`} className="plant-stages-note">
        {plantingsError
          ? plantingsError
          : plantings && plantings.length === 0
            ? `${batch.variety_name} has no plantings yet. Add one in Crop Planner → Plants, then link it here.`
            : `${batch.variety_name}'s plantings, by planned planting date. The batch's own dates stay as logged.`}
      </p>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="plant-stages-actions">
        <button type="submit" className="plant-stages-primary" disabled={saving}>
          {saving ? "Saving…" : "Save details"}
        </button>
        {onCancel ? (
          <button type="button" className="plant-stages-secondary" onClick={onCancel}>
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  );
}
