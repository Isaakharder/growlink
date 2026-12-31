import { useCallback, useEffect, useMemo, useState, type CSSProperties, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { usePermissions } from "../../hooks/usePermissions";
import {
  cardStyle, descriptionStyle, disabledStyle, errorBannerStyle, inputStyle, mutedTextStyle, noticeBannerStyle, okBannerStyle,
  pageStyle, primaryButtonStyle, secondaryButtonStyle, sectionTitleStyle, tableStyle, tdStyle, thStyle, titleStyle
} from "../ownerDashboard/styles";
import { Pill, formatWhen } from "../productLibraries/LibraryShell";
import { catalogTabs } from "./CatalogPage";
import { catalogApi, type CatalogItem } from "./catalogApi";
import {
  ELIGIBILITY_TEXT, SIGNAL_TEXT, STATUS_TEXT, chemicalLinksApi, compareRows, packageText,
  type Candidate, type CompareState, type Detail, type Eligibility, type LinkSettings, type LinkStatus, type Overview
} from "./chemicalLinksApi";
import { STATUS_LABELS, STATUS_PILL } from "./requestsApi";

// Pest Control → Products → Link chemicals (A3d). Each chemical already in
// Pest Control can be linked to a published catalog product, one at a time,
// after comparing the two side by side. Nothing is linked automatically and
// linking never changes the chemical, its stock, jobs or spray records.
// Chemicals that aren't linked keep working as they always have.
//
// Regulatory eligibility (0185): a linked chemical may be used only while its
// product is registered in the organization's country (set here by owners and
// admins). Pages show it; the database enforces it.

const textareaStyle: CSSProperties = { ...inputStyle, minHeight: 70, resize: "vertical", fontFamily: "inherit" };
const STATUS_KIND: Record<LinkStatus, string> = { linked: "published", suggested: "warning", requested: "draft", not_in_catalog: "archived" };
const STATE_STYLE: Record<CompareState, CSSProperties> = {
  same: {},
  different: { background: "#fef3f2" },
  missing: { background: "#fff8e6" },
  info: {}
};
const STATE_TEXT: Record<CompareState, string> = { same: "Same", different: "Differs", missing: "Not recorded", info: "" };

function useCanView() {
  const perms = usePermissions();
  const { can } = perms;
  return {
    canView: can("pest:view") || can("pest:edit"),
    canEdit: can("pest:edit") && can("ipm:edit"),
    isOwnerOrAdmin: perms.isOwnerOrAdmin === true
  };
}

function EligibilityPill({ e }: { e: Eligibility | null | undefined }) {
  if (!e || e.status === "unlinked") return null;
  const kind = !e.allowed ? "error" : e.status === "commercially_discontinued" ? "warning" : "verified";
  return <span title={e.reason ?? undefined}><Pill kind={kind}>{ELIGIBILITY_TEXT[e.status]}{e.country ? ` in ${e.country}` : ""}</Pill></span>;
}

/** The country whose registrations decide whether linked chemicals may be used. */
function CountrySetting({ canChange }: { canChange: boolean }) {
  const [settings, setSettings] = useState<LinkSettings | null>(null);
  const [choice, setChoice] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    chemicalLinksApi.settings().then((s) => { setSettings(s); setChoice(s.regulatoryCountry ?? ""); })
      .catch((e) => setError(e instanceof Error ? e.message : "Couldn't load the country."));
  }, []);
  if (!settings) return error ? <p role="alert" style={errorBannerStyle}>{error}</p> : null;
  const current = settings.countries.find((c) => c.code === settings.regulatoryCountry);
  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(false);
    try {
      const next = await chemicalLinksApi.saveCountry(choice);
      setSettings(next);
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The country couldn't be saved.");
    }
  }
  return (
    <section style={cardStyle} aria-label="Registration country">
      {current ? (
        <p style={{ margin: 0 }}>Registrations are checked for <strong>{current.code}</strong> ({current.authority}). Linked chemicals can be used only while their product is registered there.</p>
      ) : (
        <p role="note" style={{ ...noticeBannerStyle, margin: 0 }}>
          Your organization&apos;s country for registrations isn&apos;t set, so linked chemicals can&apos;t be used on jobs yet.
          {canChange ? "" : " Ask an owner or admin to set it."} Chemicals that aren&apos;t linked keep working.
        </p>
      )}
      {canChange ? (
        <form onSubmit={save} style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap", marginTop: "0.5rem" }}>
          <select aria-label="Registration country" value={choice} onChange={(e) => setChoice(e.target.value)} style={{ ...inputStyle, width: "auto" }}>
            <option value="" disabled>Choose a country…</option>
            {settings.countries.map((c) => <option key={c.code} value={c.code}>{c.code}: {c.name}</option>)}
          </select>
          <button type="submit" style={secondaryButtonStyle} disabled={!choice || choice === settings.regulatoryCountry}>Save country</button>
          {saved ? <span role="status" style={mutedTextStyle}>Saved.</span> : null}
        </form>
      ) : null}
      {error ? <p role="alert" style={errorBannerStyle}>{error}</p> : null}
    </section>
  );
}

function stock(qty: number, unit: string) {
  return `${Number(qty).toLocaleString("en-US", { maximumFractionDigits: 3 })} ${unit}`;
}

// ── overview ─────────────────────────────────────────────────────────────────

export function ChemicalLinksPage() {
  const { canView, canEdit, isOwnerOrAdmin } = useCanView();
  const [data, setData] = useState<Overview | null>(null);
  const [filter, setFilter] = useState<LinkStatus | "all">("all");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!canView) return;
    chemicalLinksApi.overview().then(setData).catch((e) => setError(e instanceof Error ? e.message : "Couldn't load your chemicals."));
  }, [canView]);

  const items = useMemo(() => (data?.items ?? []).filter((i) => filter === "all" || i.status === filter), [data, filter]);
  const p = data?.progress;

  return (
    <div style={pageStyle}>
      <h1 style={titleStyle}>Products</h1>
      <p style={descriptionStyle}>
        Link the chemicals already in Pest Control to GrowLink&apos;s catalog, one at a time. Linking doesn&apos;t change a chemical,
        its stock, jobs or spray records, and chemicals that aren&apos;t linked keep working as they are.
      </p>
      {catalogTabs}
      {!canView ? <p role="alert" style={errorBannerStyle}>You need access to Pest Control to see its chemicals.</p> : null}
      {error ? <p role="alert" style={errorBannerStyle}>{error}</p> : null}
      {canView ? <CountrySetting canChange={canEdit && isOwnerOrAdmin} /> : null}
      {p ? (
        <section style={cardStyle} aria-label="Progress">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "1rem", flexWrap: "wrap" }}>
            <strong>{p.linked} of {p.total} chemicals linked</strong>
            <span style={mutedTextStyle}>
              {p.suggested} with a suggested match · {p.requested} requested · {p.notInCatalog} not in the catalog yet
            </span>
          </div>
          <div role="progressbar" aria-label="Chemicals linked" aria-valuemin={0} aria-valuemax={p.total} aria-valuenow={p.linked}
            style={{ height: 8, borderRadius: 999, background: "var(--surface-soft, #eef2f0)", marginTop: "0.5rem", overflow: "hidden" }}>
            <div style={{ width: p.total ? `${(100 * p.linked) / p.total}%` : 0, height: "100%", background: "var(--brand, #1f7a42)" }} />
          </div>
        </section>
      ) : null}
      {data ? (
        <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap", margin: "0.8rem 0" }}>
          <select aria-label="Show" value={filter} onChange={(e) => setFilter(e.target.value as LinkStatus | "all")} style={{ ...inputStyle, width: "auto" }}>
            <option value="all">All chemicals</option>
            {(Object.keys(STATUS_TEXT) as LinkStatus[]).map((s) => <option key={s} value={s}>{STATUS_TEXT[s]}</option>)}
          </select>
        </div>
      ) : null}
      <section style={cardStyle}>
        {canView && !data && !error ? <p style={mutedTextStyle}>Loading…</p> : null}
        {data && data.items.length === 0 ? <p style={mutedTextStyle}>There are no chemicals in Pest Control yet.</p> : null}
        {data && data.items.length > 0 ? (
          <table style={tableStyle}>
            <thead>
              <tr>
                <th style={thStyle}>Chemical</th>
                <th style={thStyle}>Reg. no.</th>
                <th style={thStyle}>In stock</th>
                <th style={thStyle}>Status</th>
                <th style={thStyle}>Catalog product</th>
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.chemical.id}>
                  <td style={tdStyle}>
                    <Link to={`/pest-control/products/links/${i.chemical.id}`} style={{ fontWeight: 600 }}>{i.chemical.name}</Link>
                    {!i.chemical.active ? <> <Pill kind="archived">Inactive</Pill></> : null}
                  </td>
                  <td style={tdStyle}>{i.chemical.registrationNumber ?? "—"}</td>
                  <td style={tdStyle}>{stock(i.chemical.inventoryQty, i.chemical.inventoryUnit)}</td>
                  <td style={tdStyle}>
                    <Pill kind={STATUS_KIND[i.status]}>{STATUS_TEXT[i.status]}</Pill>{" "}
                    <EligibilityPill e={i.eligibility} />
                  </td>
                  <td style={tdStyle}>
                    {i.link ? (
                      <>
                        {i.link.tradeName} <span style={mutedTextStyle}>v{i.link.linkedVersionNumber}</span>
                        {i.link.newerVersion ? <> <Pill kind="warning">Newer version</Pill></> : null}
                        {i.link.productStatus === "archived" ? <> <Pill kind="archived">Archived</Pill></> : null}
                      </>
                    ) : i.topSuggestion ? (
                      <>
                        {i.topSuggestion.tradeName}
                        <div style={{ ...mutedTextStyle, margin: 0, fontSize: "0.75rem" }}>
                          {i.topSuggestion.signals.map((s) => SIGNAL_TEXT[s]).join(" · ")} — needs your review
                        </div>
                      </>
                    ) : i.openRequest ? (
                      <Link to={`/pest-control/products/requests/${i.openRequest.id}`}>Request: {STATUS_LABELS[i.openRequest.status]}</Link>
                    ) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </section>
    </div>
  );
}

// ── one chemical ─────────────────────────────────────────────────────────────

function CompareTable({ detail, candidate }: { detail: Detail; candidate: Candidate }) {
  const rows = compareRows(detail.chemical, candidate);
  return (
    <table style={tableStyle} aria-label="Comparison">
      <thead>
        <tr>
          <th style={thStyle}>Field</th>
          <th style={thStyle}>In Pest Control</th>
          <th style={thStyle}>In the catalog (version {candidate.version.versionNumber})</th>
          <th style={thStyle}>Check</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.label} style={STATE_STYLE[r.state]}>
            <td style={{ ...tdStyle, fontWeight: 600 }}>{r.label}</td>
            <td style={tdStyle}>{r.legacy}</td>
            <td style={tdStyle}>{r.catalog}</td>
            <td style={tdStyle}>
              {STATE_TEXT[r.state]}
              {r.note ? <div style={{ ...mutedTextStyle, margin: 0, fontSize: "0.75rem" }}>{r.note}</div> : null}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function LinkForm({ detail, candidate, onDone }: { detail: Detail; candidate: Candidate; onDone: (message: string) => void }) {
  const v = candidate.version;
  const changing = !!detail.link;
  const otherProduct = changing && detail.link!.productId !== candidate.productId;
  const needsEnable = !candidate.mine || candidate.mine.status === "disabled";
  const alreadyAcknowledged = candidate.mine?.acknowledgedVersionId === v.id;
  const conflict = candidate.registrationMatch === "conflict";
  const [packageKey, setPackageKey] = useState(changing && !otherProduct ? detail.link!.packageKey ?? "" : "");
  const [enable, setEnable] = useState(false);
  const [acknowledge, setAcknowledge] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const minReason = conflict ? 10 : otherProduct ? 3 : 0;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!confirmed) return setError("Confirm that you compared both records.");
    if (needsEnable && !enable) return setError(`Enable ${v.tradeName} for your organization to link it.`);
    if (reason.trim().length < minReason) {
      return setError(conflict ? "The registration numbers differ: explain why this is the same product (at least 10 characters)."
        : "Give a reason for linking it to a different product.");
    }
    setBusy(true);
    try {
      await chemicalLinksApi.link(detail.chemical.id, {
        productId: candidate.productId, versionId: v.id, packageKey: packageKey || null, expectedVersion: detail.linkVersion,
        enable: needsEnable && enable, acknowledge, reason: reason.trim()
      });
      onDone(`${detail.chemical.name} is linked to ${v.tradeName}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The link couldn't be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} aria-label="Link this chemical" style={{ marginTop: "0.8rem", display: "grid", gap: "0.6rem" }}>
      {(() => {
        const e = detail.productEligibility?.[candidate.productId];
        if (e && !e.allowed) {
          return (
            <p role="note" style={noticeBannerStyle}>
              {ELIGIBILITY_TEXT[e.status]}{e.country ? ` in ${e.country}` : ""}: {e.reason} Linking records what the chemical is, and then
              keeps it off new jobs until the product may be used.
            </p>
          );
        }
        if (e?.status === "commercially_discontinued") return <p role="note" style={noticeBannerStyle}>{e.reason}</p>;
        return null;
      })()}
      <label>
        <span style={{ fontWeight: 600, fontSize: "0.85rem" }}>Package (optional)</span>
        <select value={packageKey} onChange={(e) => setPackageKey(e.target.value)} style={inputStyle} aria-label="Package">
          <option value="">No package</option>
          {v.packages.filter((k) => k.packageKey).map((k) => <option key={k.packageKey!} value={k.packageKey!}>{packageText(k)}</option>)}
        </select>
        <span style={{ ...mutedTextStyle, display: "block", fontSize: "0.75rem" }}>
          The package you buy it in, if you know it. The chemical&apos;s stock unit isn&apos;t a package size, and suppliers and prices come later.
        </span>
      </label>
      {needsEnable ? (
        <label style={{ display: "flex", gap: "0.5rem", alignItems: "flex-start" }}>
          <input type="checkbox" checked={enable} onChange={(e) => setEnable(e.target.checked)} />
          <span>{candidate.mine ? `Enable ${v.tradeName} again for your organization (its settings are kept)` : `Enable ${v.tradeName} for your organization`}</span>
        </label>
      ) : (
        <p style={{ ...mutedTextStyle, margin: 0 }}>{v.tradeName} is already in your products; its settings are kept.</p>
      )}
      {alreadyAcknowledged ? (
        <p style={{ ...mutedTextStyle, margin: 0 }}>Your organization has acknowledged version {v.versionNumber}.</p>
      ) : (
        <label style={{ display: "flex", gap: "0.5rem", alignItems: "flex-start" }}>
          <input type="checkbox" checked={acknowledge} onChange={(e) => setAcknowledge(e.target.checked)} />
          <span>Also acknowledge version {v.versionNumber} and its verified label (optional)</span>
        </label>
      )}
      <label>
        <span style={{ fontWeight: 600, fontSize: "0.85rem" }}>Reason{minReason ? "" : " (optional)"}</span>
        <textarea aria-label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} style={textareaStyle}
          placeholder={conflict ? "Why is this the same product although the registration numbers differ?" : ""} />
      </label>
      <label style={{ display: "flex", gap: "0.5rem", alignItems: "flex-start" }}>
        <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
        <span>I compared both records and confirm that <strong>{detail.chemical.name}</strong> is <strong>{v.tradeName}</strong>.</span>
      </label>
      {error ? <p role="alert" style={errorBannerStyle}>{error}</p> : null}
      <div>
        <button type="submit" disabled={busy} style={{ ...primaryButtonStyle, ...(busy ? disabledStyle : {}) }}>
          {busy ? "Saving…" : changing ? "Save link" : "Link chemical"}
        </button>
      </div>
    </form>
  );
}

function RequestForm({ detail, onDone }: { detail: Detail; onDone: (message: string) => void }) {
  const c = detail.chemical;
  const [values, setValues] = useState({
    subject: c.name,
    registrationNumber: c.registrationNumber ?? "",
    manufacturerName: "",
    details: [
      "From our Pest Control inventory.",
      c.activeIngredients ? `Active ingredients: ${c.activeIngredients}.` : null,
      c.chemicalType ? `Type: ${c.chemicalType}.` : null
    ].filter(Boolean).join(" ")
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof values) => (e: { target: { value: string } }) => setValues((v) => ({ ...v, [k]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await chemicalLinksApi.requestProduct(c.id, values);
      onDone("Your request was sent to GrowLink. When the product is added it will be suggested here for you to review.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Your request couldn't be sent.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} aria-label="Request this product" style={{ display: "grid", gap: "0.5rem" }}>
      <label><span style={{ fontSize: "0.85rem", fontWeight: 600 }}>Product name</span>
        <input aria-label="Product name" value={values.subject} onChange={set("subject")} required minLength={2} maxLength={200} style={inputStyle} /></label>
      <label><span style={{ fontSize: "0.85rem", fontWeight: 600 }}>Registration number</span>
        <input aria-label="Registration number" value={values.registrationNumber} onChange={set("registrationNumber")} maxLength={40} style={inputStyle} /></label>
      <label><span style={{ fontSize: "0.85rem", fontWeight: 600 }}>Manufacturer (if you know it)</span>
        <input aria-label="Manufacturer" value={values.manufacturerName} onChange={set("manufacturerName")} maxLength={200} style={inputStyle} /></label>
      <label><span style={{ fontSize: "0.85rem", fontWeight: 600 }}>Details</span>
        <textarea aria-label="Details" value={values.details} onChange={set("details")} maxLength={4000} style={textareaStyle} /></label>
      {error ? <p role="alert" style={errorBannerStyle}>{error}</p> : null}
      <div>
        <button type="submit" disabled={busy} style={{ ...primaryButtonStyle, ...(busy ? disabledStyle : {}) }}>{busy ? "Sending…" : "Send request"}</button>
      </div>
    </form>
  );
}

export function ChemicalLinkPage() {
  const { chemicalId = "" } = useParams();
  const { canView, canEdit, isOwnerOrAdmin } = useCanView();
  const [picked, setPicked] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<CatalogItem[] | null>(null);
  const [unlinking, setUnlinking] = useState(false);
  const [unlinkReason, setUnlinkReason] = useState("");
  const [requesting, setRequesting] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  const [correctNumber, setCorrectNumber] = useState("");
  const [correctReason, setCorrectReason] = useState("");

  const load = useCallback(async () => {
    setError(null);
    try {
      setDetail(await chemicalLinksApi.detail(chemicalId, picked));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load this chemical.");
    }
  }, [chemicalId, picked]);
  useEffect(() => { if (canView) void load(); }, [load, canView]);

  const candidates = useMemo(() => {
    if (!detail) return [];
    const list = [...detail.suggestions];
    for (const extra of [detail.candidate, detail.linked]) {
      if (extra && !list.some((c) => c.productId === extra.productId)) list.push(extra);
    }
    return list;
  }, [detail]);
  const current = candidates.find((c) => c.productId === selected) ?? null;

  async function search(e: FormEvent) {
    e.preventDefault();
    if (!q.trim()) return;
    try {
      const r = await catalogApi.search({ scope: "catalog", library: "crop_protection", q: q.trim(), limit: 20 });
      setResults(r.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't search the catalog.");
    }
  }

  function finished(message: string) {
    setDone(message);
    setSelected(null);
    setUnlinking(false);
    setRequesting(false);
    setUnlinkReason("");
    setCorrecting(false);
    setCorrectNumber("");
    setCorrectReason("");
    void load();
  }

  async function correctRegistration(e: FormEvent) {
    e.preventDefault();
    if (!detail?.linkVersion) return;
    setError(null);
    try {
      const r = await chemicalLinksApi.correctRegistration(detail.chemical.id, detail.linkVersion, correctNumber.trim(), correctReason.trim());
      finished(r.eligibility.allowed
        ? `${detail.chemical.name}'s registration number is corrected. It can be used again.`
        : !r.onLinkedProduct
          ? `${detail.chemical.name}'s registration number is corrected. It belongs to another product: link the chemical to that product (it is suggested below).`
          : `${detail.chemical.name}'s registration number is corrected. It still can't be used: ${r.eligibility.reason ?? ""}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The registration number couldn't be corrected.");
    }
  }

  async function unlink(e: FormEvent) {
    e.preventDefault();
    if (!detail?.linkVersion) return;
    setError(null);
    try {
      await chemicalLinksApi.unlink(detail.chemical.id, detail.linkVersion, unlinkReason.trim());
      finished(`${detail.chemical.name} is no longer linked.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The link couldn't be removed.");
    }
  }

  if (!canView) {
    return (
      <div style={pageStyle}>
        <h1 style={titleStyle}>Products</h1>
        <p role="alert" style={errorBannerStyle}>You need access to Pest Control to see its chemicals.</p>
      </div>
    );
  }

  const c = detail?.chemical;
  return (
    <div style={pageStyle}>
      <p style={{ margin: 0 }}><Link to="/pest-control/products/links">← All chemicals</Link></p>
      <h1 style={titleStyle}>{c ? c.name : "Chemical"} {c && !c.active ? <Pill kind="archived">Inactive</Pill> : null}</h1>
      <p style={descriptionStyle}>Compare this chemical with catalog products and link it yourself. Nothing is linked automatically.</p>
      {error ? <p role="alert" style={errorBannerStyle}>{error}</p> : null}
      {done ? <p role="status" style={okBannerStyle}>{done}</p> : null}
      {!detail ? <p style={mutedTextStyle}>Loading…</p> : (
        <>
          <section style={cardStyle} aria-label="Current link">
            <h2 style={sectionTitleStyle}>Catalog link</h2>
            {detail.link ? (
              <>
                <p style={{ margin: "0.25rem 0" }}>
                  Linked to <Link to={`/pest-control/products/${detail.link.productId}`}><strong>{detail.link.tradeName}</strong></Link>{" "}
                  (version {detail.link.linkedVersionNumber}) · {packageText(detail.link.package)}
                </p>
                {detail.link.newerVersion ? (
                  <p role="note" style={noticeBannerStyle}>
                    Version {detail.link.currentVersionNumber} has been published since this link was made.
                    {detail.link.packageInCurrentVersion ? "" : " The linked package isn't in the new version."} Review it below to update the link.
                  </p>
                ) : null}
                {detail.link.productStatus === "archived" ? <p role="note" style={noticeBannerStyle}>GrowLink has archived this product. The link is kept.</p> : null}
                {detail.eligibility && detail.eligibility.status !== "unlinked" && !detail.eligibility.allowed ? (
                  <div role="alert" style={errorBannerStyle}>
                    <strong>{ELIGIBILITY_TEXT[detail.eligibility.status]}{detail.eligibility.country ? ` in ${detail.eligibility.country}` : ""}.</strong>{" "}
                    {detail.eligibility.reason} It can&apos;t be put on new jobs, and open jobs can&apos;t start new tanks; work already done can
                    still be recorded and completed. The link can&apos;t be removed meanwhile: if it is wrong, link it to the product its
                    registration number belongs to.
                    {detail.eligibility.correctable
                      ? isOwnerOrAdmin
                        ? " If the chemical's own registration number is what's wrong, correct it below."
                        : " If the chemical's own registration number is what's wrong, an owner or admin can correct it."
                      : null}
                  </div>
                ) : detail.eligibility?.status === "commercially_discontinued" ? (
                  <p role="note" style={noticeBannerStyle}>{detail.eligibility.reason}</p>
                ) : null}
                {canEdit ? (
                  <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                    {detail.linked && detail.linked.status === "published" ? (
                      <button type="button" style={secondaryButtonStyle} onClick={() => setSelected(detail.linked!.productId)}>Review current version</button>
                    ) : null}
                    {detail.eligibility?.allowed !== false ? (
                      <button type="button" style={secondaryButtonStyle} onClick={() => setUnlinking((u) => !u)}>Remove link</button>
                    ) : null}
                    {isOwnerOrAdmin && detail.eligibility?.correctable ? (
                      <button type="button" style={secondaryButtonStyle} onClick={() => setCorrecting((v) => !v)}>Correct registration number</button>
                    ) : null}
                  </div>
                ) : null}
                {correcting ? (
                  <form onSubmit={correctRegistration} aria-label="Correct registration number" style={{ display: "grid", gap: "0.5rem", marginTop: "0.6rem" }}>
                    <p style={mutedTextStyle}>
                      Recorded now: {c?.registrationNumber || "none"}. Enter the number from the label: it must be a registration
                      {detail.eligibility?.country ? ` in ${detail.eligibility.country}` : ""} that the catalog lists. If it is one of {detail.link.tradeName}&apos;s,
                      that registration&apos;s status then applies; if it belongs to another product, link the chemical to that product next.
                      The change, your name and your reason are kept in the history.
                    </p>
                    <label><span style={{ fontSize: "0.85rem", fontWeight: 600 }}>Registration number</span>
                      <input aria-label="Registration number" value={correctNumber} onChange={(e) => setCorrectNumber(e.target.value)}
                        maxLength={100} required style={inputStyle} /></label>
                    <textarea aria-label="Why is the recorded number wrong?" value={correctReason} onChange={(e) => setCorrectReason(e.target.value)}
                      minLength={10} maxLength={1000} required style={textareaStyle} placeholder="Why is the recorded number wrong?" />
                    <div><button type="submit" style={primaryButtonStyle}>Save registration number</button></div>
                  </form>
                ) : null}
                {unlinking ? (
                  <form onSubmit={unlink} aria-label="Remove link" style={{ display: "grid", gap: "0.5rem", marginTop: "0.6rem" }}>
                    <textarea aria-label="Why remove the link?" value={unlinkReason} onChange={(e) => setUnlinkReason(e.target.value)}
                      minLength={3} maxLength={1000} required style={textareaStyle} placeholder="Why remove the link?" />
                    <div><button type="submit" style={primaryButtonStyle}>Remove link</button></div>
                  </form>
                ) : null}
              </>
            ) : (
              <p style={mutedTextStyle}>Not linked. This chemical keeps working in Pest Control as it is.</p>
            )}
          </section>

          <section style={cardStyle} aria-label="Suggested products">
            <h2 style={sectionTitleStyle}>{detail.link ? "Link to a different product" : "Suggested products"}</h2>
            {detail.suggestions.length === 0 ? (
              <p style={mutedTextStyle}>No catalog product matches this chemical yet.</p>
            ) : (
              <p style={mutedTextStyle}>Suggestions only: compare each with your record before linking.</p>
            )}
            <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
              {candidates.filter((x) => x.productId !== detail.link?.productId).map((x) => (
                <li key={x.productId} style={{ padding: "0.5rem 0", borderTop: "1px solid var(--border)", display: "flex", gap: "0.6rem", alignItems: "center", flexWrap: "wrap" }}>
                  <strong>{x.version.tradeName}</strong>
                  <span style={mutedTextStyle}>{x.version.manufacturerName ?? ""}</span>
                  {x.signals.map((s) => <Pill key={s} kind={s === "registration" ? "verified" : "warning"}>{SIGNAL_TEXT[s]}</Pill>)}
                  {x.registrationMatch === "conflict" ? <Pill kind="error">Registration differs</Pill> : null}
                  <EligibilityPill e={detail.productEligibility?.[x.productId]} />
                  <span style={{ flex: 1 }} />
                  <button type="button" style={secondaryButtonStyle} onClick={() => setSelected(x.productId)} aria-label={`Compare ${x.version.tradeName}`}>Compare</button>
                </li>
              ))}
            </ul>
            <form onSubmit={search} style={{ display: "flex", gap: "0.5rem", marginTop: "0.6rem" }}>
              <input aria-label="Search the catalog" placeholder="Search the catalog by name, ingredient or registration number" value={q}
                onChange={(e) => setQ(e.target.value)} style={inputStyle} />
              <button type="submit" style={secondaryButtonStyle}>Search</button>
            </form>
            {results ? (
              results.length === 0 ? <p style={mutedTextStyle}>Nothing found.</p> : (
                <ul style={{ listStyle: "none", padding: 0, margin: "0.4rem 0 0" }} aria-label="Search results">
                  {results.map((r) => (
                    <li key={r.id} style={{ padding: "0.3rem 0" }}>
                      <button type="button" style={{ ...secondaryButtonStyle, padding: "0.2rem 0.5rem" }}
                        onClick={() => { setPicked(r.id); setSelected(r.id); setResults(null); }}>
                        {r.tradeName}{r.registrationNumbers.length ? ` · ${r.registrationNumbers.join(", ")}` : ""}
                      </button>
                    </li>
                  ))}
                </ul>
              )
            ) : null}
          </section>

          {current ? (
            <section style={cardStyle} aria-label="Compare">
              <h2 style={sectionTitleStyle}>{c!.name} and {current.version.tradeName}</h2>
              <CompareTable detail={detail} candidate={current} />
              {canEdit ? <LinkForm key={current.productId} detail={detail} candidate={current} onDone={finished} /> : (
                <p style={mutedTextStyle}>Linking needs Pest Control and IPM edit permissions.</p>
              )}
            </section>
          ) : null}

          {!detail.link ? (
            <section style={cardStyle} aria-label="Request">
              <h2 style={sectionTitleStyle}>Not in the catalog?</h2>
              {detail.openRequest ? (
                <p style={{ margin: 0 }}>
                  Requested: <Link to={`/pest-control/products/requests/${detail.openRequest.id}`}>{detail.openRequest.subject}</Link>{" "}
                  <Pill kind={STATUS_PILL[detail.openRequest.status]}>{STATUS_LABELS[detail.openRequest.status]}</Pill>
                </p>
              ) : canEdit ? (
                requesting ? <RequestForm detail={detail} onDone={finished} /> : (
                  <button type="button" style={secondaryButtonStyle} onClick={() => setRequesting(true)}>Request it from GrowLink</button>
                )
              ) : <p style={mutedTextStyle}>Requests need Pest Control and IPM edit permissions.</p>}
            </section>
          ) : null}

          <section style={cardStyle} aria-label="Link history">
            <h2 style={sectionTitleStyle}>History</h2>
            {detail.history.length === 0 ? <p style={mutedTextStyle}>No changes yet.</p> : (
              <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
                {detail.history.map((h, i) => (
                  <li key={i} style={{ padding: "0.4rem 0", borderTop: "1px solid var(--border)", fontSize: "0.85rem" }}>
                    <strong>{historyText(h)}</strong> · {h.actorName} · {formatWhen(h.createdAt)}
                    {h.reason ? <div>{h.reason}</div> : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function historyText(h: Detail["history"][number]): string {
  const to = h.tradeName ? `${h.tradeName} (version ${h.versionNumber})` : "";
  switch (h.action) {
    case "linked": return `Linked to ${to}`;
    case "relinked": return `Changed from ${h.previousTradeName} to ${to}`;
    case "updated": return `Updated to ${to}`;
    case "unlinked": return `Link to ${h.previousTradeName} removed`;
    case "requested": return "Requested from GrowLink";
    case "registration_corrected": return `Registration number corrected from ${h.details.previousNumber || "none"} to ${h.details.number ?? ""}`;
  }
}
