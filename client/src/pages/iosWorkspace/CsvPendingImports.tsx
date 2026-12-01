import { useEffect, useId, useRef, useState } from "react";
import { reprocessConfirmationNotes, reprocessConfirmationText, reprocessSummaryText } from "../csvReprocess";
import { CheckIcon, PreviewCard, ResultCard } from "./CsvImportParts";
import {
  CsvImportError,
  canImportPreview,
  formatKg,
  formatPackDates,
  formatUploadedAt,
  importAllGroups,
  issueMessage,
  previewCsv,
  type CsvPreview,
  type CsvTemplateOption,
  type GroupImportOutcome
} from "./csvImports";
import {
  canImportCard,
  importWeek,
  latestUpload,
  planReprocess,
  runReprocess,
  weekLabel,
  type ImportWeekResult,
  type PendingQueue,
  type ReprocessResult,
  type UnmatchedPending,
  type WeeklyCard
} from "./csvPending";
import type { WorkspaceResource } from "./workspaceData";

// Pending Imports: the Agent's queue, exactly as the desktop CSV Templates
// tab shows it — matched files as weekly variety cards, and files that
// still need a template. Opening an item only reads; importing is always a
// separate tap on Import, which runs the desktop's own import request.

export type OpenPending = { kind: "card"; cardKey: string } | { kind: "file"; id: string };

const DESKTOP_TEMPLATES = "Yield Data Entry → CSV Templates";
const errorText = (error: unknown, fallback: string) => (error instanceof CsvImportError ? error.message : fallback);

function Chevron() {
  return (
    <svg className="iosws-csv-pending-chevron" viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M7.5 4.5 13 10l-5.5 5.5" />
    </svg>
  );
}

function BackButton({ onBack }: { onBack: () => void }) {
  return (
    <button type="button" className="iosws-csv-back" onClick={onBack}>
      <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12.5 4.5 7 10l5.5 5.5" />
      </svg>
      Pending Imports
    </button>
  );
}

function unmatchedStatus(item: UnmatchedPending): string {
  if (item.error || !item.sourceFileId) return "Can't be read";
  return item.matchKind === "close" ? "Template changed" : "Needs template";
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

export function PendingImportsSection({
  state,
  onRetry,
  onOpen
}: {
  state: WorkspaceResource<PendingQueue>;
  onRetry: () => void;
  onOpen: (item: OpenPending) => void;
}) {
  const queue = state.status === "ready" || state.status === "stale" ? state.data : null;
  const count = queue ? queue.cards.length + queue.unmatched.length : 0;

  return (
    <section className="iosws-csv-pending" aria-labelledby="iosws-csv-pending-title" aria-busy={state.status === "loading"}>
      <h3 id="iosws-csv-pending-title" className="iosws-csv-pending-title">
        Pending Imports
        {count > 0 ? <span className="iosws-csv-pending-count">{count}</span> : null}
      </h3>

      {state.status === "loading" ? <p className="iosws-csv-progress">Loading pending imports…</p> : null}

      {state.status === "error" ? (
        <div className={`iosws-notice ${state.forbidden ? "iosws-notice-forbidden" : "iosws-notice-error"}`} role="alert">
          <p>{state.forbidden ? "You don't have access to pending imports." : "Couldn't load pending imports. Check your connection and try again."}</p>
          {state.forbidden ? null : (
            <button type="button" className="iosws-retry" onClick={onRetry}>
              Try again
            </button>
          )}
        </div>
      ) : null}

      {state.status === "stale" ? (
        <p className="iosws-notice iosws-notice-stale" role="alert">
          Couldn't refresh pending imports. Showing the last list loaded.
        </p>
      ) : null}

      {queue && count === 0 ? <p className="iosws-empty">No pending imports.</p> : null}

      {queue && count > 0 ? (
        <ul className="iosws-csv-pending-list" aria-label="Pending Imports">
          {queue.cards.map((card) => {
            const ready = canImportCard(card);
            const received = latestUpload(card);
            return (
              <li key={card.cardKey}>
                <button
                  type="button"
                  className={`iosws-csv-pending-item ${ready ? "iosws-csv-pending-ready" : "iosws-csv-pending-attention"}`}
                  onClick={() => onOpen({ kind: "card", cardKey: card.cardKey })}
                >
                  <span className="iosws-csv-pending-main">
                    <span className="iosws-csv-pending-head">
                      <span className="iosws-csv-pending-name">
                        {card.varietyName} · {weekLabel(card)}
                      </span>
                      <span className={`iosws-badge iosws-csv-status ${ready ? "" : "iosws-csv-status-pending"}`}>{ready ? "Ready" : "Needs attention"}</span>
                    </span>
                    <span className="iosws-csv-pending-meta">
                      {formatKg(card.mappedKg)} · {card.lotCount} {card.lotCount === 1 ? "lot" : "lots"} · {card.sourceFileCount}{" "}
                      {card.sourceFileCount === 1 ? "file" : "files"}
                    </span>
                    <span className="iosws-csv-pending-meta">
                      {[card.templateNames.join(", "), received ? `Received ${formatUploadedAt(received)}` : null].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  <Chevron />
                </button>
              </li>
            );
          })}
          {queue.unmatched.map((item) => (
            <li key={item.id}>
              <button type="button" className="iosws-csv-pending-item iosws-csv-pending-attention" onClick={() => onOpen({ kind: "file", id: item.id })}>
                <span className="iosws-csv-pending-main">
                  <span className="iosws-csv-pending-head">
                    <span className="iosws-csv-pending-name">{item.sourceFilename}</span>
                    <span className="iosws-badge iosws-csv-status iosws-csv-status-needs_template">{unmatchedStatus(item)}</span>
                  </span>
                  <span className="iosws-csv-pending-meta">Received {formatUploadedAt(item.uploadedAt)}</span>
                </span>
                <Chevron />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Recheck against current templates (desktop's Reprocess: dry run, confirm,
// run). Re-points pending rows only; never imports.
// ---------------------------------------------------------------------------

function RecheckTemplates({ pendingImportIds, onDone }: { pendingImportIds: string[]; onDone: (summary: string) => void }) {
  const [step, setStep] = useState<
    | { kind: "idle" }
    | { kind: "planning" }
    | { kind: "confirm"; plan: ReprocessResult }
    | { kind: "running" }
    | { kind: "done"; message: string }
    | { kind: "failed"; message: string }
  >({ kind: "idle" });
  const running = useRef(false);

  async function plan() {
    setStep({ kind: "planning" });
    try {
      const result = await planReprocess(pendingImportIds);
      setStep(result.updated > 0 ? { kind: "confirm", plan: result } : { kind: "done", message: "Already using the current templates — nothing to change." });
    } catch (error) {
      setStep({ kind: "failed", message: errorText(error, "Couldn't check these files against the current templates.") });
    }
  }

  async function run() {
    if (running.current) return;
    running.current = true;
    setStep({ kind: "running" });
    try {
      const result = await runReprocess(pendingImportIds);
      const message = reprocessSummaryText(result);
      setStep({ kind: "done", message });
      onDone(message);
    } catch (error) {
      setStep({ kind: "failed", message: errorText(error, "Couldn't recheck these files right now. Try again.") });
    } finally {
      running.current = false;
    }
  }

  if (step.kind === "confirm") {
    return (
      <div className="iosws-notice iosws-notice-stale">
        <p>{reprocessConfirmationText(step.plan, "card")}</p>
        {reprocessConfirmationNotes(step.plan).map((note) => (
          <p key={note}>{note}</p>
        ))}
        <div className="iosws-csv-actions">
          <button type="button" className="iosws-csv-secondary" onClick={() => void run()}>
            Recheck
          </button>
          <button type="button" className="iosws-csv-secondary" onClick={() => setStep({ kind: "idle" })}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <button
        type="button"
        className="iosws-csv-secondary"
        disabled={step.kind === "planning" || step.kind === "running"}
        onClick={() => void plan()}
      >
        {step.kind === "planning" ? "Checking…" : step.kind === "running" ? "Rechecking…" : "Recheck with current templates"}
      </button>
      {step.kind === "done" ? <p className="iosws-csv-hint" role="status">{step.message}</p> : null}
      {step.kind === "failed" ? (
        <p className="iosws-notice iosws-notice-error" role="alert">
          {step.message}
        </p>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// A weekly card
// ---------------------------------------------------------------------------

function ImportWeekResultCard({ result, onBack }: { result: ImportWeekResult; onBack: () => void }) {
  const imported = result.results.filter((r) => r.status === "imported");
  const failed = result.results.filter((r) => r.status === "failed");
  const allOk = failed.length === 0;
  const noneOk = imported.length === 0;
  return (
    <div className={`iosws-card iosws-csv-result ${noneOk ? "iosws-csv-result-failed" : allOk ? "iosws-csv-result-ok" : "iosws-csv-result-partial"}`} role="status">
      <h3 className="iosws-csv-result-title">
        {allOk ? <CheckIcon /> : null}
        {allOk ? "Import complete" : noneOk ? "Import failed" : "Import partly complete"}
      </h3>
      {imported.length > 0 ? (
        <ul className="iosws-csv-result-lines">
          <li>{formatKg(result.totalKgImported)} imported</li>
          <li>
            {result.varietyName} · {weekLabel(result)}
          </li>
        </ul>
      ) : null}
      <ul className="iosws-csv-result-groups" aria-label="Files">
        {result.results.map((r, i) => (
          <li key={`${r.sourceFilename}-${r.lotNumber}-${i}`} className={r.status === "imported" ? undefined : "iosws-csv-result-group-failed"}>
            <span className="iosws-csv-result-group-name">{r.lotNumber ? `Lot ${r.lotNumber}` : r.sourceFilename}</span>
            <span>
              {r.status === "imported" ? (r.mode === "append" ? "Added to existing week" : "New weekly entry") : (r.error ?? "Import failed.")}
            </span>
          </li>
        ))}
      </ul>
      <button type="button" className="iosws-csv-secondary" onClick={onBack}>
        Back to Pending Imports
      </button>
    </div>
  );
}

function CardDetail({ card, canEdit, onBack, onChanged }: { card: WeeklyCard | null; canEdit: boolean; onBack: () => void; onChanged: () => void }) {
  // Kept here because the recheck control disappears once the card matches again.
  const [recheckNote, setRecheckNote] = useState<string | null>(null);
  const [phase, setPhase] = useState<{ kind: "idle" } | { kind: "importing" } | { kind: "done"; result: ImportWeekResult } | { kind: "failed"; message: string }>({
    kind: "idle"
  });
  const importing = useRef(false);

  if (phase.kind === "done") return <ImportWeekResultCard result={phase.result} onBack={onBack} />;
  if (!card) {
    return (
      <div className="iosws-csv-detail">
        <BackButton onBack={onBack} />
        <p className="iosws-empty">This item is no longer pending. It may have been imported or removed.</p>
      </div>
    );
  }

  const ready = canImportCard(card);
  const mismatched = card.matchStatus !== "exact";
  const unresolvedLabels = card.unresolvedLabelGroups.map((g) => g.rawValue);

  async function onImport() {
    // The ref stops a second tap that lands before the button re-renders as disabled.
    if (importing.current || !card || !canImportCard(card)) return;
    importing.current = true;
    setPhase({ kind: "importing" });
    try {
      const result = await importWeek(card.cardKey);
      setPhase({ kind: "done", result });
      if (result.results.some((r) => r.status === "imported")) onChanged();
    } catch (error) {
      setPhase({ kind: "failed", message: errorText(error, "This week couldn't be imported right now. Nothing was saved — try again.") });
    } finally {
      importing.current = false;
    }
  }

  return (
    <div className="iosws-csv-detail">
      <BackButton onBack={onBack} />
      <div className="iosws-card iosws-csv-preview">
        <h3 className="iosws-csv-detail-title">
          {card.varietyName} · {weekLabel(card)}
        </h3>
        <dl className="iosws-csv-facts">
          <div>
            <dt>Mapped weight</dt>
            <dd>{formatKg(card.mappedKg)}</dd>
          </div>
          <div>
            <dt>{card.lotCount === 1 ? "Lot" : "Lots"}</dt>
            <dd>
              {card.lots.length > 0
                ? card.lots.map((l) => [l.lotNumber ?? "No lot number", l.packedDate ? formatPackDates(l.packedDate, l.packedDate) : null].filter(Boolean).join(" · ")).join("; ")
                : card.lotCount}
            </dd>
          </div>
          <div>
            <dt>Template</dt>
            <dd>{card.templateNames.join(", ") || "Not recorded"}</dd>
          </div>
          <div>
            <dt>Average fruit weight</dt>
            <dd>{card.combinedAverageFruitWeightG !== null ? `${card.combinedAverageFruitWeightG.toFixed(1)} g` : "Not available"}</dd>
          </div>
          <div>
            <dt>kg/m²</dt>
            <dd>{card.kgPerM2 !== null ? card.kgPerM2.toFixed(2) : "Area not set"}</dd>
          </div>
          {card.ignoredKg > 0 ? (
            <div>
              <dt>Ignored</dt>
              <dd>{formatKg(card.ignoredKg)}</dd>
            </div>
          ) : null}
          {card.unresolvedKg > 0 ? (
            <div>
              <dt>Unmapped</dt>
              <dd>{formatKg(card.unresolvedKg)}</dd>
            </div>
          ) : null}
        </dl>

        {Object.keys(card.sizeKg).length > 0 ? (
          <>
            <h4 className="iosws-csv-subtitle">Sizes</h4>
            <dl className="iosws-csv-sizes">
              {Object.entries(card.sizeKg).map(([size, kg]) => (
                <div key={size}>
                  <dt>{size}</dt>
                  <dd>{formatKg(kg)}</dd>
                </div>
              ))}
            </dl>
          </>
        ) : null}

        {card.blockingIssues.length > 0 || unresolvedLabels.length > 0 || !ready ? (
          <div className="iosws-notice iosws-notice-error" role="alert">
            <p className="iosws-csv-notice-title">This week can't be imported yet</p>
            <ul className="iosws-csv-issues">
              {unresolvedLabels.length > 0 ? (
                <li>
                  Unmapped size labels: {unresolvedLabels.join(", ")}. Map them in GrowLink on desktop ({DESKTOP_TEMPLATES}).
                </li>
              ) : null}
              {card.varietyId === null ? <li>No active variety in GrowLink matches “{card.varietyName}”.</li> : null}
              {card.blockingIssues.slice(0, 4).map((issue, i) => (
                <li key={i}>
                  {issue.sourceFilename ? `${issue.sourceFilename}: ` : ""}
                  {issueMessage(issue)}
                </li>
              ))}
            </ul>
            {card.blockingIssues.length > 4 ? <p>And {card.blockingIssues.length - 4} more. Review them in GrowLink on desktop.</p> : null}
          </div>
        ) : (
          <p className="iosws-csv-ok">
            <CheckIcon />
            Ready to import
          </p>
        )}

        {card.warnings.length > 0 ? (
          <details className="iosws-csv-notes">
            <summary>
              {card.warnings.length} {card.warnings.length === 1 ? "note" : "notes"}
            </summary>
            <ul>
              {card.warnings.map((w, i) => (
                <li key={i}>
                  {w.sourceFilename ? `${w.sourceFilename}: ` : ""}
                  {w.message}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>

      <h4 className="iosws-csv-subtitle">Files</h4>
      <ul className="iosws-card-list" aria-label="Files">
        {card.sources.map((s) => (
          <li key={s.pendingImportId} className="iosws-card iosws-csv-recent">
            <div className="iosws-card-head">
              <h5 className="iosws-card-title iosws-csv-recent-name">{s.sourceFilename}</h5>
              {s.matchStatus === "layout_mismatch" ? <span className="iosws-badge iosws-csv-status iosws-csv-status-pending">Layout changed</span> : null}
            </div>
            <p className="iosws-csv-recent-meta">
              {[s.lotNumber ? `Lot ${s.lotNumber}` : null, s.packedDate ? formatPackDates(s.packedDate, s.packedDate) : null, formatKg(s.mappedKg)]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <p className="iosws-csv-recent-meta">
              {[s.templateName, `Received ${formatUploadedAt(s.uploadedAt)}`].filter(Boolean).join(" · ")}
            </p>
          </li>
        ))}
      </ul>

      {canEdit && mismatched ? (
        <RecheckTemplates
          pendingImportIds={card.sources.map((s) => s.pendingImportId)}
          onDone={(note) => {
            setRecheckNote(note);
            onChanged();
          }}
        />
      ) : null}
      {recheckNote && !mismatched ? (
        <p className="iosws-csv-hint" role="status">
          Rechecked: {recheckNote}
        </p>
      ) : null}

      {phase.kind === "failed" ? (
        <p className="iosws-notice iosws-notice-error" role="alert">
          {phase.message}
        </p>
      ) : null}

      {canEdit ? (
        <button
          type="button"
          className="iosws-csv-import"
          disabled={!ready || phase.kind === "importing"}
          aria-busy={phase.kind === "importing"}
          onClick={() => void onImport()}
        >
          {phase.kind === "importing" ? "Importing…" : `Import ${formatKg(card.mappedKg)}`}
        </button>
      ) : (
        <p className="iosws-notice iosws-notice-forbidden">Importing needs Yield edit access. Ask your GrowLink admin.</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// A file that still needs a template
// ---------------------------------------------------------------------------

function UnmatchedDetail({
  item,
  templates,
  canEdit,
  onBack,
  onChanged
}: {
  item: UnmatchedPending | null;
  templates: CsvTemplateOption[];
  canEdit: boolean;
  onBack: () => void;
  onChanged: () => void;
}) {
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? "");
  const [recheckNote, setRecheckNote] = useState<string | null>(null);
  const [phase, setPhase] = useState<
    | { kind: "idle" }
    | { kind: "checking" }
    | { kind: "ready"; preview: CsvPreview; templateId: string }
    | { kind: "importing"; preview: CsvPreview; templateId: string; done: number }
    | { kind: "done"; outcomes: GroupImportOutcome[]; templateName: string }
    | { kind: "failed"; message: string }
  >({ kind: "idle" });
  const importing = useRef(false);
  const request = useRef(0);
  const selectId = useId();

  useEffect(() => {
    if (!templates.some((t) => t.id === templateId)) setTemplateId(templates[0]?.id ?? "");
  }, [templates, templateId]);

  if (phase.kind === "done") {
    return <ResultCard templateName={phase.templateName} outcomes={phase.outcomes} onReset={onBack} resetLabel="Back to Pending Imports" />;
  }
  if (!item) {
    return (
      <div className="iosws-csv-detail">
        <BackButton onBack={onBack} />
        <p className="iosws-empty">
          {recheckNote
            ? `Rechecked: ${recheckNote}. This file now matches a saved template — find it with its week in Pending Imports.`
            : "This item is no longer pending. It may have been imported or removed."}
        </p>
      </div>
    );
  }

  const readable = !!item.sourceFileId && !item.error;
  const reason = !readable
    ? "GrowLink couldn't read this file. Review it in GrowLink on desktop."
    : item.matchKind === "close"
      ? "This file looks like a saved template, but its layout has changed. The template needs updating in GrowLink on desktop."
      : `No saved template matches this file's layout. Set one up in GrowLink on desktop (${DESKTOP_TEMPLATES}), or try a saved template below.`;
  const template = templates.find((t) => t.id === templateId) ?? null;

  async function check() {
    if (!item?.sourceFileId || !templateId) return;
    const id = ++request.current;
    const forTemplate = templateId;
    setPhase({ kind: "checking" });
    try {
      const preview = await previewCsv(item.sourceFileId, forTemplate);
      if (id === request.current) setPhase({ kind: "ready", preview, templateId: forTemplate });
    } catch (error) {
      if (id === request.current) setPhase({ kind: "failed", message: errorText(error, "GrowLink couldn't check this file right now. Try again.") });
    }
  }

  async function onImport() {
    if (importing.current || phase.kind !== "ready" || !canImportPreview(phase.preview) || !item?.sourceFileId) return;
    const chosen = templates.find((t) => t.id === phase.templateId);
    if (!chosen) return;
    importing.current = true;
    const { preview } = phase;
    const sourceFileId = item.sourceFileId;
    setPhase({ kind: "importing", preview, templateId: chosen.id, done: 0 });
    try {
      const outcomes = await importAllGroups(sourceFileId, chosen.id, preview.groups, (done) =>
        setPhase({ kind: "importing", preview, templateId: chosen.id, done })
      );
      setPhase({ kind: "done", outcomes, templateName: chosen.name });
      if (outcomes.some((o) => o.ok)) onChanged();
    } finally {
      importing.current = false;
    }
  }

  const busy = phase.kind === "checking" || phase.kind === "importing";

  return (
    <div className="iosws-csv-detail">
      <BackButton onBack={onBack} />
      <div className="iosws-card iosws-csv-preview">
        <h3 className="iosws-csv-detail-title iosws-csv-recent-name">{item.sourceFilename}</h3>
        <p className="iosws-csv-recent-meta">Received {formatUploadedAt(item.uploadedAt)}</p>
        <p className="iosws-notice iosws-notice-stale">{reason}</p>
      </div>

      {readable && canEdit && templates.length > 0 ? (
        <div className="iosws-csv-uploader">
          <div className="iosws-csv-field">
            <label htmlFor={selectId} className="iosws-csv-label">
              Try a saved template
            </label>
            <select
              id={selectId}
              className="iosws-csv-select"
              value={templateId}
              disabled={busy}
              onChange={(e) => {
                request.current += 1;
                setTemplateId(e.target.value);
                setPhase({ kind: "idle" });
              }}
            >
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
          {phase.kind === "idle" || phase.kind === "checking" || phase.kind === "failed" ? (
            <button type="button" className="iosws-csv-secondary" disabled={busy} onClick={() => void check()}>
              {phase.kind === "checking" ? "Checking file…" : "Check file with this template"}
            </button>
          ) : null}
          {phase.kind === "failed" ? (
            <p className="iosws-notice iosws-notice-error" role="alert">
              {phase.message}
            </p>
          ) : null}
          {(phase.kind === "ready" || phase.kind === "importing") && template ? (
            <>
              <PreviewCard file={{ filename: item.sourceFilename }} templateName={template.name} preview={phase.preview} />
              <button
                type="button"
                className="iosws-csv-import"
                disabled={phase.kind === "importing" || !canImportPreview(phase.preview)}
                aria-busy={phase.kind === "importing"}
                onClick={() => void onImport()}
              >
                {phase.kind === "importing" ? "Importing…" : "Import CSV"}
              </button>
            </>
          ) : null}
          <RecheckTemplates
            pendingImportIds={[item.id]}
            onDone={(note) => {
              setRecheckNote(note);
              onChanged();
            }}
          />
        </div>
      ) : readable && !canEdit ? (
        <p className="iosws-notice iosws-notice-forbidden">Importing needs Yield edit access. Ask your GrowLink admin.</p>
      ) : null}
    </div>
  );
}

export function PendingDetail({
  open,
  queue,
  templates,
  canEdit,
  onBack,
  onChanged
}: {
  open: OpenPending;
  queue: PendingQueue | null;
  templates: CsvTemplateOption[];
  canEdit: boolean;
  onBack: () => void;
  onChanged: () => void;
}) {
  if (open.kind === "card") {
    const card = queue?.cards.find((c) => c.cardKey === open.cardKey) ?? null;
    return <CardDetail key={open.cardKey} card={card} canEdit={canEdit} onBack={onBack} onChanged={onChanged} />;
  }
  const item = queue?.unmatched.find((u) => u.id === open.id) ?? null;
  return <UnmatchedDetail key={open.id} item={item} templates={templates} canEdit={canEdit} onBack={onBack} onChanged={onChanged} />;
}
