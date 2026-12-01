import { formatUploadedAt, RECENT_IMPORTS_URL, STATUS_LABELS, type RecentSourceFile } from "./csvImports";
import { getWorkspaceJson, useWorkspaceResource } from "./workspaceData";
import { WorkspacePageFrame } from "./WorkspacePageFrame";

// Compact CSV Imports, read-only: the recently uploaded CSV files and where
// each one stands (Imported, Awaiting review, Needs template, Not imported),
// from the same list desktop's CSV Templates page reads. Nothing here
// uploads, previews, imports, retries or re-matches a file: CSV uploads stay
// on desktop (Yield Data Entry → CSV Templates) and with the GrowLink Agent.
// Shown to members with yield:view, as the section is.

async function loadRecentImports(): Promise<RecentSourceFile[]> {
  const body = await getWorkspaceJson<{ files?: RecentSourceFile[] }>(RECENT_IMPORTS_URL);
  return Array.isArray(body?.files) ? body.files : [];
}

export default function CsvImportsPage() {
  const { state, refresh } = useWorkspaceResource("csv-recent-imports", loadRecentImports);

  return (
    <WorkspacePageFrame
      title="CSV Imports"
      subtitle="Recently uploaded CSV files and their import status. Upload and import CSV files in GrowLink on desktop."
      state={state}
      onRefresh={() => void refresh()}
      loadingText="Loading recent imports…"
      errorText="Couldn't load recent imports. Check your connection and try again."
      forbiddenText="You don't have access to CSV imports."
    >
      {(files) => (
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
                    {[f.templateName, formatUploadedAt(f.uploadedAt), f.rowCount !== null ? `${f.rowCount.toLocaleString()} rows` : null]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </WorkspacePageFrame>
  );
}
