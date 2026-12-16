import type { SyncStatus } from "../../hooks/useOfflineQueue";

type Props = {
  queuePending: number;
  queueFailed: number;
  // Kept on the device because GrowLink turned the feature off for the
  // organization (see services/offlineQueue.ts). Optional for older callers.
  queueBlocked?: number;
  failureReasons: string[];
  syncStatus: SyncStatus;
  onClearFailed: () => void;
};

export function SyncStatusBar(props: Props) {
  const blocked = props.queueBlocked ?? 0;
  const main = <MainStatus {...props} />;
  if (blocked === 0) return main;
  return (
    <>
      <div className="sync-status-bar sync-status-bar--failed" role="status">
        {blocked} Food Safety entr{blocked !== 1 ? "ies" : "y"} not sent: this feature isn't enabled for your
        organization. {blocked !== 1 ? "They're" : "It's"} kept on this device and will send automatically if
        GrowLink restores access for you.
      </div>
      {main}
    </>
  );
}

function MainStatus({ queuePending, queueFailed, failureReasons, syncStatus, onClearFailed }: Props) {
  if (syncStatus === "syncing") {
    return (
      <div className="sync-status-bar sync-status-bar--syncing">
        Syncing {queuePending} saved change{queuePending !== 1 ? "s" : ""}…
      </div>
    );
  }

  if (queueFailed > 0) {
    return (
      <div className="sync-status-bar sync-status-bar--failed">
        {queueFailed} change{queueFailed !== 1 ? "s" : ""} could not sync
        {failureReasons.length > 0 ? `: ${failureReasons.join("; ")}` : "."}{" "}
        <button
          type="button"
          onClick={onClearFailed}
          style={{
            background: "none",
            border: "none",
            color: "inherit",
            textDecoration: "underline",
            cursor: "pointer",
            padding: 0,
            font: "inherit",
          }}
        >
          Dismiss
        </button>
      </div>
    );
  }

  if (queuePending > 0) {
    return (
      <div className="sync-status-bar sync-status-bar--pending">
        {queuePending} change{queuePending !== 1 ? "s" : ""} saved offline — will sync when connected
      </div>
    );
  }

  return null;
}
