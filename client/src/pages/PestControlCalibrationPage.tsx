import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { apiFetch } from "../lib/api";
import { usePermissions } from "../hooks/usePermissions";
import { CalibrationDevice, DeviceDetail } from "./pestCalibration/types";
import { DeviceFormModal } from "./pestCalibration/DeviceFormModal";
import { StartCalibrationModal } from "./pestCalibration/StartCalibrationModal";
import { DeviceHistoryModal } from "./pestCalibration/DeviceHistoryModal";
import { calibrationDueLabel, dueTone, formatCalendarDate, frequencyLabel, lastCalibratedLabel } from "./pestCalibration/dueLabels";

// Device-centric, like Food Safety's Locations page — there is no separate
// "Calibration Records" list anymore; each device's history is reached only
// via its own "View History" button (see DeviceHistoryModal.tsx).
export function PestControlCalibrationPage() {
  const { can } = usePermissions();
  const canEdit = can("calibration:edit");

  const [devices, setDevices] = useState<CalibrationDevice[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(true);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingDetail, setEditingDetail] = useState<DeviceDetail | null>(null);
  const [startingDevice, setStartingDevice] = useState<CalibrationDevice | null>(null);
  const [historyDevice, setHistoryDevice] = useState<CalibrationDevice | null>(null);
  // ?device=<id> (from a Dashboard reminder) opens that device's card.
  const [searchParams] = useSearchParams();
  const focusDeviceId = searchParams.get("device");
  const focusedRef = useRef<HTMLDivElement | null>(null);

  async function fetchDevices() {
    setDevicesLoading(true);
    setDevicesError(null);
    try {
      const res = await apiFetch("/api/pest/calibration/devices");
      if (!res.ok) throw new Error("Failed to load devices.");
      setDevices((await res.json()) as CalibrationDevice[]);
    } catch (error) {
      setDevicesError(error instanceof Error ? error.message : "Failed to load devices.");
    } finally {
      setDevicesLoading(false);
    }
  }

  useEffect(() => { void fetchDevices(); }, []);

  useEffect(() => {
    if (!focusDeviceId || devicesLoading) return;
    const card = focusedRef.current;
    if (!card) return;
    card.scrollIntoView?.({ block: "center" });
    card.focus({ preventScroll: true });
  }, [focusDeviceId, devicesLoading]);

  function openAdd() {
    setEditingDetail(null);
    setFormOpen(true);
  }

  async function openEdit(device: CalibrationDevice) {
    const res = await apiFetch(`/api/pest/calibration/devices/${device.id}`);
    if (res.ok) {
      setEditingDetail((await res.json()) as DeviceDetail);
      setFormOpen(true);
    }
  }

  function closeForm() {
    setFormOpen(false);
    setEditingDetail(null);
  }

  async function archiveDevice(device: CalibrationDevice) {
    if (!window.confirm(`Deactivate "${device.name}"? Its calibration history stays fully intact and searchable — you can reactivate it later.`)) return;
    const res = await apiFetch(`/api/pest/calibration/devices/${device.id}/archive`, { method: "POST" });
    if (res.ok) void fetchDevices();
  }

  async function reactivateDevice(device: CalibrationDevice) {
    const res = await apiFetch(`/api/pest/calibration/devices/${device.id}/reactivate`, { method: "POST" });
    if (res.ok) void fetchDevices();
  }

  return (
    <section className="page-shell">
      <header>
        <h1>Calibration</h1>
        <p>Record and review pest-control equipment calibrations.</p>
      </header>

      {canEdit ? (
        <div className="cleaning-locations-toolbar">
          <button type="button" onClick={openAdd}>+ Add Device</button>
        </div>
      ) : null}

      {devicesError ? <p className="form-error">{devicesError}</p> : null}
      {devicesLoading ? <p>Loading...</p> : null}
      {!devicesLoading && devices.length === 0 ? <p>Calibration devices will appear here.</p> : null}

      {!devicesLoading && devices.length > 0 ? (
        <div className="cleaning-locations-list calibration-device-list">
          {devices.map((device) => (
            <div
              className={`cleaning-location-card${device.id === focusDeviceId ? " calibration-device-focused" : ""}`}
              key={device.id}
              data-testid={`calibration-device-${device.id}`}
              ref={device.id === focusDeviceId ? focusedRef : undefined}
              tabIndex={device.id === focusDeviceId ? -1 : undefined}
              aria-label={device.id === focusDeviceId ? `${device.name} (opened from a reminder)` : undefined}
            >
              <div className="cleaning-location-card-info">
                <div className="cleaning-location-card-name">
                  {device.name}
                  {!device.is_active ? <span className="status-badge inactive" style={{ marginLeft: "0.4rem" }}>Inactive</span> : null}
                </div>
                {device.area ? <div className="cleaning-location-card-area">{device.area}</div> : null}
                {/* Same stat-line shape as Food Safety's location cards
                    ("N cleaning tasks" + frequency) — extended with the
                    due-date info a calibration device needs and Food
                    Safety locations don't track. */}
                <div className="cleaning-location-card-stats">
                  <span>{device.task_count} task{device.task_count === 1 ? "" : "s"}</span>
                  <span>{frequencyLabel(device.frequency_type, device.custom_interval_value, device.custom_interval_unit)}</span>
                  {/* On-demand devices already say so in the frequency; no due badge. */}
                  {device.due_status !== "on_demand" ? (
                    <span className={`status-badge calibration-due-badge calibration-due-${dueTone(device.due_status)}`}>
                      {calibrationDueLabel(device.due_status, device.days_until)}
                    </span>
                  ) : null}
                  {/* "Never calibrated" is already the badge for scheduled devices with no record. */}
                  {device.due_status !== "never_calibrated" ? (
                    <span>{lastCalibratedLabel(device.last_performed_date, device.last_performed_entered_at)}</span>
                  ) : null}
                  {device.due_date ? <span>Next due: {formatCalendarDate(device.due_date)}</span> : null}
                </div>
              </div>

              <div className="row-actions cleaning-location-card-actions">
                <button type="button" disabled={!device.is_active} onClick={() => setStartingDevice(device)}>Start Calibration</button>
                <button type="button" onClick={() => setHistoryDevice(device)}>View History</button>
                {canEdit ? <button type="button" onClick={() => void openEdit(device)}>Edit</button> : null}
                {canEdit ? (
                  device.is_active ? (
                    <button type="button" className="danger" onClick={() => void archiveDevice(device)}>Deactivate</button>
                  ) : (
                    <button type="button" onClick={() => void reactivateDevice(device)}>Reactivate</button>
                  )
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {formOpen ? (
        <DeviceFormModal
          detail={editingDetail}
          onClose={closeForm}
          onSaved={() => { closeForm(); void fetchDevices(); }}
        />
      ) : null}

      {startingDevice ? (
        <StartCalibrationModal
          device={startingDevice}
          onClose={() => setStartingDevice(null)}
          onCompleted={() => void fetchDevices()}
        />
      ) : null}

      {historyDevice ? (
        <DeviceHistoryModal device={historyDevice} onClose={() => setHistoryDevice(null)} />
      ) : null}
    </section>
  );
}
