import type { ReactNode } from "react";
import { cardStyle, mutedTextStyle, noticeBannerStyle, sectionTitleStyle, tableStyle, tdStyle, thStyle } from "../ownerDashboard/styles";
import { useLibrary } from "./LibraryShell";
import { type DocumentRow, type Library, type LibraryOptions, type Version, labelFor, stated } from "./libraryApi";

// A read-only version of a product. Values the label or sheet doesn't state
// show as "Not stated", never as zero.

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section style={cardStyle}>
      <h3 style={sectionTitleStyle}>{title}</h3>
      {children}
    </section>
  );
}
function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: "0.5rem 1rem", margin: 0 }}>
      {items.map(([k, v]) => (
        <div key={k}>
          <dt style={{ fontSize: "0.75rem", color: "var(--text-muted)", fontWeight: 600 }}>{k}</dt>
          <dd style={{ margin: 0, fontSize: "0.88rem" }}>{v ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}
const orDash = (v: string | null | undefined) => (v && v.length ? v : "—");
const days = (n: number | null | undefined) => (n === null || n === undefined ? "Not stated" : `${n} ${n === 1 ? "day" : "days"}`);

export function ProductView({ version, library, documents, options: given }: {
  version: Version; library: Library; documents: Pick<DocumentRow, "id" | "title" | "originalFilename">[];
  /** Option labels, for pages outside the platform libraries (the customer catalog). */
  options?: LibraryOptions | null;
}) {
  const { options: fromLibrary } = useLibrary();
  const options = given ?? fromLibrary;
  const docName = (id: string | null) => {
    const d = documents.find((x) => x.id === id);
    return d ? d.title ?? d.originalFilename : "—";
  };
  const rate = (min: number | null, max: number | null, unit: string | null, basis: string | null, units = options?.rateUnits, bases = options?.rateBases) => {
    if (min === null && max === null) return "Not stated";
    const range = min !== null && max !== null && min !== max ? `${min}–${max}` : String(min ?? max);
    return `${range} ${labelFor(units, unit)}${basis ? ` ${labelFor(bases, basis)}` : ""}`;
  };
  const organismName = (key: string | null) => version.organisms.find((o) => o.key === key)?.scientificName ?? "All organisms";

  return (
    <>
      <Section title="Product">
        <Facts items={[
          ["Trade name", version.tradeName || "—"],
          ["Manufacturer", <>{version.manufacturerName ?? "—"}{version.manufacturerStatus === "archived" ? " (archived)" : ""}</>],
          ...(library === "crop_protection"
            ? ([["Category", labelFor(options?.categories, version.category)], ["Classification", labelFor(options?.classifications, version.classification)], ["Formulation", orDash(version.formulation)]] as [string, ReactNode][])
            : ([["Carrier", orDash(version.carrierMaterial)],
                ["Storage", version.storageTempMinC === null && version.storageTempMaxC === null ? "Not stated" : `${stated(version.storageTempMinC, "°C")} to ${stated(version.storageTempMaxC, "°C")}`],
                ["Shelf life", days(version.shelfLifeDays)],
                ["Release methods", version.releaseMethods.join(", ") || "—"]] as [string, ReactNode][])),
          ["Also known as", version.names.map((n) => `${n.name}${n.nameType === "former_name" ? " (former)" : ""}`).join(", ") || "—"]
        ]} />
        {version.description ? <p style={{ fontSize: "0.88rem", marginBottom: 0 }}>{version.description}</p> : null}
      </Section>

      {library === "crop_protection" ? (
        <>
          <Section title="Registration">
            {version.registrations.length === 0 ? <p style={mutedTextStyle}>No registration recorded.</p> : (
              <table style={tableStyle}>
                <thead><tr><th style={thStyle}>Authority</th><th style={thStyle}>PCP no.</th><th style={thStyle}>Registrant</th><th style={thStyle}>Status</th><th style={thStyle}>Label</th></tr></thead>
                <tbody>
                  {version.registrations.map((r) => (
                    <tr key={r.registrationNumber}>
                      <td style={tdStyle}>{r.countryCode} · {r.authorityCode}</td>
                      <td style={{ ...tdStyle, fontWeight: 600 }}>{r.registrationNumber}</td>
                      <td style={tdStyle}>{orDash(r.registrant)}</td>
                      <td style={tdStyle}>{labelFor(options?.registrationStatuses, r.registrationStatus)}</td>
                      <td style={tdStyle}>{docName(r.labelDocumentId)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Section>
          <Section title="Active ingredients">
            {version.actives.length === 0 ? <p style={mutedTextStyle}>None recorded.</p> : (
              <table style={tableStyle}>
                <thead><tr><th style={thStyle}>Ingredient</th><th style={thStyle}>Concentration</th><th style={thStyle}>Resistance group</th></tr></thead>
                <tbody>
                  {version.actives.map((a, i) => (
                    <tr key={i}>
                      <td style={tdStyle}>{a.ingredientName}{a.strain ? ` (strain ${a.strain})` : ""}</td>
                      <td style={tdStyle}>{a.concentrationValue === null ? "Not stated" : `${a.concentrationValue} ${labelFor(options?.concentrationUnits, a.concentrationUnit)}`}</td>
                      <td style={tdStyle}>{a.resistanceScheme ? `${a.resistanceScheme} ${a.resistanceGroup}` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Section>
          <Section title={`Approved uses (${version.uses.length})`}>
            <p style={{ ...mutedTextStyle, marginTop: 0 }}>Legal label instructions, each from the label document shown.</p>
            {version.uses.map((u, i) => (
              <div key={i} style={{ borderTop: i ? "1px solid var(--border)" : undefined, padding: "0.6rem 0" }}>
                <p style={{ margin: "0 0 0.4rem", fontWeight: 600 }}>
                  {u.crop}{u.cropGroup ? ` · ${u.cropGroup}` : ""} — {labelFor(options?.environments, u.environment)}
                </p>
                <Facts items={[
                  ["Targets", u.targets.join(", ") || "—"],
                  ["Application", u.applicationMethods.join(", ") || "—"],
                  ["Rate", rate(u.rateMin, u.rateMax, u.rateUnit, u.rateBasis)],
                  ["REI", u.reiHours === null ? (u.reiNote ?? "Not stated") : `${u.reiHours} h${u.reiNote ? ` · ${u.reiNote}` : ""}`],
                  ["PHI", u.phiDays === null ? (u.phiNote ?? "Not stated") : `${days(u.phiDays)}${u.phiNote ? ` · ${u.phiNote}` : ""}`],
                  ["Max applications", u.maxApplications === null ? "Not stated" : `${u.maxApplications} per ${labelFor(options?.applicationPeriods, u.maxApplicationsPeriod).toLowerCase()}`],
                  ["Min interval", days(u.minIntervalDays)],
                  ["Max cumulative", u.maxCumulativeQuantity === null ? "Not stated" : rate(u.maxCumulativeQuantity, null, u.maxCumulativeUnit, u.maxCumulativeBasis, options?.cumulativeUnits, options?.cumulativeBases)],
                  ["Source", `${docName(u.labelDocumentId)}${u.labelPageReference ? `, ${u.labelPageReference}` : ""}`]
                ]} />
                {u.restrictions ? <p style={{ fontSize: "0.85rem", margin: "0.4rem 0 0" }}><strong>Restrictions:</strong> {u.restrictions}</p> : null}
                {u.specialInstructions ? <p style={{ fontSize: "0.85rem", margin: "0.3rem 0 0" }}><strong>Special instructions:</strong> {u.specialInstructions}</p> : null}
              </div>
            ))}
          </Section>
        </>
      ) : (
        <>
          <Section title="Organisms">
            {version.organisms.length === 0 ? <p style={mutedTextStyle}>None recorded.</p> : (
              <table style={tableStyle}>
                <thead><tr><th style={thStyle}>Scientific name</th><th style={thStyle}>Common name</th><th style={thStyle}>Type</th><th style={thStyle}>Strain</th><th style={thStyle}>Life stage</th></tr></thead>
                <tbody>
                  {version.organisms.map((o) => (
                    <tr key={o.key}>
                      <td style={{ ...tdStyle, fontStyle: "italic" }}>{o.scientificName}</td>
                      <td style={tdStyle}>{orDash(o.commonName)}</td>
                      <td style={tdStyle}>{labelFor(options?.organismTypes, o.organismType)}</td>
                      <td style={tdStyle}>{orDash(o.strain)}</td>
                      <td style={tdStyle}>{orDash(o.lifeStage)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p style={{ fontSize: "0.85rem", marginBottom: 0 }}><strong>Targets:</strong> {version.targets.map((t) => t.targetName).join(", ") || "—"}</p>
          </Section>
          <Section title="Release recommendations">
            <p style={noticeBannerStyle}>
              Manufacturer's recommendations from its product sheet. These are not legal label instructions.
            </p>
            {version.recommendations.length === 0 ? <p style={mutedTextStyle}>None recorded.</p> : (
              <table style={tableStyle}>
                <thead><tr><th style={thStyle}>Organism</th><th style={thStyle}>Target</th><th style={thStyle}>Situation</th><th style={thStyle}>Rate</th><th style={thStyle}>Interval</th><th style={thStyle}>Source</th></tr></thead>
                <tbody>
                  {version.recommendations.map((r, i) => (
                    <tr key={i}>
                      <td style={{ ...tdStyle, fontStyle: "italic" }}>{organismName(r.organismKey)}</td>
                      <td style={tdStyle}>{orDash(r.targetName)}</td>
                      <td style={tdStyle}>{labelFor(options?.situations, r.situation)}</td>
                      <td style={tdStyle}>{rate(r.rateMin, r.rateMax, r.rateQuantityUnit, r.rateBasis, options?.releaseUnits, options?.releaseBases)}</td>
                      <td style={tdStyle}>{r.intervalDays === null ? (r.frequencyNote ?? "Not stated") : r.intervalDays === 1 ? "Every day" : `Every ${r.intervalDays} days`}</td>
                      <td style={tdStyle}>{docName(r.sourceDocumentId)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Section>
        </>
      )}

      <Section title="Packages">
        {version.packages.length === 0 ? <p style={mutedTextStyle}>None recorded.</p> : (
          <table style={tableStyle}>
            <thead><tr><th style={thStyle}>Size</th><th style={thStyle}>Container</th><th style={thStyle}>GTIN/UPC</th><th style={thStyle}>Manufacturer SKU</th>{library === "biological" ? <th style={thStyle}>Contents</th> : null}</tr></thead>
            <tbody>
              {version.packages.map((k, i) => (
                <tr key={k.packageKey ?? i}>
                  <td style={{ ...tdStyle, fontWeight: 600 }}>{k.sizeValue === null ? "Not stated" : `${k.sizeValue} ${labelFor(options?.sizeUnits, k.sizeUnit)}`}</td>
                  <td style={tdStyle}>{orDash(k.containerType)}</td>
                  <td style={tdStyle}>{orDash(k.gtin)}</td>
                  <td style={tdStyle}>{orDash(k.manufacturerSku)}</td>
                  {library === "biological" ? (
                    <td style={tdStyle}>
                      {k.contents.map((c) => `${c.quantity === null ? "Not stated" : c.quantity.toLocaleString()} ${labelFor(options?.contentUnits, c.unit)} ${organismName(c.organismKey)}`).join("; ") || "—"}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
    </>
  );
}
