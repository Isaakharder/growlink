// Crop Planner → Plant Stages (desktop): start a batch at seeding, log each
// stage's actual date as it happens (the next stage, dated today, is one
// click), correct dates, link a batch to its planting later, and read the
// stage history by crop, variety and batch. Mobile has the same logging
// (MobilePlantStagesPage); both use the shared forms and the same API.
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ModalOverlay } from "../components/ModalOverlay";
import { usePermissions } from "../hooks/usePermissions";
import { BatchDatesForm, BatchDetailsForm, LogStageForm, StartBatchForm } from "../components/plantStages/StageForms";
import { StageHistory } from "../components/plantStages/StageHistory";
import { usePlantStageBatches } from "../components/plantStages/usePlantStageBatches";
import {
  PLANT_STAGES_EDIT_PERMISSIONS,
  STAGES,
  formatStageDate,
  isSkipped,
  stageLabel,
  type PlantStageBatch
} from "../lib/plantStages";

type Dialog =
  | { kind: "start" }
  | { kind: "log"; batch: PlantStageBatch }
  | { kind: "edit"; batch: PlantStageBatch };

type Tab = "batches" | "history";

export function PlantStagesPage() {
  const { canAny } = usePermissions();
  const canEdit = canAny(PLANT_STAGES_EDIT_PERMISSIONS);
  const thisYear = new Date().getFullYear();
  const [tab, setTab] = useState<Tab>("batches");
  const { filters, setFilters, data, loading, error, start, update, remove } = usePlantStageBatches({ season: thisYear, status: "active" });
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const seasons = useMemo(() => {
    const list = new Set([...(data?.seasons ?? []), thisYear]);
    if (filters.season !== "all") list.add(filters.season);
    return Array.from(list).sort((a, b) => b - a);
  }, [data?.seasons, filters.season, thisYear]);

  const today = data?.today ?? new Date().toISOString().slice(0, 10);
  const close = () => setDialog(null);

  async function afterSave(text: string) {
    setMessage(text);
    setActionError(null);
    close();
  }

  async function setStatus(batch: PlantStageBatch, status: "active" | "finished") {
    try {
      await update(batch.id, { status });
      setMessage(`${batch.variety_name} ${batch.label} ${status === "finished" ? "finished" : "reopened"}.`);
      setActionError(null);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Couldn't save the batch.");
    }
  }

  async function removeBatch(batch: PlantStageBatch) {
    if (!window.confirm(`Delete ${batch.variety_name} ${batch.label} and its logged dates? This can't be undone.`)) return;
    try {
      await remove(batch.id);
      setMessage(`${batch.variety_name} ${batch.label} deleted.`);
      setActionError(null);
      close();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Couldn't delete the batch.");
    }
  }

  return (
    <section className="page-shell plant-stages-page">
      <header className="plant-stages-head">
        <div>
          <h1>Plant Stages</h1>
          <p>
            Actual propagation dates for each batch: Seeded, First emerged, Transplanted and Placed in greenhouse. Turn on{" "}
            <strong>Track plant stages</strong> for a variety in <Link to="/setup/varieties">Setup → Varieties</Link>. Planned
            planting dates stay in <Link to="/crop-planner/plants">Plants</Link>.
          </p>
        </div>
        {canEdit && tab === "batches" && data ? (
          <button type="button" className="plant-stages-primary plant-stages-start" onClick={() => setDialog({ kind: "start" })}>
            + Start batch
          </button>
        ) : null}
      </header>

      <div className="plant-stages-tabs" role="tablist" aria-label="Plant Stages views">
        <button type="button" role="tab" aria-selected={tab === "batches"} onClick={() => setTab("batches")}>
          Batches
        </button>
        <button type="button" role="tab" aria-selected={tab === "history"} onClick={() => setTab("history")}>
          Stage history
        </button>
      </div>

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

      {tab === "history" ? (
        <StageHistory initialSeason={filters.season} />
      ) : (
        <section aria-label="Batches">
          <div className="plant-stages-toolbar">
            <label className="plant-stages-filter">
              Season
              <select
                value={String(filters.season)}
                onChange={(e) => setFilters((f) => ({ ...f, season: e.target.value === "all" ? "all" : Number(e.target.value) }))}
              >
                {seasons.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
                <option value="all">All seasons</option>
              </select>
            </label>
            <label className="plant-stages-filter">
              Show
              <select value={filters.status} onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value as typeof f.status }))}>
                <option value="active">Active batches</option>
                <option value="finished">Finished batches</option>
                <option value="all">All batches</option>
              </select>
            </label>
          </div>

          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : null}
          {loading && !data ? <p>Loading…</p> : null}
          {data && data.batches.length === 0 ? (
            <p>
              No {filters.status === "all" ? "" : `${filters.status} `}batches
              {filters.season === "all" ? "" : ` in ${filters.season}`}.
              {canEdit ? " Start one when you seed." : ""}
            </p>
          ) : null}

          {data && data.batches.length > 0 ? (
            <div className="plant-stages-table-wrap">
              <table className="plant-stages-table">
                <thead>
                  <tr>
                    <th scope="col">Variety</th>
                    <th scope="col">Batch</th>
                    {STAGES.map((s) => (
                      <th key={s.key} scope="col">
                        {s.label}
                      </th>
                    ))}
                    <th scope="col">Planting</th>
                    {canEdit ? <th scope="col">Actions</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {data.batches.map((b) => {
                    const name = `${b.variety_name} ${b.label}`;
                    return (
                      <tr key={b.id}>
                        <td>
                          <span className="plant-stages-variety-name">{b.variety_name}</span>
                          {!b.tracking ? <span className="plant-stages-badge">Tracking off</span> : null}
                          <span className="plant-stages-crop-name">{b.crop_name}</span>
                        </td>
                        <th scope="row">
                          {b.label}
                          {filters.season === "all" ? <span className="plant-stages-muted"> · {b.season}</span> : null}
                          {b.status === "finished" ? <span className="plant-stages-muted"> · finished</span> : null}
                        </th>
                        {STAGES.map((s) => (
                          <td key={s.key}>
                            {b[s.key] ? formatStageDate(b[s.key]) : isSkipped(b, s.key) ? <span className="plant-stages-muted">Skipped</span> : ""}
                          </td>
                        ))}
                        <td>{b.planting ? `Planned ${formatStageDate(b.planting.planting_date)}` : <span className="plant-stages-muted">Not linked</span>}</td>
                        {canEdit ? (
                          <td>
                            {b.tracking ? (
                              <div className="row-actions plant-stages-row-actions">
                                {b.next_stage ? (
                                  <button type="button" onClick={() => setDialog({ kind: "log", batch: b })} aria-label={`Log ${stageLabel(b.next_stage)} for ${name}`}>
                                    Log {stageLabel(b.next_stage)}
                                  </button>
                                ) : b.status === "active" ? (
                                  <button type="button" onClick={() => setStatus(b, "finished")} aria-label={`Finish ${name}`}>
                                    Finish
                                  </button>
                                ) : (
                                  <button type="button" onClick={() => setStatus(b, "active")} aria-label={`Reopen ${name}`}>
                                    Reopen
                                  </button>
                                )}
                                <button type="button" className="secondary" onClick={() => setDialog({ kind: "edit", batch: b })} aria-label={`Edit ${name}`}>
                                  Edit
                                </button>
                              </div>
                            ) : (
                              <span className="plant-stages-muted">Read-only</span>
                            )}
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      )}

      {dialog && data ? (
        <ModalOverlay onClose={close} contentClassName="plant-stages-modal" titleId="plant-stages-dialog-title">
          {dialog.kind === "start" ? (
            <>
              <h2 id="plant-stages-dialog-title">Start batch</h2>
              <p className="plant-stages-note">Start it when you seed. Rows and a planting aren't needed yet.</p>
              <StartBatchForm
                varieties={data.varieties}
                today={today}
                onCancel={close}
                onStart={async (body) => {
                  const batch = await start(body);
                  await afterSave(`Started ${batch.variety_name} ${batch.label} (${batch.season}).`);
                }}
              />
            </>
          ) : dialog.kind === "log" ? (
            <>
              <h2 id="plant-stages-dialog-title">
                Log stage · {dialog.batch.variety_name} {dialog.batch.label}
              </h2>
              <LogStageForm
                batch={dialog.batch}
                today={today}
                onCancel={close}
                onSave={async (changes) => {
                  await update(dialog.batch.id, changes);
                  const key = Object.keys(changes)[0] as keyof typeof changes;
                  await afterSave(`${dialog.batch.variety_name} ${dialog.batch.label}: ${STAGES.find((s) => s.key === key)?.label ?? "Stage"} saved.`);
                }}
              />
            </>
          ) : (
            <>
              <h2 id="plant-stages-dialog-title">
                Edit {dialog.batch.variety_name} {dialog.batch.label}
              </h2>
              <h3 className="plant-stages-subhead">Stage dates</h3>
              <BatchDatesForm
                batch={dialog.batch}
                today={today}
                onSave={async (changes) => {
                  await update(dialog.batch.id, changes);
                  await afterSave(`${dialog.batch.variety_name} ${dialog.batch.label}: dates saved.`);
                }}
              />
              <h3 className="plant-stages-subhead">Details</h3>
              <BatchDetailsForm
                batch={dialog.batch}
                onCancel={close}
                onSave={async (changes) => {
                  const saved = await update(dialog.batch.id, changes);
                  await afterSave(`${saved.variety_name} ${saved.label}: details saved.`);
                }}
              />
              <div className="plant-stages-danger-zone">
                {dialog.batch.status === "active" ? (
                  <button type="button" className="secondary" onClick={() => setStatus(dialog.batch, "finished").then(close)}>
                    Finish batch
                  </button>
                ) : (
                  <button type="button" className="secondary" onClick={() => setStatus(dialog.batch, "active").then(close)}>
                    Reopen batch
                  </button>
                )}
                <button type="button" className="danger" onClick={() => removeBatch(dialog.batch)}>
                  Delete batch
                </button>
              </div>
            </>
          )}
        </ModalOverlay>
      ) : null}
    </section>
  );
}
