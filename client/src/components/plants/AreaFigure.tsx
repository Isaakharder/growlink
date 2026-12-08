import { areaSummary, areaText, type Measure } from "../../lib/plants/plantingCards";

/**
 * A planting's area, shown only as far as it's known: "No rows linked",
 * "Area unavailable", a measured subtotal with the rows missing measurements,
 * or the total. See areaSummary.
 */
export function AreaFigure({ measure, rows, noRows }: { measure: Measure; rows: number; noRows?: string }) {
  const summary = areaSummary(measure, rows);
  const { figure, note } = areaText(summary, noRows);
  const muted = summary.kind === "none" || summary.kind === "unavailable";
  return (
    <>
      <span className={muted ? "plants-muted" : undefined}>{figure}</span>
      {note ? <span className="plants-missing"> · {note}</span> : null}
    </>
  );
}
