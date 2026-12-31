import { heldChemicalsFor, type Chemical } from "../../lib/pestPlanner/plan";

/**
 * Chemicals the planners leave out because the catalog product they are linked
 * to may not be used in the organization's country (0185). The database
 * refuses them on a job either way; this only explains why they're missing.
 */
export function HeldChemicalsNote({ chemicals, className }: { chemicals: Chemical[]; className?: string }) {
  const held = heldChemicalsFor(chemicals);
  if (held.length === 0) return null;
  return (
    <div className={className ?? "pest-held-chemicals"} role="note" aria-label="Not available for new jobs">
      <strong>Not available for new jobs</strong>
      <ul>
        {held.map((c) => (
          <li key={c.id}>
            {c.name}: {c.eligibility?.reason ?? "its product can't be used here."}
          </li>
        ))}
      </ul>
    </div>
  );
}
