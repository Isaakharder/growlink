import { useEffect, useState } from "react";
import { apiFetch } from "../lib/api";
import { COLOR_STROKES, type VarietyColor } from "../lib/dashboard/yieldByColor";

// Daily Yield (desktop): this week's projection from mobile bin sampling,
// moved here from the Dashboard, with each variety's projected kg split by
// the size mix of that variety's own latest saved harvest. Raw samples are
// still available below, collapsed.

const PROJECTION_URL = "/api/daily-yield/projection";
const SAMPLES_URL = "/api/daily-yield-samples";
const RECOMMENDED_MINIMUM_SAMPLE_COUNT = 4;

type SizeBreakdownSource = { year: number; week: number; packedDate: string | null };

type SizeBreakdownRow = {
  kind: "size" | "unknown_size" | "not_sized";
  sizeId: string | null;
  name: string;
  share: number;
  sharePercent: number;
  projectedKg: number;
  projectedKgRounded: number;
};

export type ProjectedSizeBreakdown =
  | { status: "available"; source: SizeBreakdownSource; rows: SizeBreakdownRow[] }
  | {
      status: "unavailable";
      reason: "no_harvest" | "no_size_breakdown" | "zero_total" | "latest_in_pieces";
      source: SizeBreakdownSource | null;
    };

type YieldProjectionEntry = {
  varietyId: string;
  varietyName: string;
  color: string;
  projectedKg: number;
  projectedCases: number;
  sampledRowCount: number;
  lastSampleDate: string;
  lastUpdatedAt: string;
  lastEnteredByName: string | null;
  lastEnteredByInitials: string | null;
  sizeBreakdown?: ProjectedSizeBreakdown;
};

type YieldProjectionSummary =
  | { hasProjection: false }
  | {
      hasProjection: true;
      sessionYear: number;
      sessionWeek: number;
      sampledRowCount: number;
      byVariety: YieldProjectionEntry[];
      byColor: Array<{ color: string; totalCases: number }>;
      grandTotal: number;
    };

type DailyYieldSampleRow = {
  id: string;
  varietyId: string;
  varietyName: string;
  varietyColor: string | null;
  phaseName: string | null;
  rowLabel: string | null;
  rowNumber: number | null;
  sampleDate: string;
  sessionYear: number;
  sessionWeek: number;
  binFillPercent: number | null;
  kgPerFullBin: number | null;
  kgPerCase: number | null;
  calculatedSampleKg: number | null;
  calculatedKgPerStem: number | null;
  createdAt: string;
  enteredByName: string | null;
  enteredByInitials: string | null;
};

function formatNumber(value: number | null, digits = 2): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return value.toFixed(digits);
}

function formatSampleTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const datePart = date.toLocaleDateString(undefined, { month: "long", day: "numeric" });
  const timePart = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return `${datePart} at ${timePart}`;
}

/** A calendar date (YYYY-MM-DD) shown as written, never shifted by the viewer's time zone. */
function formatCalendarDate(isoDate: string): string {
  const [y, m, d] = isoDate.slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return isoDate;
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function formatSource(source: SizeBreakdownSource): string {
  const week = `Week ${source.week}, ${source.year}`;
  return source.packedDate ? `${week} (last packed ${formatCalendarDate(source.packedDate)})` : week;
}

function unavailableDetail(breakdown: Extract<ProjectedSizeBreakdown, { status: "unavailable" }>): string {
  const harvest = breakdown.source ? `The latest harvest, ${formatSource(breakdown.source)},` : "The latest harvest";
  switch (breakdown.reason) {
    case "no_harvest":
      return "No harvest has been saved for this variety yet.";
    case "no_size_breakdown":
      return `${harvest} has no sizes recorded.`;
    case "zero_total":
      return `${harvest} has no kg recorded.`;
    case "latest_in_pieces":
      return `${harvest} was recorded in pieces, not kg.`;
  }
}

function SizeBreakdown({ entry }: { entry: YieldProjectionEntry }) {
  const breakdown = entry.sizeBreakdown;
  if (!breakdown) return null;

  if (breakdown.status === "unavailable") {
    return (
      <div className="dyp-size-breakdown" aria-label={`Projected kg by size for ${entry.varietyName}`} role="group">
        <p className="dyp-size-title">Projected kg by size</p>
        <p className="dyp-size-unavailable">Size breakdown unavailable</p>
        <p className="dyp-size-source">{unavailableDetail(breakdown)}</p>
      </div>
    );
  }

  const totalRounded = breakdown.rows.reduce((sum, row) => sum + row.projectedKgRounded, 0);

  return (
    <div className="dyp-size-breakdown" aria-label={`Projected kg by size for ${entry.varietyName}`} role="group">
      <p className="dyp-size-title">
        Projected kg by size <span className="dyp-projection-tag">Projection</span>
      </p>
      <table className="dyp-size-table">
        <thead>
          <tr>
            <th scope="col">Size</th>
            <th scope="col">Share</th>
            <th scope="col">Projected kg</th>
          </tr>
        </thead>
        <tbody>
          {breakdown.rows.map((row) => (
            <tr key={row.sizeId ?? row.kind} className={row.kind === "size" ? undefined : "dyp-size-row-muted"}>
              <td>{row.name}</td>
              <td>{row.sharePercent.toFixed(1)}%</td>
              <td>{row.projectedKgRounded.toLocaleString()} kg</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td>Total projected</td>
            <td>100.0%</td>
            <td>{totalRounded.toLocaleString()} kg</td>
          </tr>
        </tfoot>
      </table>
      <p className="dyp-size-source">Size mix from latest harvest: {formatSource(breakdown.source)}</p>
    </div>
  );
}

function ProjectionCard({ projection }: { projection: Extract<YieldProjectionSummary, { hasProjection: true }> }) {
  return (
    <div className="coming-soon-card dashboard-daily-yield-projection-card">
      <h2>Daily Yield Projection</h2>
      <p className="dashboard-section-subtitle">
        Estimated cases from mobile bin sampling — Week {projection.sessionWeek}, {projection.sessionYear}.
        Not recorded/actual yield. Projected kg by size applies each variety&apos;s own latest saved harvest size mix
        to its projected kg.
      </p>

      <div className="dashboard-daily-yield-projection-grid">
        {projection.byVariety.map((entry) => {
          const isProjectionReady = entry.sampledRowCount >= RECOMMENDED_MINIMUM_SAMPLE_COUNT;
          const rowsNeeded = RECOMMENDED_MINIMUM_SAMPLE_COUNT - entry.sampledRowCount;

          return (
            <div
              key={entry.varietyId}
              className="dyp-card"
              data-testid={`dyp-card-${entry.varietyId}`}
              style={{ borderLeftColor: COLOR_STROKES[entry.color as VarietyColor] ?? "#5c6b66" }}
            >
              <div className="dyp-card-header">
                <span className={`color-badge ${entry.color}`}>{entry.varietyName}</span>
                <span className="dyp-card-sample-count">
                  {entry.sampledRowCount} sampled {entry.sampledRowCount === 1 ? "row" : "rows"}
                </span>
              </div>

              <div className="dyp-card-metrics">
                <div className="dyp-card-metric">
                  <span className="dyp-card-metric-value">{Math.round(entry.projectedKg).toLocaleString()} kg</span>
                  <span className="dyp-card-metric-label">Projected kg</span>
                </div>
                <div className="dyp-card-metric">
                  <span className="dyp-card-metric-value">
                    {Math.round(entry.projectedCases).toLocaleString()} cases
                  </span>
                  <span className="dyp-card-metric-label">Projected cases</span>
                </div>
              </div>

              {isProjectionReady ? (
                <p className="dyp-card-status dyp-card-status-ready">✓ Projection Ready</p>
              ) : (
                <p className="dyp-card-status dyp-card-status-preliminary">
                  ⚠ Preliminary Projection
                  <br />
                  Sample {rowsNeeded} more {rowsNeeded === 1 ? "row" : "rows"} for a more reliable estimate.
                </p>
              )}

              <SizeBreakdown entry={entry} />

              <p className="dyp-card-meta">
                Last sample: {entry.lastUpdatedAt ? formatSampleTimestamp(entry.lastUpdatedAt) : "—"}
                {entry.lastEnteredByName ? ` · ${entry.lastEnteredByName}` : ""}
              </p>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function SamplesTable({ samples }: { samples: DailyYieldSampleRow[] }) {
  if (samples.length === 0) {
    return <p style={{ color: "var(--text-muted)" }}>No Daily Yield samples have been submitted yet.</p>;
  }
  return (
    <div className="varieties-table-wrapper">
      <table className="varieties-table">
        <thead>
          <tr>
            <th>Sample Date</th>
            <th>Variety</th>
            <th>Row / Line</th>
            <th>Bin Fill %</th>
            <th>Sample kg</th>
            <th>kg / stem</th>
            <th>Week</th>
            <th>Entered By</th>
            <th>Created</th>
          </tr>
        </thead>
        <tbody>
          {samples.map((sample) => (
            <tr key={sample.id}>
              <td>{sample.sampleDate}</td>
              <td>{sample.varietyName}</td>
              <td>
                {sample.rowLabel ?? (sample.rowNumber !== null ? `Row ${sample.rowNumber}` : "—")}
                {sample.phaseName ? ` (${sample.phaseName})` : ""}
              </td>
              <td>{sample.binFillPercent !== null ? `${formatNumber(sample.binFillPercent, 0)}%` : "—"}</td>
              <td>{formatNumber(sample.calculatedSampleKg)}</td>
              <td>{formatNumber(sample.calculatedKgPerStem, 3)}</td>
              <td>
                {sample.sessionWeek}/{sample.sessionYear}
              </td>
              <td>
                {sample.enteredByName
                  ? `${sample.enteredByName}${sample.enteredByInitials ? ` (${sample.enteredByInitials})` : ""}`
                  : "—"}
              </td>
              <td>{new Date(sample.createdAt).toLocaleString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DailyYieldPage() {
  const [projection, setProjection] = useState<YieldProjectionSummary | null>(null);
  const [projectionError, setProjectionError] = useState<string | null>(null);
  const [samples, setSamples] = useState<DailyYieldSampleRow[] | null>(null);
  const [samplesError, setSamplesError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    async function loadProjection() {
      try {
        const res = await apiFetch(PROJECTION_URL);
        if (!res.ok) throw new Error(`Failed to load the Daily Yield projection (${res.status})`);
        const data = (await res.json()) as YieldProjectionSummary;
        if (active) setProjection(data);
      } catch (err) {
        if (active) setProjectionError(err instanceof Error ? err.message : "Failed to load the Daily Yield projection");
      }
    }

    async function loadSamples() {
      try {
        const res = await apiFetch(SAMPLES_URL);
        if (!res.ok) throw new Error(`Failed to load daily yield samples (${res.status})`);
        const data = (await res.json()) as DailyYieldSampleRow[];
        if (active) setSamples(data);
      } catch (err) {
        if (active) setSamplesError(err instanceof Error ? err.message : "Failed to load daily yield samples");
      }
    }

    void loadProjection();
    void loadSamples();
    return () => {
      active = false;
    };
  }, []);

  return (
    <section className="page-shell">
      <header>
        <h1>Daily Yield</h1>
        <p>
          This week&apos;s projection from mobile Daily Yield bin sampling. Projections are estimates — they are not
          recorded/actual harvested kg.
        </p>
      </header>

      {projectionError ? <p className="form-error">{projectionError}</p> : null}
      {!projection && !projectionError ? <p>Loading…</p> : null}
      {projection && projection.hasProjection ? <ProjectionCard projection={projection} /> : null}
      {projection && !projection.hasProjection ? (
        <div className="coming-soon-card dashboard-daily-yield-projection-card">
          <h2>Daily Yield Projection</h2>
          <p className="dashboard-section-subtitle">
            No projection for this week yet. It appears once this week&apos;s bin samples are submitted from mobile
            Daily Yield and a kg per case or kg per bin is set.
          </p>
        </div>
      ) : null}

      <details className="daily-yield-samples">
        <summary>Raw samples{samples ? ` (${samples.length})` : ""}</summary>
        <p className="dashboard-section-subtitle">
          Bin-sampling entries submitted through the mobile Daily Yield tool, newest first. These are the inputs to the
          projection — not recorded/actual harvested yield.
        </p>
        {samplesError ? <p className="form-error">{samplesError}</p> : null}
        {!samples && !samplesError ? <p>Loading…</p> : null}
        {samples ? <SamplesTable samples={samples} /> : null}
      </details>
    </section>
  );
}
