import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { apiFetch } from "../../lib/api";
import { usePermissions } from "../../hooks/usePermissions";
import { ModalOverlay } from "../../components/ModalOverlay";
import { CalibrationReminder } from "../pestCalibration/types";
import { CALIBRATION_NEEDED_LABEL, calibrationDueLabel, formatCalendarDate, frequencyLabel } from "../pestCalibration/dueLabels";

// The Dashboard's single "Alerts / Reminders" button and its popup. It holds
// the same pest application and calibration reminders the Dashboard used to
// show in two cards — same eligibility, due dates, permissions and org
// filtering (all server-side) — just behind one button. Opening or closing
// the popup never changes or dismisses anything.

// ── Pest reminders (moved unchanged from DashboardPage) ──────────────────────

export type PestReminder = {
  id: string;
  type: "spray" | "drench";
  status: "pending" | "in_progress";
  application_date: string | null;
  chemical_snapshot: { name?: string } | null;
  target_snapshot: {
    target_mode?: string;
    valve_names?: string[];
    group_names?: string[];
  } | null;
};

const PEST_WINDOW_DAYS = 7;

// Calendar days between today (local midnight) and the application date.
// Negative = overdue. Local date construction avoids UTC-offset bugs.
function daysUntilApplication(dateStr: string): number {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const [y, m, d] = dateStr.split("-").map(Number);
  const appDate = new Date(y, m - 1, d);
  return Math.round((appDate.getTime() - today.getTime()) / 86_400_000);
}

function pestReminderLabel(days: number): string {
  if (days < 0) return `Overdue by ${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"}`;
  if (days === 0) return "Due today";
  if (days === 1) return "Due tomorrow";
  return `Due in ${days} days`;
}

function pestTargetSummary(target: PestReminder["target_snapshot"]): string {
  if (!target) return "—";
  if (target.target_mode === "valve" && target.valve_names?.length) {
    const n = target.valve_names;
    return n.length <= 3 ? n.join(", ") : `${n.length} valves`;
  }
  if (target.group_names?.length) {
    const n = target.group_names;
    return n.length <= 3 ? n.join(", ") : `${n.length} groups`;
  }
  return "—";
}

/** Jobs overdue or due within 7 days; most overdue first, then soonest. */
export function selectPestReminders(todos: PestReminder[]) {
  return todos
    .filter((t) => t.application_date && daysUntilApplication(t.application_date) <= PEST_WINDOW_DAYS)
    .map((t) => ({ ...t, daysUntil: daysUntilApplication(t.application_date!) }))
    .sort((a, b) => a.daysUntil - b.daysUntil);
}

/** Overdue first, then due today / soon by days, then never-calibrated by name (server order, re-asserted). */
export function orderCalibrationReminders(reminders: CalibrationReminder[]) {
  return [...reminders].sort((a, b) => {
    if (a.days_until === null || b.days_until === null) {
      if (a.days_until !== b.days_until) return a.days_until === null ? 1 : -1;
      return a.name.localeCompare(b.name);
    }
    return a.days_until - b.days_until || a.name.localeCompare(b.name);
  });
}

type Load<T> = { status: "idle" | "loading" | "ok" | "error"; items: T[] };

const PEST_ERROR = "Couldn't load pest application reminders.";
const CALIBRATION_ERROR = "Couldn't load calibration reminders.";

export function DashboardAlerts() {
  const { can, canAny } = usePermissions();
  // Unchanged visibility rules: pest reminders for pest:view / pest:edit;
  // calibration reminders for calibration:view (the page they link to).
  const showPest = canAny(["pest:view", "pest:edit"]);
  const showCalibration = can("calibration:view");
  // A pest card links to the Pest Planner, which needs pest:view.
  const canOpenPestJobs = can("pest:view");

  const [pest, setPest] = useState<Load<PestReminder>>({ status: "idle", items: [] });
  const [calibration, setCalibration] = useState<Load<CalibrationReminder>>({ status: "idle", items: [] });
  const [open, setOpen] = useState(false);
  const titleId = useId();

  // Keeps the previous items on screen while refreshing; only a completed
  // failure is reported as an error (never as "zero reminders").
  const loadPest = useCallback(async () => {
    setPest((prev) => ({ ...prev, status: prev.status === "ok" ? "ok" : "loading" }));
    try {
      const res = await apiFetch("/api/pest/todos?status=active");
      if (res.status === 403) return setPest({ status: "ok", items: [] });
      if (!res.ok) throw new Error(PEST_ERROR);
      setPest({ status: "ok", items: (await res.json()) as PestReminder[] });
    } catch {
      setPest((prev) => ({ status: "error", items: prev.items }));
    }
  }, []);

  const loadCalibration = useCallback(async () => {
    setCalibration((prev) => ({ ...prev, status: prev.status === "ok" ? "ok" : "loading" }));
    try {
      const res = await apiFetch("/api/pest/calibration/reminders");
      if (res.status === 403) return setCalibration({ status: "ok", items: [] });
      if (!res.ok) throw new Error(CALIBRATION_ERROR);
      setCalibration({ status: "ok", items: (await res.json()) as CalibrationReminder[] });
    } catch {
      setCalibration((prev) => ({ status: "error", items: prev.items }));
    }
  }, []);

  const refresh = useCallback(() => {
    if (showPest) void loadPest();
    if (showCalibration) void loadCalibration();
  }, [showPest, showCalibration, loadPest, loadCalibration]);

  // Load on mount / when permissions resolve, and again whenever the tab
  // regains focus, so the count and popup follow the underlying data.
  useEffect(() => {
    refresh();
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [refresh]);

  const pestItems = useMemo(() => (showPest ? selectPestReminders(pest.items) : []), [showPest, pest.items]);
  const calibrationItems = useMemo(
    () => (showCalibration ? orderCalibrationReminders(calibration.items) : []),
    [showCalibration, calibration.items]
  );
  const total = pestItems.length + calibrationItems.length;
  const errors = [
    showPest && pest.status === "error" ? { key: "pest", text: PEST_ERROR } : null,
    showCalibration && calibration.status === "error" ? { key: "calibration", text: CALIBRATION_ERROR } : null
  ].filter((e): e is { key: string; text: string } => e !== null);

  const close = useCallback(() => setOpen(false), []);

  return (
    <>
      {total > 0 ? (
        <button
          type="button"
          className="dashboard-alerts-button"
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          Alerts / Reminders ({total})
        </button>
      ) : null}

      {errors.length > 0 ? (
        <div className="dashboard-alerts-error" role="alert">
          {errors.map((e) => <span key={e.key}>{e.text}</span>)}
          <button type="button" onClick={refresh}>Retry</button>
        </div>
      ) : null}

      {open ? (
        <ModalOverlay onClose={close} contentClassName="dashboard-alerts-modal" titleId={titleId} trapFocus>
          <div className="dashboard-alerts-modal-header">
            <h2 id={titleId}>Alerts / Reminders</h2>
            <button type="button" onClick={close}>Close</button>
          </div>

          <div className="dashboard-alerts-modal-body">
            {showPest ? (
              <section aria-labelledby={`${titleId}-pest`} data-testid="alerts-pest">
                <h3 id={`${titleId}-pest`}>Pest applications ({pestItems.length})</h3>
                {pest.status === "error" ? <p className="dashboard-alerts-group-error" role="alert">{PEST_ERROR}</p> : null}
                {pestItems.length === 0 && pest.status !== "error" ? (
                  <p className="dashboard-alerts-empty">No pest applications due in the next 7 days.</p>
                ) : null}
                {pestItems.length > 0 ? (
                  <ul className="dashboard-reminder-list">
                    {pestItems.map((todo) => {
                      const chemName = todo.chemical_snapshot?.name ?? "Unknown chemical";
                      const target = pestTargetSummary(todo.target_snapshot);
                      const label = pestReminderLabel(todo.daysUntil);
                      const tone = todo.daysUntil < 0 ? "overdue" : todo.daysUntil === 0 ? "today" : "later";
                      const body = (
                        <>
                          <span className="dashboard-reminder-status">{label}</span>
                          <span className="dashboard-reminder-title">
                            <strong>{chemName}</strong>{" "}
                            <span className="pest-todo-type-badge" data-type={todo.type}>
                              {todo.type === "spray" ? "Spray" : "Drench"}
                            </span>
                          </span>
                          <span className="dashboard-reminder-meta">for {target}</span>
                          <span className="dashboard-reminder-footer">
                            <span className="dashboard-reminder-date">{todo.application_date}</span>
                            <span className={`dashboard-pest-progress${todo.status === "in_progress" ? " is-in-progress" : ""}`}>
                              {todo.status === "in_progress" ? "In Progress" : "Not Started"}
                            </span>
                          </span>
                        </>
                      );
                      const className = `dashboard-reminder-card dashboard-pest-reminder dashboard-reminder-${tone}`;
                      return (
                        <li key={todo.id}>
                          {canOpenPestJobs ? (
                            <Link
                              to={`/pest-control/planner?tab=planned&job=${encodeURIComponent(todo.id)}`}
                              className={className}
                              aria-label={`${chemName} ${todo.type === "spray" ? "spray" : "drench"} for ${target}: ${label}, ${todo.application_date}. Open pest job.`}
                            >
                              {body}
                            </Link>
                          ) : (
                            <div className={className}>{body}</div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </section>
            ) : null}

            {showCalibration ? (
              <section aria-labelledby={`${titleId}-calibration`} data-testid="alerts-calibration">
                <h3 id={`${titleId}-calibration`}>Calibrations ({calibrationItems.length})</h3>
                {calibration.status === "error" ? (
                  <p className="dashboard-alerts-group-error" role="alert">{CALIBRATION_ERROR}</p>
                ) : null}
                {calibrationItems.length === 0 && calibration.status !== "error" ? (
                  <p className="dashboard-alerts-empty">No calibrations overdue, due in the next 7 days or never done.</p>
                ) : null}
                {calibrationItems.length > 0 ? (
                  <ul className="dashboard-reminder-list">
                    {calibrationItems.map((reminder) => {
                      // Never calibrated: no due date exists, so none is shown or counted.
                      const neverCalibrated = reminder.due_status === "never_calibrated" || !reminder.due_date;
                      const label = neverCalibrated ? CALIBRATION_NEEDED_LABEL : calibrationDueLabel(reminder.due_status, reminder.days_until);
                      const tone = neverCalibrated ? "needed" : reminder.due_status === "overdue" ? "overdue" : "upcoming";
                      const due = reminder.due_date ? formatCalendarDate(reminder.due_date) : null;
                      return (
                        <li key={reminder.device_id}>
                          <Link
                            to={`/pest-control/calibration?device=${encodeURIComponent(reminder.device_id)}`}
                            className={`dashboard-reminder-card dashboard-calibration-reminder dashboard-reminder-${tone}`}
                            aria-label={`${reminder.name}${reminder.area ? `, ${reminder.area}` : ""}: ${label}${due ? `, due ${due}` : ""}. Open calibration device.`}
                          >
                            <span className="dashboard-reminder-status">{label}</span>
                            <span className="dashboard-reminder-title"><strong>{reminder.name}</strong></span>
                            {reminder.area ? <span className="dashboard-reminder-meta">{reminder.area}</span> : null}
                            <span className="dashboard-reminder-footer">
                              {due ? <span className="dashboard-reminder-date">Due {due}</span> : null}
                              <span className="dashboard-reminder-frequency">
                                {frequencyLabel(reminder.frequency_type, reminder.custom_interval_value, reminder.custom_interval_unit)}
                              </span>
                            </span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </section>
            ) : null}
          </div>
        </ModalOverlay>
      ) : null}
    </>
  );
}
