import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ModalOverlay } from "../../components/ModalOverlay";
import { formatWeekAxisTick } from "../../components/charts/weekAxis";
import { apiFetch } from "../../lib/api";
import type { AreaFootprints } from "../../lib/yieldAnalytics/farmKgPerM2";
import {
  analyzeYieldAnalytics,
  createWeekOptions,
  formatAvgFruitWeight,
  formatKgPerM2,
  formatWastePct,
  formatWholePercent,
  getCurrentWeek,
  getWeekFilterLabel,
  parseVarietyMeta,
  roundTo,
  type AnalyticsRow,
  type AnalyticsSummary,
  type ChartPoint,
  type ChartSeries,
  type PieceRow,
  type WasteImport,
  type WeekFilter,
  type WeekFilterMode,
  type YieldAnalyticsData,
  type YieldAnalyticsResult,
  type YieldEntry,
  type YieldSize
} from "../../lib/yieldAnalytics/varietyAnalytics";
import { getWorkspaceJson, useWorkspaceResource } from "./workspaceData";
import { WorkspacePageFrame } from "./WorkspacePageFrame";

// Compact Yield: desktop Yield Analytics' Variety Summary and trend charts,
// for a phone. Every figure comes from analyzeYieldAnalytics() — the same
// shared calculation the desktop page calls — over the same endpoints, so
// for the same crop and period the numbers are identical. Only the layout
// differs: a card per variety instead of a table, and charts that open
// full screen (portrait) from buttons.

// ---------------------------------------------------------------------------
// Data: the desktop page's loads
// ---------------------------------------------------------------------------

type YieldPageData = YieldAnalyticsData & {
  /** The variety list (names, areas) couldn't be read: kg/m² shows "-" as on desktop, with a note. */
  varietiesUnavailable: boolean;
};

/** A secondary load, as desktop treats it: anything but a 2xx JSON reply means "not available". */
async function optionalJson<T>(path: string): Promise<T | null> {
  try {
    const response = await apiFetch(path);
    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    return null;
  }
}

async function loadYieldAnalytics(): Promise<YieldPageData> {
  // Summary and entries are required (desktop fails without them); the rest
  // only narrow what can be shown.
  const [summary, entries, varieties, wasteImports, areaFootprints] = await Promise.all([
    getWorkspaceJson<AnalyticsSummary>("/api/yield-analytics/summary"),
    // units=all: piece counts too, kept apart from kg by the shared calculation.
    getWorkspaceJson<YieldEntry[]>("/api/yield-entries?units=all"),
    optionalJson<Array<{ id: string; name: string; area_m2: unknown; color: unknown; case_kg: unknown }>>("/api/varieties"),
    optionalJson<WasteImport[]>("/api/waste-imports"),
    optionalJson<AreaFootprints>("/api/yield-analytics/area-footprints")
  ]);
  return {
    summary,
    entries: Array.isArray(entries) ? entries : [],
    varieties: Array.isArray(varieties) ? parseVarietyMeta(varieties) : [],
    wasteImports: Array.isArray(wasteImports) ? wasteImports : [],
    areaFootprints,
    varietiesUnavailable: !Array.isArray(varieties)
  };
}

// ---------------------------------------------------------------------------
// Filters — the desktop page's Crop, Year, Filter mode and Week / From–To
// ---------------------------------------------------------------------------

type Selection = { cropCode: string | null; filter: WeekFilter };

function defaultSelection(): Selection {
  // The desktop page's defaults.
  const year = new Date().getFullYear();
  return { cropCode: null, filter: { year, mode: "full-year", singleWeek: getCurrentWeek(year), fromWeek: 1, toWeek: getCurrentWeek(year) } };
}

const MODE_LABELS: Record<WeekFilterMode, string> = { "full-year": "Full Year", "single-week": "Single Week", "week-range": "Week Range" };

function YieldFilters({
  analytics,
  selection,
  onChange
}: {
  analytics: YieldAnalyticsResult;
  selection: Selection;
  onChange: (next: Selection) => void;
}) {
  const id = useId();
  const { filter } = selection;
  const weekOptions = useMemo(() => createWeekOptions(filter.year), [filter.year]);
  // The selected year stays listed even when another crop has no entries in it.
  const years = Array.from(new Set([filter.year, ...analytics.yearOptions])).sort((a, b) => b - a);
  const setFilter = (next: Partial<WeekFilter>) => onChange({ ...selection, filter: { ...filter, ...next } });

  const weekSelect = (label: string, key: "singleWeek" | "fromWeek" | "toWeek") => (
    <div className="iosws-yield-field">
      <label htmlFor={`${id}-${key}`}>{label}</label>
      <select id={`${id}-${key}`} value={filter[key]} onChange={(e) => setFilter({ [key]: Number(e.target.value) })}>
        {weekOptions.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );

  return (
    <div className="iosws-yield-filters" role="group" aria-label="Filters">
      {analytics.crops.length > 1 ? (
        <div className="iosws-yield-field">
          <label htmlFor={`${id}-crop`}>Crop</label>
          <select id={`${id}-crop`} value={analytics.cropCode ?? ""} onChange={(e) => onChange({ ...selection, cropCode: e.target.value })}>
            {analytics.crops.map((crop) => (
              <option key={crop.code} value={crop.code}>
                {crop.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <div className="iosws-yield-field">
        <label htmlFor={`${id}-year`}>Year</label>
        <select
          id={`${id}-year`}
          value={filter.year}
          onChange={(e) =>
            // As desktop: a new year keeps the chosen weeks within 1–53.
            setFilter({
              year: Number(e.target.value),
              singleWeek: Math.min(Math.max(filter.singleWeek, 1), 53),
              fromWeek: Math.min(Math.max(filter.fromWeek, 1), 53),
              toWeek: Math.min(Math.max(filter.toWeek, 1), 53)
            })
          }
        >
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </div>
      <div className="iosws-yield-field">
        <label htmlFor={`${id}-mode`}>Weeks</label>
        <select id={`${id}-mode`} value={filter.mode} onChange={(e) => setFilter({ mode: e.target.value as WeekFilterMode })}>
          {(Object.keys(MODE_LABELS) as WeekFilterMode[]).map((m) => (
            <option key={m} value={m}>
              {MODE_LABELS[m]}
            </option>
          ))}
        </select>
      </div>
      {filter.mode === "single-week" ? weekSelect("Week", "singleWeek") : null}
      {filter.mode === "week-range" ? (
        <>
          {weekSelect("From week", "fromWeek")}
          {weekSelect("To week", "toWeek")}
        </>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Charts — the desktop page's three trend charts, full screen in portrait
// ---------------------------------------------------------------------------

type ChartId = "kgm2" | "afw" | "pcsm2";

// Titles, axis labels and decimals as on the desktop charts.
const CHARTS: Record<ChartId, { title: string; button: string; axisLabel: string; tickDecimals: number; valueDecimals: number; unit: string }> = {
  kgm2: { title: "kg / m² Over Time", button: "kg/m²", axisLabel: "kg / m²", tickDecimals: 2, valueDecimals: 3, unit: " kg/m²" },
  afw: { title: "Average Fruit Weight Over Time", button: "Avg FW", axisLabel: "Avg fruit weight (g)", tickDecimals: 1, valueDecimals: 1, unit: " g" },
  pcsm2: { title: "Pieces / m² Over Time", button: "Pieces/m²", axisLabel: "pieces / m²", tickDecimals: 1, valueDecimals: 2, unit: " pcs/m²" }
};

// The desktop charts' colours, in the same order, so a variety has the same line colour on both.
const LINE_COLORS = ["#0f7660", "#2563eb", "#d97706", "#dc2626", "#7c3aed", "#0891b2", "#be185d", "#65a30d"];

const prefersReducedMotion =
  typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** "W41 2026" (a chart point's label) → "Week 41, 2026". */
function weekLabel(label: unknown): string {
  const match = /^W(\d{1,2})\s+(\d{4})$/.exec(String(label ?? "").trim());
  return match ? `Week ${Number(match[1])}, ${match[2]}` : String(label ?? "");
}

const hasValue = (point: ChartPoint | undefined, key: string) => typeof point?.[key] === "number" && Number.isFinite(point[key]);

/**
 * The indexes of a series' isolated points: weeks with a value whose
 * neighbouring chart weeks on both sides have none. With connectNulls off
 * no line reaches them, so they need a dot to be seen at all.
 */
export function isolatedPointIndexes(points: ChartPoint[], key: string): Set<number> {
  const isolated = new Set<number>();
  points.forEach((point, i) => {
    if (hasValue(point, key) && !hasValue(points[i - 1], key) && !hasValue(points[i + 1], key)) isolated.add(i);
  });
  return isolated;
}

type TooltipItem = { name?: unknown; value?: unknown; color?: unknown; dataKey?: unknown };

function ChartTooltip({ active, payload, label, chartId }: { active?: boolean; payload?: TooltipItem[]; label?: unknown; chartId: ChartId }) {
  if (!active || !payload || payload.length === 0) return null;
  const { valueDecimals, unit } = CHARTS[chartId];
  const items = payload.filter((p): p is TooltipItem & { value: number } => typeof p.value === "number").sort((a, b) => b.value - a.value);
  return (
    <div className="iosws-chart-tip">
      <p className="iosws-chart-tip-week">{weekLabel(label)}</p>
      <ul>
        {items.map((p) => (
          <li key={String(p.dataKey)}>
            <span className="iosws-chart-swatch" style={{ background: String(p.color) }} aria-hidden="true" />
            <span className="iosws-chart-tip-name">{String(p.name)}</span>
            <strong>
              {p.value.toLocaleString(undefined, { maximumFractionDigits: valueDecimals })}
              {unit}
            </strong>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function YieldChartOverlay({
  chartId,
  series,
  nameById,
  context,
  onClose
}: {
  chartId: ChartId;
  series: ChartSeries;
  nameById: Map<string, string>;
  context: string;
  onClose: () => void;
}) {
  const chart = CHARTS[chartId];
  const { points, varietyIds } = series;
  // Colour by series order, as desktop; the picker lists varieties by name.
  const colorById = useMemo(() => new Map(varietyIds.map((v, i) => [v, LINE_COLORS[i % LINE_COLORS.length]])), [varietyIds]);
  const varieties = useMemo(
    () => varietyIds.map((v) => ({ id: v, name: nameById.get(v) || v || "Unknown variety" })).sort((a, b) => a.name.localeCompare(b.name)),
    [varietyIds, nameById]
  );
  const [selected, setSelected] = useState<Set<string>>(() => new Set(varietyIds));
  const [panelOpen, setPanelOpen] = useState(false);
  const allRef = useRef<HTMLInputElement>(null);
  const panelId = useId();
  const titleId = useId();

  const plotted = varieties.filter((v) => selected.has(v.id));
  const isolatedByVariety = useMemo(() => new Map(varietyIds.map((v) => [v, isolatedPointIndexes(points, v)])), [points, varietyIds]);
  const allSelected = varieties.length > 0 && plotted.length === varieties.length;
  const someSelected = plotted.length > 0;
  useEffect(() => {
    if (allRef.current) allRef.current.indeterminate = someSelected && !allSelected;
  }, [someSelected, allSelected]);

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return createPortal(
    <ModalOverlay onClose={onClose} contentClassName="iosws-chart-full" titleId={titleId} trapFocus>
      <div className="iosws-chart-head">
        <div className="iosws-chart-heading">
          <h2 id={titleId} className="iosws-chart-title">
            {chart.title}
          </h2>
          <p className="iosws-chart-context">{context}</p>
        </div>
        <button type="button" className="iosws-chart-btn iosws-chart-close" onClick={onClose} aria-label="Close graph">
          <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
            <path d="M5 5l10 10M15 5 5 15" />
          </svg>
          Close
        </button>
      </div>

      <div className="iosws-chart-body">
        <div className="iosws-chart-area" role="img" aria-label={`${chart.title} by week for ${plotted.map((v) => v.name).join(", ") || "no varieties"}`}>
          {plotted.length === 0 ? (
            <p className="iosws-chart-empty">{varieties.length === 0 ? "No data for this chart yet." : "Select a variety to plot."}</p>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={points} margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
                <CartesianGrid stroke="var(--border)" strokeDasharray="4 4" vertical={false} />
                <XAxis dataKey="label" tickFormatter={formatWeekAxisTick} tick={{ fill: "var(--text-muted)", fontSize: 12 }} tickLine={false} axisLine={{ stroke: "var(--border)" }} minTickGap={12} />
                <YAxis
                  tick={{ fill: "var(--text-muted)", fontSize: 12 }}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v: number) => String(roundTo(v, chart.tickDecimals))}
                  label={{ value: chart.axisLabel, angle: -90, position: "insideLeft", offset: 12, style: { fill: "var(--text-muted)", fontSize: 12 } }}
                  width={56}
                />
                <Tooltip content={(props) => <ChartTooltip {...(props as object)} chartId={chartId} />} />
                {plotted.map((v) => (
                  <Line
                    key={v.id}
                    type="monotone"
                    dataKey={v.id}
                    name={v.name}
                    stroke={colorById.get(v.id)}
                    strokeWidth={2}
                    // Lines, not markers, and never drawn across a missing week. A
                    // week with no recorded neighbour on either side can't be part
                    // of a line, so it gets a dot (every point does when there are
                    // too few weeks to draw a line at all).
                    dot={(props: { cx?: number; cy?: number; index?: number }) => {
                      const show = points.length <= 2 || isolatedByVariety.get(v.id)?.has(props.index ?? -1);
                      return show && props.cx !== undefined && props.cy !== undefined ? (
                        <circle key={`dot-${v.id}-${props.index}`} className="iosws-chart-dot" cx={props.cx} cy={props.cy} r={4} fill={colorById.get(v.id)} />
                      ) : (
                        <g key={`dot-${v.id}-${props.index}`} />
                      );
                    }}
                    activeDot={false}
                    connectNulls={false}
                    isAnimationActive={!prefersReducedMotion}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          )}
        </div>

        <button type="button" className="iosws-chart-btn iosws-chart-toggle" aria-expanded={panelOpen} aria-controls={panelId} onClick={() => setPanelOpen((open) => !open)}>
          Varieties {plotted.length}/{varieties.length}
        </button>
        <fieldset id={panelId} className="iosws-chart-select" hidden={!panelOpen}>
          <legend className="iosws-chart-select-title">Varieties</legend>
          <label className="iosws-chart-check iosws-chart-check-all">
            <input ref={allRef} type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(varietyIds))} />
            All
          </label>
          {varieties.map((v) => (
            <label key={v.id} className="iosws-chart-check">
              <input type="checkbox" checked={selected.has(v.id)} onChange={() => toggle(v.id)} />
              <span className="iosws-chart-swatch" style={{ background: colorById.get(v.id) }} aria-hidden="true" />
              <span className="iosws-chart-check-name">{v.name}</span>
            </label>
          ))}
        </fieldset>
      </div>
    </ModalOverlay>,
    document.body
  );
}

// ---------------------------------------------------------------------------
// Variety Summary — the desktop table's figures, one card per row
// ---------------------------------------------------------------------------

const formatKg = (kg: number) => `${roundTo(kg, 2).toLocaleString(undefined, { maximumFractionDigits: 2 })} kg`;
const formatGrams = (value: number | null) => {
  const text = formatAvgFruitWeight(value);
  return text === "-" ? text : `${text} g`;
};

type SizeShare = { name: string; pct: string };

/** A kg row's size mix, as the desktop table shows it (of the row's kg). */
function kgSizeMix(row: AnalyticsRow, sizes: YieldSize[], showUnsized: boolean): SizeShare[] {
  return [
    ...sizes.map((size) => ({ name: size.name, pct: formatWholePercent(row.size_pct[size.id] ?? 0) })),
    ...(showUnsized ? [{ name: "Not sized", pct: formatWholePercent(row.unsized_pct ?? 0) }] : [])
  ];
}

/** A piece row's size mix, as the desktop table shows it (of the row's pieces). */
function pieceSizeMix(row: PieceRow, sizes: YieldSize[], showUnsized: boolean): SizeShare[] {
  const pct = (count: number) => formatWholePercent(row.total_pieces > 0 ? (count / row.total_pieces) * 100 : 0);
  const sized = sizes.reduce((sum, size) => sum + (row.size_pieces_sum[size.id] ?? 0), 0);
  return [
    ...sizes.map((size) => ({ name: size.name, pct: pct(row.size_pieces_sum[size.id] ?? 0) })),
    ...(showUnsized ? [{ name: "Not sized", pct: pct(Math.max(0, row.total_pieces - sized)) }] : [])
  ];
}

type SummaryCard = {
  key: string;
  name: string;
  /** Shown only when the period has piece counts, as desktop's Unit column. */
  unit: "kg" | "pieces" | null;
  metrics: Array<[string, string]>;
  sizes: SizeShare[];
  average: boolean;
};

function kgCard(row: AnalyticsRow, sizes: YieldSize[], showUnsized: boolean, showUnit: boolean, average: boolean): SummaryCard {
  return {
    key: `kg-${row.variety_id}`,
    name: row.variety_name,
    unit: showUnit ? "kg" : null,
    metrics: [
      ["Total kg", formatKg(row.total_kg)],
      ["kg/m²", formatKgPerM2(row.kg_per_m2)],
      ["Avg FW", formatGrams(row.avg_fruit_weight_g)],
      ["Waste", formatWastePct(row.waste_pct)],
      ["Entries", String(row.entries_count)]
    ],
    sizes: kgSizeMix(row, sizes, showUnsized),
    average
  };
}

function pieceCard(row: PieceRow, sizes: YieldSize[], showUnsized: boolean, average: boolean): SummaryCard {
  return {
    key: `pcs-${row.variety_id}`,
    name: row.variety_name,
    unit: "pieces",
    metrics: [
      ["Total pieces", Math.round(row.total_pieces).toLocaleString()],
      ["Pieces/m²", formatKgPerM2(row.pieces_per_m2)],
      ["Entries", String(row.entries_count)]
    ],
    sizes: pieceSizeMix(row, sizes, showUnsized),
    average
  };
}

/** The desktop Variety Summary's rows (sorted by name, kg before pieces), with its Average rows first. */
function summaryCards(analytics: YieldAnalyticsResult): SummaryCard[] {
  const { sizes, rows, averageRow, showUnsized } = analytics.varietySummary;
  const pieces = analytics.pieceSummary;
  const showPieces = pieces.rows.length > 0;
  const body = [
    ...rows.map((row) => ({ card: kgCard(row, sizes, showUnsized, showPieces, false), name: row.variety_name, order: 0 })),
    ...pieces.rows.map((row) => ({ card: pieceCard(row, sizes, showUnsized, false), name: row.variety_name, order: 1 }))
  ]
    .sort((a, b) => a.name.localeCompare(b.name) || a.order - b.order)
    .map((item) => item.card);
  return [
    ...(averageRow ? [kgCard(averageRow, sizes, showUnsized, showPieces, true)] : []),
    ...(showPieces && pieces.total ? [pieceCard(pieces.total, sizes, showUnsized, true)] : []),
    ...body
  ];
}

function SummaryCardItem({ card }: { card: SummaryCard }) {
  const titleId = useId();
  return (
    <li className={`iosws-card iosws-yield-card${card.average ? " iosws-yield-card-average" : ""}`} aria-labelledby={titleId}>
      <div className="iosws-card-head">
        <h4 id={titleId} className="iosws-card-title">
          {card.name}
        </h4>
        {card.unit ? <span className="iosws-badge iosws-yield-unit">{card.unit}</span> : null}
      </div>
      <dl className="iosws-yield-metrics">
        {card.metrics.map(([label, value]) => (
          <div key={label} className="iosws-yield-metric">
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {card.sizes.length > 0 ? (
        <dl className="iosws-yield-sizes" aria-label="Size mix">
          {card.sizes.map((s) => (
            <div key={s.name}>
              <dt>{s.name}</dt>
              <dd>{s.pct}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </li>
  );
}

function YieldContent({ data, selection, onChange }: { data: YieldPageData; selection: Selection; onChange: (next: Selection) => void }) {
  const currentYear = new Date().getFullYear();
  const analytics = useMemo(
    () => analyzeYieldAnalytics(data, { cropCode: selection.cropCode, filter: selection.filter, currentYear }),
    [data, selection, currentYear]
  );
  const [openChart, setOpenChart] = useState<ChartId | null>(null);

  const { filter } = selection;
  const cropName = analytics.crops.length > 1 && analytics.crop ? analytics.crop.name : null;
  const periodLabel = `${filter.year} · ${getWeekFilterLabel(filter.mode, filter.singleWeek, filter.fromWeek, filter.toWeek)}`;
  const context = cropName ? `${cropName} · ${periodLabel}` : periodLabel;
  const cards = useMemo(() => summaryCards(analytics), [analytics]);
  const varietyCount = new Set([...analytics.varietySummary.rows, ...analytics.pieceSummary.rows].map((row) => row.variety_id)).size;

  // Variety names for the charts: the variety list, then names on the entries themselves.
  const nameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of data.entries) if (entry.variety_id && entry.variety_name) map.set(entry.variety_id, entry.variety_name);
    for (const variety of data.varieties) map.set(variety.id, variety.name);
    return map;
  }, [data]);

  // The pieces chart only for a crop with piece counts, as desktop.
  const chartIds: ChartId[] = analytics.cropPieceEntries.length > 0 ? ["kgm2", "afw", "pcsm2"] : ["kgm2", "afw"];
  const chartContext = cropName ? `${cropName} · every recorded week` : "Every recorded week";

  return (
    <>
      <YieldFilters analytics={analytics} selection={selection} onChange={onChange} />
      {data.varietiesUnavailable ? (
        <p className="iosws-note" role="status">
          Variety areas couldn&rsquo;t be loaded, so kg/m² per variety isn&rsquo;t shown.
        </p>
      ) : null}

      <section className="iosws-yield-summary" aria-labelledby="iosws-yield-summary-title">
        <div className="iosws-yield-head">
          <h3 id="iosws-yield-summary-title" className="iosws-yield-title">
            Variety Summary
          </h3>
        </div>
        <p className="iosws-yield-context">
          {context} · {varietyCount} {varietyCount === 1 ? "variety" : "varieties"}
        </p>
        {cards.length === 0 ? (
          <p className="iosws-empty">No yield entries for {context}.</p>
        ) : (
          <ul className="iosws-card-list" aria-label="Variety Summary">
            {cards.map((card) => (
              <SummaryCardItem key={card.key} card={card} />
            ))}
          </ul>
        )}
      </section>

      <section className="iosws-yield-trends" aria-labelledby="iosws-yield-trends-title">
        <h3 id="iosws-yield-trends-title" className="iosws-section-title">
          Trends
        </h3>
        <p className="iosws-yield-context">{chartContext}; not affected by the year or week filters, as on desktop.</p>
        <div className="iosws-yield-charts">
          {chartIds.map((id) => (
            <button key={id} type="button" className="iosws-yield-chart-btn" aria-label={`Open ${CHARTS[id].title} full screen`} onClick={() => setOpenChart(id)}>
              <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 16.5h14M4.5 13l4-4.5 3 2.5 4.5-6" />
              </svg>
              {CHARTS[id].button}
            </button>
          ))}
        </div>
      </section>

      {openChart ? (
        <YieldChartOverlay
          chartId={openChart}
          series={analytics.charts[openChart]}
          nameById={nameById}
          context={chartContext}
          onClose={() => setOpenChart(null)}
        />
      ) : null}
    </>
  );
}

export default function YieldPage() {
  const { state, refresh } = useWorkspaceResource("yield-analytics", loadYieldAnalytics);
  const [selection, setSelection] = useState<Selection>(defaultSelection);

  return (
    <WorkspacePageFrame
      title="Yield"
      subtitle="Variety Summary and trends, as in Yield Analytics on desktop."
      state={state}
      onRefresh={() => void refresh()}
      loadingText="Loading yield analytics…"
      errorText="Couldn't load yield analytics. Check your connection and try again."
      forbiddenText="You don't have access to yield analytics."
    >
      {(data) => <YieldContent data={data} selection={selection} onChange={setSelection} />}
    </WorkspacePageFrame>
  );
}
