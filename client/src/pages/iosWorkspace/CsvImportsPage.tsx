import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import { usePermissions } from "../../hooks/usePermissions";
import {
  CSV_ACCEPT,
  CsvImportError,
  RECENT_LIMIT,
  STATUS_LABELS,
  canImportPreview,
  checkCsvFile,
  formatUploadedAt,
  importAllGroups,
  previewCsv,
  uploadCsv,
  type CsvPreview,
  type CsvTemplateOption,
  type GroupImportOutcome,
  type ParseGridResult,
  type RecentSourceFile
} from "./csvImports";
import { FileIcon, PreviewCard, ResultCard } from "./CsvImportParts";
import { PendingDetail, PendingImportsSection, type OpenPending } from "./CsvPendingImports";
import { loadPendingQueue } from "./csvPending";
import { getWorkspaceJson, useWorkspaceResource } from "./workspaceData";
import { WorkspacePageFrame } from "./WorkspacePageFrame";

// Compact CSV Imports: pick a saved template, choose a CSV, check it, then
// import it with an intentional tap; below that, the Agent's pending imports
// (the desktop's Pending CSV Imports queue) and recently uploaded files. Template setup stays on desktop
// (Yield Data Entry → CSV Templates); this page only uses what is saved
// there, through the same server pipeline (see csvImports.ts).

type PageData = { templates: CsvTemplateOption[]; recent: RecentSourceFile[] };

async function loadCsvImports(): Promise<PageData> {
  const [templates, recent] = await Promise.all([
    getWorkspaceJson<CsvTemplateOption[]>("/api/csv-templates"),
    getWorkspaceJson<{ files: RecentSourceFile[] }>(`/api/csv-templates/source-files?limit=${RECENT_LIMIT}`)
  ]);
  return {
    templates: (Array.isArray(templates) ? templates : []).filter((t) => t.isActive && t.isCurrent),
    recent: Array.isArray(recent?.files) ? recent.files : []
  };
}

type Uploaded = { filename: string } & ParseGridResult;

type Phase =
  | { kind: "idle" }
  | { kind: "uploading"; filename: string }
  | { kind: "checking"; file: Uploaded }
  | { kind: "ready"; file: Uploaded; preview: CsvPreview }
  | { kind: "failed"; file: Uploaded | null; message: string }
  | { kind: "importing"; file: Uploaded; preview: CsvPreview; done: number }
  | { kind: "done"; file: Uploaded; templateName: string; outcomes: GroupImportOutcome[] };

function CsvUploader({ templates, onImported }: { templates: CsvTemplateOption[]; onImported: () => void }) {
  const [templateId, setTemplateId] = useState<string>(templates[0]?.id ?? "");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const inputRef = useRef<HTMLInputElement>(null);
  const importing = useRef(false);
  const request = useRef(0);
  const selectId = useId();

  // Keep a valid selection if the template list changes on refresh.
  useEffect(() => {
    if (!templates.some((t) => t.id === templateId)) setTemplateId(templates[0]?.id ?? "");
  }, [templates, templateId]);

  const template = templates.find((t) => t.id === templateId) ?? null;
  const busy = phase.kind === "uploading" || phase.kind === "checking" || phase.kind === "importing";

  async function check(file: Uploaded, forTemplateId: string) {
    const id = ++request.current;
    setPhase({ kind: "checking", file });
    try {
      const preview = await previewCsv(file.sourceFileId, forTemplateId);
      if (id === request.current) setPhase({ kind: "ready", file, preview });
    } catch (error) {
      if (id === request.current) {
        setPhase({ kind: "failed", file, message: error instanceof CsvImportError ? error.message : "GrowLink couldn't check this file right now. Try again." });
      }
    }
  }

  async function onFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !templateId) return;
    const problem = checkCsvFile(file);
    if (problem) {
      setPhase({ kind: "failed", file: null, message: problem });
      return;
    }
    const id = ++request.current;
    setPhase({ kind: "uploading", filename: file.name });
    try {
      const parsed = await uploadCsv(file);
      if (id !== request.current) return;
      await check({ filename: file.name, ...parsed }, templateId);
    } catch (error) {
      if (id === request.current) {
        setPhase({ kind: "failed", file: null, message: error instanceof CsvImportError ? error.message : "GrowLink couldn't read this file. Try again." });
      }
    }
  }

  function onTemplateChange(nextId: string) {
    setTemplateId(nextId);
    if (phase.kind === "ready" || (phase.kind === "failed" && phase.file)) void check(phase.file!, nextId);
  }

  async function onImport() {
    // The ref blocks a second tap that lands before React re-renders the disabled button.
    if (importing.current || phase.kind !== "ready" || !canImportPreview(phase.preview) || !template) return;
    importing.current = true;
    const { file, preview } = phase;
    setPhase({ kind: "importing", file, preview, done: 0 });
    try {
      const outcomes = await importAllGroups(file.sourceFileId, template.id, preview.groups, (done) =>
        setPhase({ kind: "importing", file, preview, done })
      );
      setPhase({ kind: "done", file, templateName: template.name, outcomes });
      if (outcomes.some((o) => o.ok)) onImported();
    } finally {
      importing.current = false;
    }
  }

  function reset() {
    request.current += 1;
    setPhase({ kind: "idle" });
  }

  if (templates.length === 0) {
    return (
      <p className="iosws-empty">
        No CSV templates are set up yet. Create one in GrowLink on desktop, under Yield Data Entry → CSV Templates.
      </p>
    );
  }

  const file = "file" in phase ? phase.file : null;
  const filename = phase.kind === "uploading" ? phase.filename : file?.filename;
  const suggested =
    file && file.match.kind === "exact" && file.match.templateId && file.match.templateId !== templateId
      ? templates.find((t) => t.id === file.match.templateId)
      : undefined;

  return (
    <div className="iosws-csv-uploader">
      <div className="iosws-csv-field">
        <label htmlFor={selectId} className="iosws-csv-label">
          Template
        </label>
        <select
          id={selectId}
          className="iosws-csv-select"
          value={templateId}
          disabled={busy}
          onChange={(e) => onTemplateChange(e.target.value)}
        >
          {templates.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </div>

      {phase.kind === "done" ? (
        <ResultCard templateName={phase.templateName} outcomes={phase.outcomes} onReset={reset} />
      ) : (
        <>
          <label className={`iosws-csv-pick${busy ? " iosws-csv-pick-busy" : ""}`}>
            <input
              ref={inputRef}
              type="file"
              accept={CSV_ACCEPT}
              className="iosws-csv-file-input"
              disabled={busy}
              onChange={(e) => void onFile(e)}
            />
            <FileIcon />
            <span className="iosws-csv-pick-text">
              <span className="iosws-csv-pick-title">{filename ? "Choose a different CSV" : "Upload CSV"}</span>
              <span className="iosws-csv-pick-note">{filename ?? "Pick a CSV file from Files"}</span>
            </span>
          </label>

          <p className="iosws-csv-progress" role="status" aria-live="polite">
            {phase.kind === "uploading" ? "Uploading…" : phase.kind === "checking" ? "Checking file…" : ""}
          </p>

          {phase.kind === "failed" ? (
            <p className="iosws-notice iosws-notice-error" role="alert">
              {phase.message}
            </p>
          ) : null}

          {suggested && (phase.kind === "ready" || phase.kind === "failed") ? (
            <div className="iosws-notice iosws-notice-stale">
              <p>This file matches the “{suggested.name}” template.</p>
              <button type="button" className="iosws-csv-secondary" onClick={() => onTemplateChange(suggested.id)}>
                Use {suggested.name}
              </button>
            </div>
          ) : null}

          {(phase.kind === "ready" || phase.kind === "importing") && template ? (
            <>
              <PreviewCard file={phase.file} templateName={template.name} preview={phase.preview} />
              <button
                type="button"
                className="iosws-csv-import"
                disabled={phase.kind === "importing" || !canImportPreview(phase.preview)}
                aria-busy={phase.kind === "importing"}
                onClick={() => void onImport()}
              >
                {phase.kind === "importing"
                  ? phase.preview.groups.length > 1
                    ? `Importing ${Math.min(phase.done + 1, phase.preview.groups.length)} of ${phase.preview.groups.length}…`
                    : "Importing…"
                  : "Import CSV"}
              </button>
            </>
          ) : null}
        </>
      )}
    </div>
  );
}

function RecentImports({ files }: { files: RecentSourceFile[] }) {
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
                <span className={`iosws-badge iosws-csv-status iosws-csv-status-${f.status}`}>{STATUS_LABELS[f.status]}</span>
              </div>
              <p className="iosws-csv-recent-meta">
                {[f.templateName, formatUploadedAt(f.uploadedAt), f.rowCount !== null ? `${f.rowCount.toLocaleString()} rows` : null]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export default function CsvImportsPage() {
  const { can } = usePermissions();
  const { state, refresh } = useWorkspaceResource("csv-imports", loadCsvImports);
  const pending = useWorkspaceResource("csv-imports-pending", loadPendingQueue);
  const [open, setOpen] = useState<OpenPending | null>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const canImport = can("yield:edit");
  const refreshPending = pending.refresh;

  // After anything is imported or re-matched, both lists are reloaded, so an
  // imported item leaves Pending Imports and shows up in Recent Imports.
  const refreshAll = useCallback(() => {
    void refresh();
    void refreshPending();
  }, [refresh, refreshPending]);

  useEffect(() => {
    if (open) detailRef.current?.scrollIntoView?.({ block: "start" });
  }, [open]);

  const queue = pending.state.status === "ready" || pending.state.status === "stale" ? pending.state.data : null;

  return (
    <WorkspacePageFrame
      title="CSV Imports"
      subtitle="Upload production CSV files using templates configured in GrowLink."
      state={state}
      onRefresh={refreshAll}
      loadingText="Loading CSV templates…"
      errorText="Couldn't load CSV templates. Check your connection and try again."
      forbiddenText="You don't have access to CSV imports."
    >
      {(data) => (
        <>
          {open ? (
            <div ref={detailRef}>
              <PendingDetail
                open={open}
                queue={queue}
                templates={data.templates}
                canEdit={canImport}
                onBack={() => setOpen(null)}
                onChanged={refreshAll}
              />
            </div>
          ) : null}
          {/* Hidden rather than unmounted while an item is open, so a file
              being checked in the uploader isn't lost. */}
          <div hidden={open !== null}>
            {canImport ? (
              <CsvUploader templates={data.templates} onImported={refreshAll} />
            ) : (
              <p className="iosws-notice iosws-notice-forbidden">Importing CSV files needs Yield edit access. Ask your GrowLink admin.</p>
            )}
            <PendingImportsSection state={pending.state} onRetry={() => void refreshPending()} onOpen={setOpen} />
            <RecentImports files={data.recent} />
          </div>
        </>
      )}
    </WorkspacePageFrame>
  );
}
