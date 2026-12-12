// Stage history: one line per batch, grouped by crop and variety, for one
// season or all. Batches of the same variety sit on their own lines next to
// each other, so they can be compared without being averaged together.
// A duration is blank when either of its dates is missing.
import { useEffect, useId, useState } from "react";
import {
  STAGES,
  formatDays,
  formatStageDate,
  isSkipped,
  loadStageReport,
  type PlantStageBatch,
  type StageReport
} from "../../lib/plantStages";

/** A batch's four stages as a compact list: date, "Skipped", or "Not yet". */
export function StageTimeline({ batch }: { batch: PlantStageBatch }) {
  return (
    <ol className="plant-stages-timeline">
      {STAGES.map((s) => {
        const date = batch[s.key];
        const skipped = isSkipped(batch, s.key);
        return (
          <li key={s.key} className={date ? "is-done" : skipped ? "is-skipped" : "is-pending"}>
            <span className="plant-stages-timeline-label">{s.label}</span>
            <span className="plant-stages-timeline-date">{date ? formatStageDate(date) : skipped ? "Skipped" : "Not yet"}</span>
          </li>
        );
      })}
    </ol>
  );
}

export function StageHistory({ initialSeason }: { initialSeason?: number | "all" }) {
  const ids = useId();
  const [season, setSeason] = useState<number | "all">(initialSeason ?? new Date().getFullYear());
  const [report, setReport] = useState<StageReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let live = true;
    setLoading(true);
    loadStageReport(season)
      .then((r) => {
        if (!live) return;
        setReport(r);
        setError(null);
      })
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : "Couldn't load the stage history."))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [season]);

  const seasons = Array.from(new Set([...(report?.seasons ?? []), ...(season === "all" ? [] : [season])])).sort((a, b) => b - a);
  const empty = report && report.crops.length === 0;

  return (
    <section className="plant-stages-history" aria-labelledby={`${ids}-title`}>
      <div className="plant-stages-toolbar">
        <h2 id={`${ids}-title`}>Stage history</h2>
        <label className="plant-stages-filter">
          Season
          <select value={String(season)} onChange={(e) => setSeason(e.target.value === "all" ? "all" : Number(e.target.value))}>
            {seasons.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
            <option value="all">All seasons</option>
          </select>
        </label>
      </div>
      <p className="plant-stages-note">
        Actual dates logged for each batch. Planned planting dates come from the linked planting and are shown separately.
        A blank duration means one of its dates wasn't logged.
      </p>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {loading && !report ? <p>Loading…</p> : null}
      {empty ? <p>No batches{season === "all" ? "" : ` in ${season}`} yet.</p> : null}
      {report?.crops.map((crop) => (
        <section key={crop.product_code ?? "none"} className="plant-stages-crop">
          <h3>{crop.crop_name ?? "Other"}</h3>
          {crop.varieties.map((variety) => (
            <div key={variety.variety_id} className="plant-stages-variety">
              <h4>
                {variety.variety_name}
                {!variety.tracking ? <span className="plant-stages-badge">Tracking off</span> : null}
              </h4>
              <div className="plant-stages-table-wrap">
                <table className="plant-stages-table plant-stages-report-table">
                  <caption className="visually-hidden">
                    {variety.variety_name} batches{season === "all" ? "" : `, ${season}`}
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Batch</th>
                      {season === "all" ? <th scope="col">Season</th> : null}
                      {STAGES.map((s) => (
                        <th key={s.key} scope="col">
                          {s.label}
                        </th>
                      ))}
                      <th scope="col" className="plant-stages-num">Days to first emergence</th>
                      <th scope="col" className="plant-stages-num">Emergence to transplant</th>
                      <th scope="col" className="plant-stages-num">Seeding to greenhouse</th>
                      <th scope="col">Planned planting</th>
                    </tr>
                  </thead>
                  <tbody>
                    {variety.batches.map((b) => (
                      <tr key={b.id}>
                        <th scope="row">
                          {b.label}
                          {b.status === "finished" ? <span className="plant-stages-muted"> · finished</span> : null}
                        </th>
                        {season === "all" ? <td>{b.season}</td> : null}
                        {STAGES.map((s) => (
                          <td key={s.key}>{formatStageDate(b[s.key])}</td>
                        ))}
                        <td className="plant-stages-num">{formatDays(b.days_to_emergence)}</td>
                        <td className="plant-stages-num">{formatDays(b.days_emergence_to_transplant)}</td>
                        <td className="plant-stages-num">{formatDays(b.days_seeding_to_greenhouse)}</td>
                        <td>{b.planting ? formatStageDate(b.planting.planting_date) : ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </section>
      ))}
    </section>
  );
}
