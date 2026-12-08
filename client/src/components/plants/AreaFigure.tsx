import { areaSummary, areaText, type Measure } from "../../lib/plants/plantingCards";

/**
 * A planting's area, shown only as far as it's known: "No rows linked",
 * "Area unavailable", a measured subtotal with the rows missing measurements,
 * or the total. See areaSummary. A figure and its unit never break apart
 * (44,573.3 m²); the note goes on its own line. A planting card leaves the
 * note out (showNote=false) and lists it under its Incomplete indicator.
 */
export function AreaFigure({ measure, rows, noRows, showNote = true }: { measure: Measure; rows: number; noRows?: string; showNote?: boolean }) {
  const summary = areaSummary(measure, rows);
  const { figure, note } = areaText(summary, noRows);
  const muted = summary.kind === "none" || summary.kind === "unavailable";
  // "1,234.5 m² measured": keep "1,234.5 m²" together, let "measured" wrap.
  const split = /^(.* m²)( measured)?$/.exec(figure);
  return (
    <>
      {split ? (
        <span>
          <span className="plants-num">{split[1]}</span>
          {split[2] ? <span className="plants-qualifier">{split[2]}</span> : null}
        </span>
      ) : (
        <span className={muted ? "plants-muted" : undefined}>{figure}</span>
      )}
      {note && showNote ? <span className="plants-missing plants-note-line"> · {note}</span> : null}
    </>
  );
}
