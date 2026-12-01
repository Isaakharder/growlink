import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ModalOverlay } from "../../components/ModalOverlay";
import { usePermissions } from "../../hooks/usePermissions";
import {
  canDeletePendingLot,
  canImportPreview,
  CsvImportError,
  deletePendingLot,
  formatUploadedAt,
  importAllGroups,
  isAlreadyImported,
  lotNumbers,
  PENDING_STATUS_LABELS,
  PENDING_URL,
  pendingLotStatus,
  previewCsv,
  RECENT_IMPORTS_URL,
  STATUS_LABELS,
  type CsvPreview,
  type GroupImportOutcome,
  type PendingLot,
  type RecentSourceFile
} from "./csvImports";
import { PreviewCard, ResultCard } from "./CsvImportParts";
import { getWorkspaceJson, useWorkspaceResource } from "./workspaceData";
import { WorkspacePageFrame } from "./WorkspacePageFrame";

// Compact CSV Imports: Pending Imports (the lots waiting in desktop CSV
// Templates' review queue, from desktop uploads and the GrowLink Agent) and
// Recent Imports. A pending lot opens to the server's own preview and
// validation; with yield:edit it can be imported — through the same
// per-group import desktop uses — or deleted from the queue. There is no
// upload here: files arrive from desktop or the Agent.

type PageData = { pending: PendingLot[]; recent: RecentSourceFile[] };

async function loadCsvImports(): Promise<PageData> {
  const [pending, recent] = await Promise.all([
    getWorkspaceJson<{ files?: PendingLot[] }>(PENDING_URL),
    getWorkspaceJson<{ files?: RecentSourceFile[] }>(RECENT_IMPORTS_URL)
  ]);
  return {
    pending: Array.isArray(pending?.files) ? pending.files : [],
    recent: Array.isArray(recent?.files) ? recent.files : []
  };
}

const lotLabel = (lot: PendingLot, preview: CsvPreview | null = lot.preview) => {
  const lots = lotNumbers(preview);
  return lots.length === 0 ? "Lot number not known" : lots.length === 1 ? `Lot ${lots[0]}` : `Lots ${lots.join(", ")}`;
};

/** Just the lot number(s), for the delete confirmation. */
const lotNumberText = (preview: CsvPreview | null) => {
  const lots = lotNumbers(preview);
  return lots.length === 0 ? "Not known (no template yet)" : lots.join(", ");
};

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

function PendingList({ lots, onOpen }: { lots: PendingLot[]; onOpen: (lot: PendingLot) => void }) {
  return (
    <>
      <h3 className="iosws-section-title">Pending Imports</h3>
      {lots.length === 0 ? (
        <p className="iosws-empty">No pending imports.</p>
      ) : (
        <ul className="iosws-card-list" aria-label="Pending Imports">
          {lots.map((lot) => {
            const status = pendingLotStatus(lot);
            return (
              <li key={lot.id}>
                <button
                  type="button"
                  className={`iosws-csv-pending-item ${status === "ready" ? "iosws-csv-pending-ready" : "iosws-csv-pending-attention"}`}
                  onClick={() => onOpen(lot)}
                  aria-label={`${lotLabel(lot)}, ${lot.sourceFilename}, ${PENDING_STATUS_LABELS[status]}`}
                >
                  <span className="iosws-csv-pending-main">
                    <span className="iosws-csv-pending-head">
                      <span className="iosws-csv-pending-name">{lotLabel(lot)}</span>
                      <span className={`iosws-badge iosws-csv-pending-status iosws-csv-pending-status-${status}`}>{PENDING_STATUS_LABELS[status]}</span>
                    </span>
                    <span className="iosws-csv-pending-meta">{lot.sourceFilename}</span>
                    <span className="iosws-csv-pending-meta">{[lot.templateName, formatUploadedAt(lot.uploadedAt)].filter(Boolean).join(" · ")}</span>
                  </span>
                  <svg className="iosws-csv-pending-chevron" viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M7.5 4.5 13 10l-5.5 5.5" />
                  </svg>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function RecentList({ files }: { files: RecentSourceFile[] }) {
  return (
    <>
      <h3 className="iosws-section-title">Recent Imports</h3>
      {files.length === 0 ? (
        <p className="iosws-empty">No CSV files uploaded yet.</p>
      ) : (
        <ul className="iosws-card-list" aria-label="Recent Imports">
          {files.map((f) => (
            <li key={f.id} className="iosws-card iosws-csv-recent">
              <div className="iosws-card-head">
                <h4 className="iosws-card-title iosws-csv-recent-name">{f.filename}</h4>
                <span className={`iosws-badge iosws-csv-status iosws-csv-status-${f.status}`}>{STATUS_LABELS[f.status] ?? f.status}</span>
              </div>
              <p className="iosws-csv-recent-meta">
                {[f.templateName, formatUploadedAt(f.uploadedAt), f.rowCount !== null ? `${f.rowCount.toLocaleString()} rows` : null].filter(Boolean).join(" · ")}
              </p>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Delete confirmation
// ---------------------------------------------------------------------------

function DeleteDialog({ lot, lotNumber, busy, error, onCancel, onConfirm }: {
  lot: PendingLot;
  lotNumber: string;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const titleId = useId();
  return createPortal(
    <ModalOverlay onClose={busy ? () => undefined : onCancel} contentClassName="iosws-csv-confirm" titleId={titleId} trapFocus>
      <h2 id={titleId} className="iosws-csv-confirm-title">
        Delete pending lot?
      </h2>
      <dl className="iosws-csv-facts" aria-label="Pending lot">
        <div>
          <dt>Lot</dt>
          <dd>{lotNumber}</dd>
        </div>
        <div>
          <dt>File</dt>
          <dd>{lot.sourceFilename}</dd>
        </div>
      </dl>
      <p className="iosws-csv-confirm-note">
        This removes the lot from Pending Imports. It doesn't delete any recorded yield, and the file stays in Recent Imports.
      </p>
      {error ? (
        <p className="iosws-notice iosws-notice-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="iosws-csv-confirm-actions">
        <button type="button" className="iosws-csv-secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="iosws-csv-danger" onClick={onConfirm} disabled={busy} aria-busy={busy}>
          {busy ? "Deleting…" : "Delete pending lot"}
        </button>
      </div>
    </ModalOverlay>,
    document.body
  );
}

// ---------------------------------------------------------------------------
// One pending lot
// ---------------------------------------------------------------------------

type Check = { kind: "checking" } | { kind: "ready"; preview: CsvPreview } | { kind: "failed"; message: string };

function PendingLotDetail({ lot, canEdit, onBack, onChanged, onDeleted }: {
  lot: PendingLot;
  canEdit: boolean;
  onBack: () => void;
  onChanged: () => void;
  onDeleted: (message: string) => void;
}) {
  const [check, setCheck] = useState<Check>(() =>
    lot.needsTemplate || !lot.sourceFileId || !lot.templateId ? { kind: "failed", message: "" } : { kind: "checking" }
  );
  const [importing, setImporting] = useState<{ done: number } | null>(null);
  const [outcomes, setOutcomes] = useState<GroupImportOutcome[] | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const importLock = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  // The same preview and validation desktop runs when a pending lot is reviewed.
  useEffect(() => {
    if (lot.needsTemplate || !lot.sourceFileId || !lot.templateId) return;
    let active = true;
    previewCsv(lot.sourceFileId, lot.templateId)
      .then((preview) => active && setCheck({ kind: "ready", preview }))
      .catch((e) => active && setCheck({ kind: "failed", message: e instanceof CsvImportError ? e.message : "GrowLink couldn't check this lot right now." }));
    return () => {
      active = false;
    };
  }, [lot]);

  useEffect(() => heading.current?.focus(), []);

  const preview = check.kind === "ready" ? check.preview : null;
  const label = lotLabel(lot, preview ?? lot.preview);
  const alreadyImported = isAlreadyImported(preview ?? lot.preview);
  const deletable = canEdit && canDeletePendingLot({ preview: preview ?? lot.preview }) && outcomes === null;

  async function onImport() {
    if (importLock.current || !preview || !canImportPreview(preview) || !lot.sourceFileId || !lot.templateId) return;
    importLock.current = true;
    setImporting({ done: 0 });
    try {
      const result = await importAllGroups(lot.sourceFileId, lot.templateId, preview.groups, (done) => setImporting({ done }));
      setOutcomes(result);
      if (result.some((o) => o.ok)) onChanged();
    } finally {
      importLock.current = false;
      setImporting(null);
    }
  }

  async function onDelete() {
    setDeleting(true);
    setDeleteError(null);
    try {
      await deletePendingLot(lot.id);
      setConfirming(false);
      onDeleted(`Deleted pending ${label.charAt(0).toLowerCase()}${label.slice(1)} (${lot.sourceFilename}). No yield was changed.`);
    } catch (e) {
      setDeleteError(e instanceof CsvImportError ? e.message : "This pending lot couldn't be deleted right now. Try again.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <section className="iosws-csv-detail" aria-labelledby="iosws-csv-detail-title">
      <button type="button" className="iosws-csv-back" onClick={onBack} disabled={importing !== null}>
        ‹ Pending Imports
      </button>
      <h3 id="iosws-csv-detail-title" className="iosws-csv-detail-title" tabIndex={-1} ref={heading}>
        {label}
      </h3>
      <p className="iosws-csv-pending-meta">
        {[lot.sourceFilename, formatUploadedAt(lot.uploadedAt)].filter(Boolean).join(" · ")}
      </p>

      {outcomes ? (
        <ResultCard templateName={lot.templateName ?? "Template"} outcomes={outcomes} onReset={onBack} />
      ) : lot.needsTemplate ? (
        <p className="iosws-notice iosws-notice-stale">No saved template matches this file yet. Set one up in CSV Templates in GrowLink on desktop.</p>
      ) : check.kind === "checking" ? (
        <p className="iosws-csv-progress" role="status">
          Checking this lot…
        </p>
      ) : check.kind === "failed" ? (
        <p className="iosws-notice iosws-notice-error" role="alert">
          {check.message || lot.error || "GrowLink couldn't check this lot."}
        </p>
      ) : (
        <PreviewCard file={{ filename: lot.sourceFilename }} templateName={lot.templateName ?? "Template"} preview={check.preview} />
      )}

      {canEdit && preview && !outcomes ? (
        <button
          type="button"
          className="iosws-csv-import"
          disabled={importing !== null || !canImportPreview(preview)}
          aria-busy={importing !== null}
          onClick={() => void onImport()}
        >
          {importing
            ? preview.groups.length > 1
              ? `Importing ${Math.min(importing.done + 1, preview.groups.length)} of ${preview.groups.length}…`
              : "Importing…"
            : "Import"}
        </button>
      ) : null}

      {deletable ? (
        <button type="button" className="iosws-csv-delete" onClick={() => setConfirming(true)} disabled={importing !== null}>
          Delete pending lot
        </button>
      ) : null}

      {alreadyImported && !outcomes ? (
        <p className="iosws-csv-hint">This lot has already been imported, so it can't be imported again or deleted here. Review it in CSV Templates in GrowLink on desktop.</p>
      ) : null}
      {!canEdit ? <p className="iosws-csv-hint">Importing or deleting pending lots needs Yield edit access.</p> : null}

      {confirming ? (
        <DeleteDialog
          lot={lot}
          lotNumber={lotNumberText(preview ?? lot.preview)}
          busy={deleting}
          error={deleteError}
          onCancel={() => {
            setConfirming(false);
            setDeleteError(null);
          }}
          onConfirm={() => void onDelete()}
        />
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function CsvImportsPage() {
  const { can } = usePermissions();
  const canEdit = can("yield:edit");
  const { state, refresh } = useWorkspaceResource("csv-imports", loadCsvImports);
  const [open, setOpen] = useState<PendingLot | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  return (
    <WorkspacePageFrame
      title="CSV Imports"
      subtitle="Pending lots to review, and recently uploaded CSV files. Upload CSV files in GrowLink on desktop or with the GrowLink Agent."
      state={state}
      onRefresh={() => void refresh()}
      loadingText="Loading CSV imports…"
      errorText="Couldn't load CSV imports. Check your connection and try again."
      forbiddenText="You don't have access to CSV imports."
    >
      {(data) =>
        open ? (
          <PendingLotDetail
            key={open.id}
            lot={open}
            canEdit={canEdit}
            onBack={() => setOpen(null)}
            onChanged={() => void refresh()}
            onDeleted={(done) => {
              setOpen(null);
              setMessage(done);
              void refresh();
            }}
          />
        ) : (
          <>
            {message ? (
              <p className="iosws-notice iosws-csv-done" role="status">
                {message}
              </p>
            ) : null}
            <PendingList
              lots={data.pending}
              onOpen={(lot) => {
                setMessage(null);
                setOpen(lot);
              }}
            />
            <RecentList files={data.recent} />
          </>
        )
      }
    </WorkspacePageFrame>
  );
}
