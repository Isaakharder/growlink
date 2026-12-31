import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { Link, NavLink } from "react-router-dom";
import { usePermissions } from "../../hooks/usePermissions";
import {
  cardStyle, descriptionStyle, errorBannerStyle, inputStyle, mutedTextStyle, pageStyle, secondaryButtonStyle,
  tableStyle, tdStyle, thStyle, titleStyle, primaryButtonStyle, disabledStyle
} from "../ownerDashboard/styles";
import { Pill } from "../productLibraries/LibraryShell";
import { labelFor, type Library, type LibraryOptions } from "../productLibraries/libraryApi";
import { CHANGE_LABELS, catalogApi, type AckState, type CatalogFilters, type CatalogItem } from "./catalogApi";
import { requestsApi } from "./requestsApi";

// Pest Control → Products. Two views of GrowLink's published libraries:
//   Global Catalog: every published chemical and biological.
//   My Products:    the products this organization enabled, archived ones
//                   included, with its own name, supplier and update status.
//   Requests:       what the organization asked GrowLink to add or correct.
//   Link chemicals: link the chemicals already in Pest Control to catalog
//                   products (A3d), one confirmed link at a time.
// Enabling only adds the product to My Products: no inventory, no price and
// no supplier or package has to be chosen.

const PAGE_SIZE = 50;

/** Global Catalog · My Products · Requests (with how many requests have news). */
function CatalogTabs() {
  const { can } = usePermissions();
  const showLinks = can("pest:view") || can("pest:edit");
  const showPrices = can("pricing:view");
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    let cancelled = false;
    // The unread count covers every request, whatever the status filter; ask for the smallest list.
    requestsApi.list("needs_info").then((r) => !cancelled && setUnread(r.unread)).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);
  return (
    <nav aria-label="Products" style={{ display: "flex", gap: "0.4rem", margin: "0.9rem 0 1rem", borderBottom: "1px solid var(--border)" }}>
      {[
        { to: "/pest-control/products", label: "Global Catalog", end: true },
        { to: "/pest-control/products/mine", label: "My Products", end: true },
        { to: "/pest-control/products/requests", label: "Requests", end: false, count: unread },
        ...(showLinks ? [{ to: "/pest-control/products/links", label: "Link chemicals", end: false, count: 0 }] : []),
        ...(showPrices ? [{ to: "/pest-control/products/prices", label: "Prices", end: true, count: 0 }] : [])
      ].map((t) => (
        <NavLink
          key={t.to}
          to={t.to}
          end={t.end}
          style={({ isActive }) => ({
            padding: "0.45rem 0.8rem", fontSize: "0.88rem", fontWeight: 600, textDecoration: "none", marginBottom: -1,
            color: isActive ? "var(--text)" : "var(--text-muted)",
            borderBottom: isActive ? "2px solid var(--accent, #1f7a42)" : "2px solid transparent"
          })}
        >
          {t.label}
          {t.count ? (
            <span aria-label={`${t.count} updated`} style={{ marginLeft: 6, borderRadius: 999, padding: "0 0.4rem", fontSize: "0.72rem", background: "var(--brand, #1f7a42)", color: "#fff" }}>
              {t.count}
            </span>
          ) : null}
        </NavLink>
      ))}
    </nav>
  );
}
export const catalogTabs = <CatalogTabs />;

const filterBar: CSSProperties = { display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "end", marginBottom: "0.8rem" };
const small: CSSProperties = { ...inputStyle, width: "auto", minWidth: 150 };

export function updateBadge(state: AckState) {
  if (!state) return null;
  return <Pill kind={state === "label" ? "error" : "warning"}>{CHANGE_LABELS[state]}</Pill>;
}

export function CatalogPage({ scope }: { scope: "catalog" | "mine" }) {
  const { can } = usePermissions();
  const canEdit = can("ipm:edit");
  const [options, setOptions] = useState<LibraryOptions | null>(null);
  const [filters, setFilters] = useState<CatalogFilters | null>(null);
  const [library, setLibrary] = useState<Library | "">("");
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [manufacturerId, setManufacturerId] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const [status, setStatus] = useState<"all" | "enabled" | "disabled">("enabled");
  const [updates, setUpdates] = useState(false);
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<{ total: number; items: CatalogItem[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    catalogApi.options().then(setOptions).catch(() => setOptions(null));
    catalogApi.filters().then(setFilters).catch(() => setFilters(null));
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      setResult(await catalogApi.search({
        scope, library, q: query, category: library === "biological" ? "" : category, manufacturerId, supplierId,
        status: scope === "mine" ? status : undefined, updates: scope === "mine" && updates, limit: PAGE_SIZE, offset
      }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load products.");
    }
  }, [scope, library, query, category, manufacturerId, supplierId, status, updates, offset]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { setOffset(0); }, [scope, library, query, category, manufacturerId, supplierId, status, updates]);

  async function enable(item: CatalogItem) {
    setBusy(item.id);
    setError(null);
    try {
      await catalogApi.enable(item.id);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't enable this product.");
    } finally {
      setBusy(null);
    }
  }

  const items = result?.items ?? [];
  return (
    <div style={pageStyle}>
      <h1 style={titleStyle}>Products</h1>
      <p style={descriptionStyle}>
        {scope === "catalog"
          ? "Chemicals and biologicals GrowLink has verified and published. Enable the ones you use to add them to My Products."
          : "The products your organization uses. Your names, notes, suppliers and package sizes are private to your organization."}
      </p>
      {catalogTabs}

      <form style={filterBar} onSubmit={(e) => { e.preventDefault(); setQuery(q.trim()); }} role="search">
        <input aria-label="Search products" placeholder="Name, PCP number, active ingredient or organism" value={q}
               onChange={(e) => setQ(e.target.value)} style={{ ...inputStyle, flex: "1 1 260px" }} />
        <button type="submit" style={secondaryButtonStyle}>Search</button>
        <select aria-label="Type" value={library} onChange={(e) => setLibrary(e.target.value as Library | "")} style={small}>
          <option value="">Chemicals and biologicals</option>
          <option value="crop_protection">Chemicals</option>
          <option value="biological">Biologicals</option>
        </select>
        {library !== "biological" ? (
          <select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)} style={small}>
            <option value="">All categories</option>
            {options?.categories.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        ) : null}
        <select aria-label="Manufacturer" value={manufacturerId} onChange={(e) => setManufacturerId(e.target.value)} style={small}>
          <option value="">All manufacturers</option>
          {filters?.manufacturers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
        <select aria-label="Supplier" value={supplierId} onChange={(e) => setSupplierId(e.target.value)} style={small}>
          <option value="">All suppliers</option>
          {filters?.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        {scope === "mine" ? (
          <>
            <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value as typeof status)} style={small}>
              <option value="enabled">Enabled</option>
              <option value="disabled">Disabled</option>
              <option value="all">Enabled and disabled</option>
            </select>
            <label style={{ display: "flex", alignItems: "center", gap: "0.35rem", fontSize: "0.85rem" }}>
              <input type="checkbox" checked={updates} onChange={(e) => setUpdates(e.target.checked)} />
              Updates to review
            </label>
          </>
        ) : null}
      </form>

      {error ? <p role="alert" style={errorBannerStyle}>{error}</p> : null}

      <section style={cardStyle}>
        {!result ? <p style={mutedTextStyle}>Loading…</p> : items.length === 0 ? (
          <p style={mutedTextStyle}>
            {scope === "mine"
              ? (query || library || manufacturerId || supplierId || updates || status !== "enabled" ? "No products match these filters." : "You haven't enabled any products yet. Find them in the Global Catalog.")
              : (query || library || manufacturerId || supplierId || category ? "No published products match these filters." : "GrowLink hasn't published any products yet.")}
          </p>
        ) : (
          <table style={tableStyle}>
            <thead>
              <tr>
                <th style={thStyle}>Product</th>
                <th style={thStyle}>Type</th>
                <th style={thStyle}>{library === "biological" ? "Organisms" : "Registration · actives"}</th>
                <th style={thStyle}>{scope === "mine" ? "Preferred supplier" : "Version"}</th>
                <th style={thStyle}>{scope === "mine" ? "Status" : ""}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td style={tdStyle}>
                    <Link to={`/pest-control/products/${item.id}`} style={{ fontWeight: 600 }}>{item.mine?.displayName ?? item.tradeName}</Link>
                    {item.mine?.displayName ? <div style={{ ...mutedTextStyle, margin: 0, fontSize: "0.78rem" }}>{item.tradeName}</div> : null}
                    <div style={{ ...mutedTextStyle, margin: 0, fontSize: "0.78rem" }}>{item.manufacturerName ?? "—"}</div>
                  </td>
                  <td style={tdStyle}>
                    {item.library === "biological" ? "Biological" : labelFor(options?.categories, item.category)}
                  </td>
                  <td style={tdStyle}>
                    {item.library === "biological"
                      ? <i>{item.organisms.join(", ") || "—"}</i>
                      : <>{item.registrationNumbers.length ? `PCP ${item.registrationNumbers.join(", ")}` : "—"}<div style={{ ...mutedTextStyle, margin: 0, fontSize: "0.78rem" }}>{item.actives.join(", ")}</div></>}
                  </td>
                  <td style={tdStyle}>
                    {scope === "mine" ? (item.mine?.preferredSupplierName ?? <span style={mutedTextStyle}>Not chosen</span>) : `v${item.versionNumber}`}
                  </td>
                  <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>
                    <span style={{ display: "inline-flex", gap: "0.3rem", flexWrap: "wrap", alignItems: "center" }}>
                      {item.status === "archived" ? <Pill kind="archived">Archived by GrowLink</Pill> : null}
                      {item.mine?.status === "enabled" ? <Pill kind="active">In My Products</Pill> : null}
                      {item.mine?.status === "disabled" ? <Pill kind="archived">Disabled</Pill> : null}
                      {item.mine ? updateBadge(item.mine.changeSinceAcknowledged) : null}
                      {canEdit && item.status === "published" && item.mine?.status !== "enabled" ? (
                        <button type="button" onClick={() => enable(item)} disabled={busy === item.id}
                                aria-label={`Enable ${item.tradeName}`}
                                style={{ ...primaryButtonStyle, padding: "0.3rem 0.7rem", ...(busy === item.id ? disabledStyle : {}) }}>
                          {item.mine?.status === "disabled" ? "Enable again" : "Enable"}
                        </button>
                      ) : null}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {result && result.total > PAGE_SIZE ? (
          <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", marginTop: "0.7rem" }}>
            <button type="button" style={secondaryButtonStyle} disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>Previous</button>
            <span style={mutedTextStyle}>{offset + 1}–{Math.min(offset + PAGE_SIZE, result.total)} of {result.total}</span>
            <button type="button" style={secondaryButtonStyle} disabled={offset + PAGE_SIZE >= result.total} onClick={() => setOffset(offset + PAGE_SIZE)}>Next</button>
          </div>
        ) : null}
      </section>
    </div>
  );
}
