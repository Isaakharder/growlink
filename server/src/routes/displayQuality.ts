import { Router } from "express";
import { supabase } from "../config/supabase";
import { sendSafeError } from "../utils/safeError";
import { requireDisplayKey } from "../middleware/requireDisplayKey";

// Read-only data for TV displays, authenticated by a display key (never a user
// session). Mounted before requireOrganizationContext; the organization comes
// from the key only.
const displayRouter = Router();

const MAX_RANGE_DAYS = 400;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function parseDate(value: unknown): Date | null {
  if (typeof value !== "string" || !DATE.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
}

// GET /api/display/quality-summary?from=YYYY-MM-DD&to=YYYY-MM-DD
// Checks with checked_at in [from, to) (UTC), summed per quality employee.
displayRouter.get("/display/quality-summary", requireDisplayKey("quality-summary:read"), async (req, res) => {
  const from = parseDate(req.query.from);
  const to = parseDate(req.query.to);
  if (!from || !to) return res.status(400).json({ message: "from and to must be dates (YYYY-MM-DD)." });
  const days = (to.getTime() - from.getTime()) / 86_400_000;
  if (days <= 0 || days > MAX_RANGE_DAYS) {
    return res.status(400).json({ message: `to must be after from, at most ${MAX_RANGE_DAYS} days later.` });
  }

  try {
    const { data, error } = await supabase.rpc("quality_display_summary", {
      p_organization_id: req.organizationId,
      p_from: req.query.from,
      p_to: req.query.to
    });
    if (error) return sendSafeError(res, 500, "Failed to load quality summary.", "Display quality summary error:", error);
    if (data !== null && !Array.isArray(data)) throw new Error("quality_display_summary returned an unexpected shape");

    res.set("Cache-Control", "no-store");
    return res.json({
      from: req.query.from,
      to: req.query.to,
      employees: ((data ?? []) as { employee_name: string; stems_checked: number | string; total_issues: number | string }[]).map((row) => ({
        name: row.employee_name,
        stemsChecked: Number(row.stems_checked),
        totalIssues: Number(row.total_issues)
      }))
    });
  } catch (error) {
    return sendSafeError(res, 500, "Failed to load quality summary.", "Display quality summary error:", error);
  }
});

export { displayRouter };
