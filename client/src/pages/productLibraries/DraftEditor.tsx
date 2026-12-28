import { useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { cardStyle, errorBannerStyle, inputStyle, mutedTextStyle, noticeBannerStyle, primaryButtonStyle, secondaryButtonStyle, sectionTitleStyle } from "../ownerDashboard/styles";
import { DuplicateReview, Field, gridStyle, useLibrary } from "./LibraryShell";
import { type Candidate, type DirectoryEntry, type DocumentRow, type Library, LibraryError, type Option, type Version, libraryApi } from "./libraryApi";

// The draft editor. Every field is optional until publishing, and anything
// the label or product sheet doesn't state is left empty: an empty number is
// sent as "unknown", never as zero. Lists are edited row by row.

type Row = Record<string, string>;
type Pkg = { packageKey: string; sizeValue: string; sizeUnit: string; containerType: string; gtin: string; manufacturerSku: string; notes: string; contents: Row[] };
type Form = {
  tradeName: string; manufacturerId: string; category: string; classification: string; formulation: string;
  carrierMaterial: string; storageTempMinC: string; storageTempMaxC: string; shelfLifeDays: string; releaseMethods: string;
  description: string; notes: string;
  names: Row[]; actives: Row[]; registrations: Row[]; documentIds: string[]; uses: Row[]; organisms: Row[]; targets: string;
  recommendations: Row[]; packages: Pkg[];
};

const s = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const rowOf = (o: Record<string, unknown>, keys: string[]): Row => Object.fromEntries(keys.map((k) => [k, Array.isArray(o[k]) ? (o[k] as string[]).join(", ") : s(o[k])]));
const list = (v: string) => v.split(",").map((x) => x.trim()).filter(Boolean);

const NAME_KEYS = ["name", "nameType", "note"];
const ACTIVE_KEYS = ["ingredientName", "strain", "concentrationValue", "concentrationUnit", "resistanceScheme", "resistanceGroup"];
const REG_KEYS = ["registrationNumber", "registrant", "registrationStatus", "labelDocumentId"];
const USE_KEYS = ["labelDocumentId", "registrationNumber", "crop", "cropGroup", "environment", "targets", "applicationMethods", "rateMin", "rateMax", "rateUnit", "rateBasis",
  "reiHours", "reiNote", "phiDays", "phiNote", "maxApplications", "maxApplicationsPeriod", "minIntervalDays", "maxCumulativeQuantity", "maxCumulativeUnit",
  "maxCumulativeBasis", "restrictions", "specialInstructions", "labelPageReference"];
const ORG_KEYS = ["key", "scientificName", "commonName", "organismType", "strain", "lifeStage"];
const REC_KEYS = ["sourceDocumentId", "organismKey", "targetName", "situation", "rateMin", "rateMax", "rateQuantityUnit", "rateBasis", "intervalDays", "frequencyNote", "notes"];
const PKG_KEYS = ["packageKey", "sizeValue", "sizeUnit", "containerType", "gtin", "manufacturerSku", "notes"];
const CONTENT_KEYS = ["organismKey", "quantity", "unit"];
const blank = (keys: string[], extra: Row = {}): Row => ({ ...Object.fromEntries(keys.map((k) => [k, ""])), ...extra });

export function toForm(v: Version | null): Form {
  return {
    tradeName: s(v?.tradeName), manufacturerId: s(v?.manufacturerId), category: s(v?.category), classification: s(v?.classification),
    formulation: s(v?.formulation), carrierMaterial: s(v?.carrierMaterial), storageTempMinC: s(v?.storageTempMinC), storageTempMaxC: s(v?.storageTempMaxC),
    shelfLifeDays: s(v?.shelfLifeDays), releaseMethods: (v?.releaseMethods ?? []).join(", "), description: s(v?.description), notes: s(v?.notes),
    names: (v?.names ?? []).map((x) => rowOf(x, NAME_KEYS)),
    actives: (v?.actives ?? []).map((x) => rowOf(x, ACTIVE_KEYS)),
    registrations: (v?.registrations ?? []).map((x) => rowOf(x, REG_KEYS)),
    documentIds: (v?.documents ?? []).map((d) => d.documentId),
    uses: (v?.uses ?? []).map((x) => rowOf(x, USE_KEYS)),
    organisms: (v?.organisms ?? []).map((x) => rowOf(x, ORG_KEYS)),
    targets: (v?.targets ?? []).map((t) => t.targetName).join(", "),
    recommendations: (v?.recommendations ?? []).map((x) => rowOf(x, REC_KEYS)),
    packages: (v?.packages ?? []).map((k) => ({ ...(rowOf(k, PKG_KEYS) as Omit<Pkg, "contents">), contents: k.contents.map((c) => rowOf(c, CONTENT_KEYS)) }))
  };
}

export function toPayload(f: Form, documents: DocumentRow[]): Record<string, unknown> {
  return {
    ...f,
    releaseMethods: list(f.releaseMethods),
    documentIds: undefined,
    documents: f.documentIds.map((id) => ({ documentId: id, role: documents.find((d) => d.id === id)?.kind ?? "other" })),
    registrations: f.registrations.map((r) => ({ ...r, countryCode: "CA", authorityCode: "PMRA" })),
    uses: f.uses.map((u) => ({ ...u, targets: list(u.targets), applicationMethods: list(u.applicationMethods) })),
    targets: list(f.targets).map((targetName) => ({ targetName })),
    packages: f.packages.map((k) => ({ ...k, packageKey: k.packageKey || null }))
  };
}

const sub: CSSProperties = { border: "1px solid var(--border)", borderRadius: 8, padding: "0.65rem", marginBottom: "0.6rem", background: "var(--surface-soft, transparent)" };

function Select({ value, onChange, options, label, empty = "Not stated" }: { value: string; onChange: (v: string) => void; options: Option[] | undefined; label: string; empty?: string }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} style={inputStyle}>
      <option value="">{empty}</option>
      {(options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}
function Num({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return <input aria-label={label} inputMode="decimal" value={value} placeholder="Not stated" onChange={(e) => onChange(e.target.value)} style={inputStyle} />;
}
function Text({ value, onChange, label, placeholder }: { value: string; onChange: (v: string) => void; label: string; placeholder?: string }) {
  return <input aria-label={label} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} style={inputStyle} />;
}

function Rows<T extends object>({ title, items, onChange, make, render, addLabel, note }: {
  title: string; items: T[]; onChange: (items: T[]) => void; make: () => T; addLabel: string; note?: ReactNode;
  render: (item: T, set: (k: string, v: string) => void, index: number) => ReactNode;
}) {
  return (
    <section style={cardStyle}>
      <h3 style={sectionTitleStyle}>{title}</h3>
      {note ? <div style={{ ...mutedTextStyle, marginTop: 0, marginBottom: "0.6rem" }}>{note}</div> : null}
      {items.map((item, i) => (
        <div key={i} style={sub}>
          {render(item, (k, v) => onChange(items.map((x, j) => (j === i ? ({ ...x, [k]: v } as T) : x))), i)}
          <button type="button" onClick={() => onChange(items.filter((_, j) => j !== i))} style={{ ...secondaryButtonStyle, marginTop: "0.5rem" }}>Remove</button>
        </div>
      ))}
      <button type="button" onClick={() => onChange([...items, make()])} style={secondaryButtonStyle}>{addLabel}</button>
    </section>
  );
}

export function DraftEditor({
  productId, library, version, start, documents, makers, onSaved
}: {
  productId: string; library: Library; version: number; start: Version | null; documents: DocumentRow[]; makers: DirectoryEntry[];
  onSaved: (duplicates: Candidate[]) => void;
}) {
  const { options: o } = useLibrary();
  const [f, setF] = useState<Form>(() => toForm(start));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const crop = library === "crop_protection";
  const labels = documents.filter((d) => d.kind === "label");
  const sheets = documents.filter((d) => d.kind === "product_sheet" || d.kind === "label");
  const docOptions = (docs: DocumentRow[]): Option[] => docs.map((d) => ({ value: d.id, label: `${d.title ?? d.originalFilename}${d.verifiedAt ? "" : " (unverified)"}` }));
  const organismOptions: Option[] = f.organisms.map((g, i) => ({ value: g.key, label: g.scientificName || `Organism ${i + 1}` }));
  const nextKey = () => `new-${Date.now().toString(36)}-${f.organisms.length}`;

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await libraryApi.saveDraft(productId, toPayload(f, documents), reason.trim(), version);
      setReason("");
      onSaved(res.duplicates ?? []);
    } catch (e) {
      setError(e instanceof LibraryError && e.code === "version_conflict"
        ? "Someone else changed this product since you opened it. Reload to see their changes; your edits here haven't been saved."
        : (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void save(e)}>
      {start?.state === "published" ? (
        <p style={noticeBannerStyle}>Saving starts a new draft revision. The published version stays exactly as it is until the revision is published.</p>
      ) : null}
      <section style={cardStyle}>
        <h3 style={sectionTitleStyle}>Product</h3>
        <div style={gridStyle}>
          <Field label="Trade name" wide><Text label="Trade name" value={f.tradeName} onChange={(v) => set("tradeName", v)} /></Field>
          <Field label="Manufacturer">
            <select aria-label="Manufacturer" value={f.manufacturerId} onChange={(e) => set("manufacturerId", e.target.value)} style={inputStyle}>
              <option value="">Not chosen</option>
              {makers.map((m) => <option key={m.id} value={m.id}>{m.name}{m.status === "archived" ? " (archived)" : ""}</option>)}
            </select>
          </Field>
          {crop ? (
            <>
              <Field label="Category"><Select label="Category" value={f.category} onChange={(v) => set("category", v)} options={o?.categories} empty="Choose" /></Field>
              <Field label="Classification" hint="Registered microbial pesticides belong here, as Microbial."><Select label="Classification" value={f.classification} onChange={(v) => set("classification", v)} options={o?.classifications} empty="Choose" /></Field>
              <Field label="Formulation"><Text label="Formulation" value={f.formulation} onChange={(v) => set("formulation", v)} placeholder="e.g. SC, WG, EC" /></Field>
            </>
          ) : (
            <>
              <Field label="Carrier material"><Text label="Carrier material" value={f.carrierMaterial} onChange={(v) => set("carrierMaterial", v)} /></Field>
              <Field label="Storage min (°C)"><Num label="Storage min" value={f.storageTempMinC} onChange={(v) => set("storageTempMinC", v)} /></Field>
              <Field label="Storage max (°C)"><Num label="Storage max" value={f.storageTempMaxC} onChange={(v) => set("storageTempMaxC", v)} /></Field>
              <Field label="Shelf life (days)"><Num label="Shelf life" value={f.shelfLifeDays} onChange={(v) => set("shelfLifeDays", v)} /></Field>
              <Field label="Release methods" hint="Comma-separated" wide><Text label="Release methods" value={f.releaseMethods} onChange={(v) => set("releaseMethods", v)} /></Field>
            </>
          )}
          <Field label="Description" wide><textarea aria-label="Description" value={f.description} onChange={(e) => set("description", e.target.value)} rows={2} style={inputStyle} /></Field>
        </div>
      </section>

      <Rows title="Other trade names" items={f.names} onChange={(v) => set("names", v)} addLabel="Add a name"
        note="Alternate or former trade names for this same product. A renamed product keeps its identity and history."
        make={() => blank(NAME_KEYS, { nameType: "alternate_trade_name" })}
        render={(n, setRow) => (
          <div style={gridStyle}>
            <Field label="Name"><Text label="Other name" value={n.name} onChange={(v) => setRow("name", v)} /></Field>
            <Field label="Type"><Select label="Name type" value={n.nameType} onChange={(v) => setRow("nameType", v)} options={o?.nameTypes} empty="Choose" /></Field>
            <Field label="Note"><Text label="Name note" value={n.note} onChange={(v) => setRow("note", v)} /></Field>
          </div>
        )} />

      <section style={cardStyle}>
        <h3 style={sectionTitleStyle}>Documents in this version</h3>
        {documents.length === 0 ? <p style={mutedTextStyle}>Upload the label or product sheet on the Documents tab first.</p> : documents.map((d) => (
          <label key={d.id} style={{ display: "flex", gap: "0.4rem", alignItems: "center", fontSize: "0.85rem", marginBottom: "0.25rem" }}>
            <input type="checkbox" checked={f.documentIds.includes(d.id)}
              onChange={(e) => set("documentIds", e.target.checked ? [...f.documentIds, d.id] : f.documentIds.filter((x) => x !== d.id))} />
            {d.title ?? d.originalFilename} · {o?.documentKinds.find((k) => k.value === d.kind)?.label ?? d.kind}{d.verifiedAt ? " · verified" : " · not verified"}
          </label>
        ))}
      </section>

      {crop ? (
        <>
          <Rows title="PMRA registration" items={f.registrations} onChange={(v) => set("registrations", v)} addLabel="Add registration"
            note="Canada (PMRA) PCP registration number. One registration belongs to one product."
            make={() => blank(REG_KEYS)}
            render={(r, setRow) => (
              <div style={gridStyle}>
                <Field label="PCP registration number"><Text label="PCP registration number" value={r.registrationNumber} onChange={(v) => setRow("registrationNumber", v)} /></Field>
                <Field label="Registrant"><Text label="Registrant" value={r.registrant} onChange={(v) => setRow("registrant", v)} /></Field>
                <Field label="Status"><Select label="Registration status" value={r.registrationStatus} onChange={(v) => setRow("registrationStatus", v)} options={o?.registrationStatuses} /></Field>
                <Field label="Label"><Select label="Registration label" value={r.labelDocumentId} onChange={(v) => setRow("labelDocumentId", v)} options={docOptions(labels)} empty="Choose label" /></Field>
              </div>
            )} />
          <Rows title="Active ingredients" items={f.actives} onChange={(v) => set("actives", v)} addLabel="Add active ingredient" make={() => blank(ACTIVE_KEYS)}
            render={(a, setRow) => (
              <div style={gridStyle}>
                <Field label="Ingredient"><Text label="Ingredient" value={a.ingredientName} onChange={(v) => setRow("ingredientName", v)} /></Field>
                <Field label="Strain (microbials)"><Text label="Strain" value={a.strain} onChange={(v) => setRow("strain", v)} /></Field>
                <Field label="Concentration"><Num label="Concentration" value={a.concentrationValue} onChange={(v) => setRow("concentrationValue", v)} /></Field>
                <Field label="Unit"><Select label="Concentration unit" value={a.concentrationUnit} onChange={(v) => setRow("concentrationUnit", v)} options={o?.concentrationUnits} /></Field>
                <Field label="Resistance scheme"><Select label="Resistance scheme" value={a.resistanceScheme} onChange={(v) => setRow("resistanceScheme", v)} options={o?.resistanceSchemes} empty="None" /></Field>
                <Field label="Group"><Text label="Resistance group" value={a.resistanceGroup} onChange={(v) => setRow("resistanceGroup", v)} placeholder="e.g. 11, 4A" /></Field>
              </div>
            )} />
          <Rows title="Approved uses" items={f.uses} onChange={(v) => set("uses", v)} addLabel="Add approved use"
            note="One row per crop and situation on the label. Enter only what the label states; leave the rest empty."
            make={() => blank(USE_KEYS, { labelDocumentId: labels[0]?.id ?? "", registrationNumber: f.registrations[0]?.registrationNumber ?? "" })}
            render={(u, setRow) => (
              <div style={gridStyle}>
                <Field label="Label (source)"><Select label="Use label" value={u.labelDocumentId} onChange={(v) => setRow("labelDocumentId", v)} options={docOptions(labels)} empty="Choose label" /></Field>
                <Field label="Crop"><Text label="Crop" value={u.crop} onChange={(v) => setRow("crop", v)} /></Field>
                <Field label="Crop group"><Text label="Crop group" value={u.cropGroup} onChange={(v) => setRow("cropGroup", v)} /></Field>
                <Field label="Environment"><Select label="Environment" value={u.environment} onChange={(v) => setRow("environment", v)} options={o?.environments} /></Field>
                <Field label="Targets" hint="Comma-separated" wide><Text label="Use targets" value={u.targets} onChange={(v) => setRow("targets", v)} /></Field>
                <Field label="Application methods" hint="Comma-separated" wide><Text label="Application methods" value={u.applicationMethods} onChange={(v) => setRow("applicationMethods", v)} /></Field>
                <Field label="Rate min"><Num label="Rate min" value={u.rateMin} onChange={(v) => setRow("rateMin", v)} /></Field>
                <Field label="Rate max"><Num label="Rate max" value={u.rateMax} onChange={(v) => setRow("rateMax", v)} /></Field>
                <Field label="Rate unit"><Select label="Rate unit" value={u.rateUnit} onChange={(v) => setRow("rateUnit", v)} options={o?.rateUnits} /></Field>
                <Field label="Rate basis"><Select label="Rate basis" value={u.rateBasis} onChange={(v) => setRow("rateBasis", v)} options={o?.rateBases} /></Field>
                <Field label="REI (hours)"><Num label="REI" value={u.reiHours} onChange={(v) => setRow("reiHours", v)} /></Field>
                <Field label="REI note"><Text label="REI note" value={u.reiNote} onChange={(v) => setRow("reiNote", v)} placeholder="e.g. until dry" /></Field>
                <Field label="PHI (days)"><Num label="PHI" value={u.phiDays} onChange={(v) => setRow("phiDays", v)} /></Field>
                <Field label="PHI note"><Text label="PHI note" value={u.phiNote} onChange={(v) => setRow("phiNote", v)} /></Field>
                <Field label="Max applications"><Num label="Max applications" value={u.maxApplications} onChange={(v) => setRow("maxApplications", v)} /></Field>
                <Field label="Per"><Select label="Applications period" value={u.maxApplicationsPeriod} onChange={(v) => setRow("maxApplicationsPeriod", v)} options={o?.applicationPeriods} /></Field>
                <Field label="Min interval (days)"><Num label="Min interval" value={u.minIntervalDays} onChange={(v) => setRow("minIntervalDays", v)} /></Field>
                <Field label="Max cumulative"><Num label="Max cumulative" value={u.maxCumulativeQuantity} onChange={(v) => setRow("maxCumulativeQuantity", v)} /></Field>
                <Field label="Cumulative unit"><Select label="Cumulative unit" value={u.maxCumulativeUnit} onChange={(v) => setRow("maxCumulativeUnit", v)} options={o?.cumulativeUnits} /></Field>
                <Field label="Cumulative basis"><Select label="Cumulative basis" value={u.maxCumulativeBasis} onChange={(v) => setRow("maxCumulativeBasis", v)} options={o?.cumulativeBases} /></Field>
                <Field label="Label page"><Text label="Label page" value={u.labelPageReference} onChange={(v) => setRow("labelPageReference", v)} placeholder="e.g. p. 4" /></Field>
                <Field label="Restrictions" wide><textarea aria-label="Restrictions" value={u.restrictions} onChange={(e) => setRow("restrictions", e.target.value)} rows={2} style={inputStyle} /></Field>
                <Field label="Special instructions" wide><textarea aria-label="Special instructions" value={u.specialInstructions} onChange={(e) => setRow("specialInstructions", e.target.value)} rows={2} style={inputStyle} /></Field>
              </div>
            )} />
        </>
      ) : (
        <>
          <Rows title="Organisms" items={f.organisms} onChange={(v) => set("organisms", v)} addLabel="Add organism" make={() => blank(ORG_KEYS, { key: nextKey() })}
            render={(g, setRow) => (
              <div style={gridStyle}>
                <Field label="Scientific name"><Text label="Scientific name" value={g.scientificName} onChange={(v) => setRow("scientificName", v)} /></Field>
                <Field label="Common name"><Text label="Common name" value={g.commonName} onChange={(v) => setRow("commonName", v)} /></Field>
                <Field label="Type"><Select label="Organism type" value={g.organismType} onChange={(v) => setRow("organismType", v)} options={o?.organismTypes} /></Field>
                <Field label="Strain"><Text label="Organism strain" value={g.strain} onChange={(v) => setRow("strain", v)} /></Field>
                <Field label="Life stage"><Text label="Life stage" value={g.lifeStage} onChange={(v) => setRow("lifeStage", v)} /></Field>
              </div>
            )} />
          <section style={cardStyle}>
            <h3 style={sectionTitleStyle}>Targets</h3>
            <Field label="Pests the product targets" hint="Comma-separated"><Text label="Targets" value={f.targets} onChange={(v) => set("targets", v)} /></Field>
          </section>
          <Rows title="Release recommendations" items={f.recommendations} onChange={(v) => set("recommendations", v)} addLabel="Add recommendation"
            note="The manufacturer's recommendations, from its verified product sheet. Not legal label instructions."
            make={() => blank(REC_KEYS, { sourceDocumentId: sheets[0]?.id ?? "" })}
            render={(r, setRow) => (
              <div style={gridStyle}>
                <Field label="Source document"><Select label="Recommendation source" value={r.sourceDocumentId} onChange={(v) => setRow("sourceDocumentId", v)} options={docOptions(sheets)} empty="Choose document" /></Field>
                <Field label="Organism"><Select label="Recommendation organism" value={r.organismKey} onChange={(v) => setRow("organismKey", v)} options={organismOptions} empty="All organisms" /></Field>
                <Field label="Target"><Text label="Recommendation target" value={r.targetName} onChange={(v) => setRow("targetName", v)} /></Field>
                <Field label="Situation"><Select label="Situation" value={r.situation} onChange={(v) => setRow("situation", v)} options={o?.situations} /></Field>
                <Field label="Rate min"><Num label="Release rate min" value={r.rateMin} onChange={(v) => setRow("rateMin", v)} /></Field>
                <Field label="Rate max"><Num label="Release rate max" value={r.rateMax} onChange={(v) => setRow("rateMax", v)} /></Field>
                <Field label="Unit"><Select label="Release unit" value={r.rateQuantityUnit} onChange={(v) => setRow("rateQuantityUnit", v)} options={o?.releaseUnits} /></Field>
                <Field label="Basis"><Select label="Release basis" value={r.rateBasis} onChange={(v) => setRow("rateBasis", v)} options={o?.releaseBases} /></Field>
                <Field label="Interval (days)"><Num label="Release interval" value={r.intervalDays} onChange={(v) => setRow("intervalDays", v)} /></Field>
                <Field label="Frequency note"><Text label="Frequency note" value={r.frequencyNote} onChange={(v) => setRow("frequencyNote", v)} /></Field>
              </div>
            )} />
        </>
      )}

      <Rows title="Packages" items={f.packages} onChange={(v) => set("packages", v)} addLabel="Add package"
        note="Package sizes the product is sold in. No prices: pricing stays private to each organization."
        make={(): Pkg => ({ ...(blank(PKG_KEYS) as Omit<Pkg, "contents">), contents: [] })}
        render={(k, setRow, i) => (
          <>
            <div style={gridStyle}>
              <Field label="Size"><Num label="Package size" value={k.sizeValue} onChange={(v) => setRow("sizeValue", v)} /></Field>
              <Field label="Unit"><Select label="Package unit" value={k.sizeUnit} onChange={(v) => setRow("sizeUnit", v)} options={o?.sizeUnits} /></Field>
              <Field label="Container"><Text label="Container" value={k.containerType} onChange={(v) => setRow("containerType", v)} placeholder="e.g. jug, bottle" /></Field>
              <Field label="GTIN/UPC"><Text label="GTIN" value={k.gtin} onChange={(v) => setRow("gtin", v)} /></Field>
              <Field label="Manufacturer SKU"><Text label="Manufacturer SKU" value={k.manufacturerSku} onChange={(v) => setRow("manufacturerSku", v)} /></Field>
            </div>
            {!crop ? (
              <div style={{ marginTop: "0.5rem" }}>
                <span style={{ fontSize: "0.78rem", fontWeight: 600, color: "var(--text-muted)" }}>Organisms per package</span>
                {k.contents.map((c, ci) => {
                  const setContent = (key: string, v: string) =>
                    set("packages", f.packages.map((p, pi) => (pi === i ? { ...p, contents: p.contents.map((x, xi) => (xi === ci ? { ...x, [key]: v } : x)) } : p)));
                  return (
                    <div key={ci} style={{ ...gridStyle, marginTop: "0.35rem" }}>
                      <Select label="Content organism" value={c.organismKey} onChange={(v) => setContent("organismKey", v)} options={organismOptions} empty="Choose organism" />
                      <Num label="Organism quantity" value={c.quantity} onChange={(v) => setContent("quantity", v)} />
                      <Select label="Quantity unit" value={c.unit} onChange={(v) => setContent("unit", v)} options={o?.contentUnits} />
                    </div>
                  );
                })}
                <button type="button" style={{ ...secondaryButtonStyle, marginTop: "0.35rem" }}
                  onClick={() => set("packages", f.packages.map((p, pi) => (pi === i ? { ...p, contents: [...p.contents, blank(CONTENT_KEYS)] } : p)))}>
                  Add organism quantity
                </button>
              </div>
            ) : null}
          </>
        )} />

      <section style={{ ...cardStyle, position: "sticky", bottom: 0, zIndex: 2, boxShadow: "0 -4px 12px rgba(15,23,42,0.06)" }}>
        {error ? <p style={errorBannerStyle}>{error}</p> : null}
        <div style={{ display: "flex", gap: "0.5rem", alignItems: "flex-end", flexWrap: "wrap" }}>
          <div style={{ flex: 1, minWidth: 240 }}>
            <Field label="Reason for this change (kept in the history)">
              <input value={reason} onChange={(e) => setReason(e.target.value)} style={inputStyle} placeholder="e.g. Entered from the 2026 label" required minLength={3} />
            </Field>
          </div>
          <button type="submit" disabled={busy || reason.trim().length < 3} style={{ ...primaryButtonStyle, ...(busy || reason.trim().length < 3 ? { opacity: 0.55 } : {}) }}>
            {busy ? "Saving…" : "Save draft"}
          </button>
        </div>
      </section>
    </form>
  );
}

export function SavedDuplicates({ productId, candidates, onDone }: { productId: string; candidates: Candidate[]; onDone: (c: Candidate[]) => void }) {
  return (
    <DuplicateReview candidates={candidates} linkFor={(c) => `/admin/libraries/products/${c.id}`}
      onSubmit={async (reviews) => onDone((await libraryApi.reviewDuplicates(productId, reviews)).duplicates)} />
  );
}
