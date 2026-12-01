import {
  canImportPreview,
  countRows,
  formatKg,
  formatPackDates,
  issueMessage,
  sumKg,
  summarizePreview,
  type CsvPreview,
  type GroupImportOutcome
} from "./csvImports";

// The check and result cards of a CSV import, shared by a manual upload and
// a pending Agent file tried with a saved template.

const MAX_LISTED_ISSUES = 4;

export function CheckIcon() {
  return (
    <svg viewBox="0 0 20 20" width="22" height="22" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4.5 10.5 8.5 14.5 15.5 6" />
    </svg>
  );
}

export function FileIcon() {
  return (
    <svg viewBox="0 0 20 20" width="26" height="26" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 2.5h6.5L15 6v11.5H5z" />
      <path d="M11.5 2.5V6H15M10 15V9M7.5 11.5 10 9l2.5 2.5" />
    </svg>
  );
}

export function PreviewCard({ file, templateName, preview }: { file: { filename: string }; templateName: string; preview: CsvPreview }) {
  const s = summarizePreview(preview);
  const issues = preview.validationIssues;
  const warnings = preview.warnings ?? [];
  const importable = canImportPreview(preview);

  return (
    <div className="iosws-card iosws-csv-preview" aria-label="File check">
      <dl className="iosws-csv-facts">
        <div>
          <dt>File</dt>
          <dd>{file.filename}</dd>
        </div>
        <div>
          <dt>Template</dt>
          <dd>{templateName}</dd>
        </div>
        <div>
          <dt>Rows</dt>
          <dd>{s.rowCount.toLocaleString()} detected</dd>
        </div>
        <div>
          <dt>Pack dates</dt>
          <dd>{formatPackDates(s.firstPackDate, s.lastPackDate)}</dd>
        </div>
        <div>
          <dt>Mapped weight</dt>
          <dd>{formatKg(s.mappedKg)}</dd>
        </div>
        {s.groupCount > 1 ? (
          <div>
            <dt>Lots</dt>
            <dd>{s.lots.length > 0 ? `${s.lots.length} lots` : `${s.groupCount} groups`}</dd>
          </div>
        ) : s.lots.length === 1 ? (
          <div>
            <dt>Lot</dt>
            <dd>{s.lots[0]}</dd>
          </div>
        ) : null}
        {s.ignoredRows > 0 ? (
          <div>
            <dt>Ignored</dt>
            <dd>
              {s.ignoredRows.toLocaleString()} {s.ignoredRows === 1 ? "row" : "rows"}
              {s.ignoredKg > 0 ? ` · ${formatKg(s.ignoredKg)}` : ""}
            </dd>
          </div>
        ) : null}
      </dl>

      {issues.length > 0 ? (
        <div className="iosws-notice iosws-notice-error" role="alert">
          <p className="iosws-csv-notice-title">This file can't be imported yet</p>
          <ul className="iosws-csv-issues">
            {issues.slice(0, MAX_LISTED_ISSUES).map((issue, i) => (
              <li key={i}>{issueMessage(issue)}</li>
            ))}
          </ul>
          {issues.length > MAX_LISTED_ISSUES ? (
            <p>
              And {issues.length - MAX_LISTED_ISSUES} more. Open CSV Templates in GrowLink on desktop to review them.
            </p>
          ) : null}
        </div>
      ) : !importable ? (
        <p className="iosws-notice iosws-notice-error" role="alert">
          No importable data was found in this file.
        </p>
      ) : (
        <p className="iosws-csv-ok">
          <CheckIcon />
          Ready to import
        </p>
      )}

      {warnings.length > 0 ? (
        <details className="iosws-csv-notes">
          <summary>
            {warnings.length} {warnings.length === 1 ? "note" : "notes"}
          </summary>
          <ul>
            {warnings.map((w, i) => (
              <li key={i}>{w.message}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

export function ResultCard({ templateName, outcomes, onReset, resetLabel = "Import another file" }: { templateName: string; outcomes: GroupImportOutcome[]; onReset: () => void; resetLabel?: string }) {
  const imported = outcomes.filter((o): o is Extract<GroupImportOutcome, { ok: true }> => o.ok);
  const failed = outcomes.filter((o): o is Extract<GroupImportOutcome, { ok: false }> => !o.ok);
  const groups = imported.map((o) => o.group);
  const included = countRows(groups, "included");
  const ignored = countRows(groups, "ignored");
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
          <li>
            {included.toLocaleString()} {included === 1 ? "row" : "rows"} processed
          </li>
          <li>{formatKg(sumKg(groups))} imported</li>
          {ignored > 0 ? (
            <li>
              {ignored.toLocaleString()} {ignored === 1 ? "row" : "rows"} ignored
            </li>
          ) : null}
        </ul>
      ) : null}
      <ul className="iosws-csv-result-groups" aria-label="Lots">
        {outcomes.map((o) => (
          <li key={o.groupKey} className={o.ok ? undefined : "iosws-csv-result-group-failed"}>
            <span className="iosws-csv-result-group-name">
              {o.group.lotNumber ? `Lot ${o.group.lotNumber}` : (o.group.varietyRaw ?? "Data")}
              {o.group.isoWeek !== null ? ` · week ${o.group.isoWeek}` : ""}
            </span>
            <span>{o.ok ? (o.mode === "create" ? "New weekly entry" : "Added to existing week") : o.message}</span>
          </li>
        ))}
      </ul>
      <p className="iosws-csv-result-template">Template: {templateName}</p>
      <button type="button" className="iosws-csv-secondary" onClick={onReset}>
        {resetLabel}
      </button>
    </div>
  );
}
