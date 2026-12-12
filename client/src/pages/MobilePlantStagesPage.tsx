// Mobile → Plant Stages: open an active batch and log its next stage in two
// taps (dated today, changeable), start a batch at seeding, correct dates,
// and link a batch to its planting later. Served on the mobile website and in
// the native apps (it's in the shared mobile routes). Uses the same forms and
// API as desktop Crop Planner → Plant Stages.
import { useState } from "react";
import { usePermissions } from "../hooks/usePermissions";
import { BatchDatesForm, BatchDetailsForm, LogStageForm, StartBatchForm } from "../components/plantStages/StageForms";
import { StageTimeline } from "../components/plantStages/StageHistory";
import { usePlantStageBatches } from "../components/plantStages/usePlantStageBatches";
import { PLANT_STAGES_EDIT_PERMISSIONS, formatStageDate, stageLabel, type BatchChanges, type PlantStageBatch } from "../lib/plantStages";

type Open = { id: string; mode: "log" | "dates" | "details" } | null;

export function MobilePlantStagesPage() {
  const { canAny } = usePermissions();
  const canEdit = canAny(PLANT_STAGES_EDIT_PERMISSIONS);
  const { filters, setFilters, data, loading, error, start, update } = usePlantStageBatches({ season: "all", status: "active" });
  const [open, setOpen] = useState<Open>(null);
  const [starting, setStarting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const today = data?.today ?? new Date().toISOString().slice(0, 10);

  function toggle(id: string, mode: NonNullable<Open>["mode"]) {
    setMessage(null);
    setOpen((o) => (o && o.id === id && o.mode === mode ? null : { id, mode }));
  }

  async function save(batch: PlantStageBatch, changes: BatchChanges, text: string) {
    await update(batch.id, changes);
    setOpen(null);
    setActionError(null);
    setMessage(text);
  }

  async function setStatus(batch: PlantStageBatch, status: "active" | "finished") {
    try {
      await save(batch, { status }, `${batch.variety_name} ${batch.label} ${status === "finished" ? "finished" : "reopened"}.`);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Couldn't save the batch.");
    }
  }

  return (
    <section className="mobile-page mobile-plant-stages">
      <h2>Plant Stages</h2>
      <p>Log the actual date each batch reaches a stage. Leave a stage blank if it was skipped.</p>

      {canEdit && data ? (
        starting ? (
          <div className="mobile-yield-card mobile-plant-stages-card">
            <h3>Start batch</h3>
            <StartBatchForm
              variant="mobile"
              varieties={data.varieties}
              today={today}
              onCancel={() => setStarting(false)}
              onStart={async (body) => {
                const batch = await start(body);
                setStarting(false);
                setMessage(`Started ${batch.variety_name} ${batch.label} (${batch.season}).`);
              }}
            />
          </div>
        ) : (
          <button
            type="button"
            className="plant-stages-primary mobile-plant-stages-start"
            onClick={() => {
              setStarting(true);
              setMessage(null);
            }}
          >
            + Start batch
          </button>
        )
      ) : null}

      {message ? (
        <p className="plant-stages-saved" role="status">
          {message}
        </p>
      ) : null}
      {actionError ? (
        <p className="form-error" role="alert">
          {actionError}
        </p>
      ) : null}

      <div className="mobile-plant-stages-filter" role="group" aria-label="Show batches">
        {(["active", "all"] as const).map((status) => (
          <button
            key={status}
            type="button"
            aria-pressed={filters.status === status}
            onClick={() => setFilters((f) => ({ ...f, status }))}
          >
            {status === "active" ? "Active" : "All batches"}
          </button>
        ))}
      </div>

      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {loading && !data ? <p>Loading…</p> : null}
      {data && data.batches.length === 0 ? (
        <p>{filters.status === "active" ? "No active batches." : "No batches yet."}{canEdit ? " Start one when you seed." : ""}</p>
      ) : null}

      <ul className="mobile-plant-stages-list" role="list">
        {/* Batches with a stage to log first; read-only ones (tracking off) after. */}
        {[...(data?.batches ?? [])].sort((a, b) => Number(!a.tracking) - Number(!b.tracking)).map((b) => {
          const name = `${b.variety_name} ${b.label}`;
          const isOpen = (mode: NonNullable<Open>["mode"]) => open?.id === b.id && open.mode === mode;
          const editable = canEdit && b.tracking;
          return (
            <li key={b.id} className="mobile-yield-card mobile-plant-stages-card">
              <div className="mobile-plant-stages-card-head">
                <h3>{name}</h3>
                <p>
                  {b.crop_name} · {b.season}
                  {b.status === "finished" ? " · finished" : ""}
                </p>
              </div>
              <StageTimeline batch={b} />
              <p className="plant-stages-note">
                {b.planting ? `Planting: planned ${formatStageDate(b.planting.planting_date)}` : "Not linked to a planting yet."}
              </p>
              {!b.tracking ? <p className="plant-stages-note">Track plant stages is off for {b.variety_name}, so this batch is read-only.</p> : null}

              {editable ? (
                <>
                  {b.next_stage ? (
                    <button
                      type="button"
                      className="plant-stages-primary"
                      aria-expanded={isOpen("log")}
                      onClick={() => toggle(b.id, "log")}
                      aria-label={`Log ${stageLabel(b.next_stage)} for ${name}`}
                    >
                      Log {stageLabel(b.next_stage)}
                    </button>
                  ) : b.status === "active" ? (
                    <button type="button" className="plant-stages-primary" onClick={() => setStatus(b, "finished")} aria-label={`Finish ${name}`}>
                      Finish batch
                    </button>
                  ) : (
                    <button type="button" className="plant-stages-secondary" onClick={() => setStatus(b, "active")} aria-label={`Reopen ${name}`}>
                      Reopen batch
                    </button>
                  )}
                  {isOpen("log") ? (
                    <LogStageForm
                      variant="mobile"
                      batch={b}
                      today={today}
                      onCancel={() => setOpen(null)}
                      onSave={(changes) => {
                        const key = Object.keys(changes)[0] as keyof typeof changes;
                        return save(b, changes, `${name}: ${stageLabel(key as Parameters<typeof stageLabel>[0])} saved.`);
                      }}
                    />
                  ) : null}
                  <div className="mobile-plant-stages-more">
                    <button type="button" className="plant-stages-secondary" aria-expanded={isOpen("dates")} onClick={() => toggle(b.id, "dates")} aria-label={`Correct dates for ${name}`}>
                      Correct dates
                    </button>
                    <button type="button" className="plant-stages-secondary" aria-expanded={isOpen("details")} onClick={() => toggle(b.id, "details")} aria-label={`Details for ${name}`}>
                      Details
                    </button>
                  </div>
                  {isOpen("dates") ? (
                    <BatchDatesForm variant="mobile" batch={b} today={today} onCancel={() => setOpen(null)} onSave={(changes) => save(b, changes, `${name}: dates saved.`)} />
                  ) : null}
                  {isOpen("details") ? (
                    <BatchDetailsForm variant="mobile" batch={b} onCancel={() => setOpen(null)} onSave={(changes) => save(b, changes, `${name}: details saved.`)} />
                  ) : null}
                </>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
