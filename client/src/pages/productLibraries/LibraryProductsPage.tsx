import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { errorBannerStyle, inputStyle, mutedTextStyle, primaryButtonStyle, secondaryButtonStyle, tableStyle, tdStyle, thStyle } from "../ownerDashboard/styles";
import { Dialog, Field, LibraryShell, Pill, formatWhen, useLibrary } from "./LibraryShell";
import { type DirectoryEntry, type Library, type ProductRow, LIBRARY_LABELS, labelFor, libraryApi } from "./libraryApi";

const PAGE = 50;

export function LibraryProductsPage({ library }: { library: Library }) {
  return (
    <LibraryShell
      title={LIBRARY_LABELS[library].title}
      description={library === "crop_protection"
        ? "Search by trade name, alternate name, manufacturer, active ingredient or PCP registration number."
        : "Search by trade name, manufacturer, or an organism's scientific or common name."}
      actions={<NewProductButton library={library} />}
    >
      <ProductList library={library} />
    </LibraryShell>
  );
}

function NewProductButton({ library }: { library: Library }) {
  const { can } = useLibrary();
  const [open, setOpen] = useState(false);
  if (!can("edit_drafts")) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} style={primaryButtonStyle}>New {library === "crop_protection" ? "chemical" : "biological"} draft</button>
      {open ? <NewProductDialog library={library} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function NewProductDialog({ library, onClose }: { library: Library; onClose: () => void }) {
  const navigate = useNavigate();
  const [tradeName, setTradeName] = useState("");
  const [manufacturerId, setManufacturerId] = useState("");
  const [makers, setMakers] = useState<DirectoryEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    libraryApi.directory("manufacturer", "", "active").then((r) => setMakers(r.items)).catch(() => undefined);
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await libraryApi.create(library, { tradeName, manufacturerId: manufacturerId || null }, "New draft");
      navigate(`/admin/libraries/products/${res.result.productId}/edit`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Dialog title={`New ${library === "crop_protection" ? "chemical" : "biological"} draft`} onClose={onClose}>
      <form onSubmit={(e) => void submit(e)}>
        {error ? <p style={errorBannerStyle}>{error}</p> : null}
        <p style={mutedTextStyle}>Start from the manufacturer's current label or product sheet. Leave anything it doesn't state empty.</p>
        <div style={{ display: "grid", gap: "0.65rem", marginTop: "0.5rem" }}>
          <Field label="Trade name">
            <input value={tradeName} onChange={(e) => setTradeName(e.target.value)} style={inputStyle} required maxLength={200} />
          </Field>
          <Field label="Manufacturer" hint="Missing? Add it under Manufacturers first.">
            <select value={manufacturerId} onChange={(e) => setManufacturerId(e.target.value)} style={inputStyle}>
              <option value="">Choose later</option>
              {makers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </Field>
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.5rem", marginTop: "0.8rem" }}>
          <button type="button" onClick={onClose} style={secondaryButtonStyle}>Cancel</button>
          <button type="submit" disabled={busy || !tradeName.trim()} style={primaryButtonStyle}>{busy ? "Creating…" : "Create draft"}</button>
        </div>
      </form>
    </Dialog>
  );
}

function ProductList({ library }: { library: Library }) {
  const { options } = useLibrary();
  const [params, setParams] = useSearchParams();
  const [makers, setMakers] = useState<DirectoryEntry[]>([]);
  const [suppliers, setSuppliers] = useState<DirectoryEntry[]>([]);
  const [data, setData] = useState<{ total: number; items: ProductRow[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState(params.get("q") ?? "");

  const filters = useMemo(() => ({
    status: params.get("status") ?? "all",
    q: params.get("q") ?? "",
    manufacturerId: params.get("manufacturerId") ?? "",
    supplierId: params.get("supplierId") ?? "",
    category: params.get("category") ?? "",
    classification: params.get("classification") ?? "",
    resistanceGroup: params.get("resistanceGroup") ?? "",
    missingDocumentation: params.get("missingDocumentation") === "true",
    offset: Number(params.get("offset") ?? 0) || 0
  }), [params]);

  useEffect(() => {
    libraryApi.directory("manufacturer").then((r) => setMakers(r.items)).catch(() => undefined);
    libraryApi.directory("supplier").then((r) => setSuppliers(r.items)).catch(() => undefined);
  }, []);
  useEffect(() => {
    let cancelled = false;
    setError(null);
    libraryApi.products({ library, ...filters, limit: PAGE })
      .then((d) => !cancelled && setData(d))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [library, filters]);

  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value && value !== "all" && value !== "false") next.set(key, value);
    else next.delete(key);
    next.delete("offset");
    setParams(next, { replace: true });
  };
  const crop = library === "crop_protection";

  return (
    <>
      <form onSubmit={(e) => { e.preventDefault(); set("q", q.trim()); }} style={{ display: "flex", gap: "0.5rem", marginBottom: "0.6rem" }}>
        <input type="search" aria-label="Search" placeholder={crop ? "Trade name, active ingredient, PCP number…" : "Trade name, organism…"}
          value={q} onChange={(e) => setQ(e.target.value)} style={{ ...inputStyle, flex: 1 }} />
        <button type="submit" style={primaryButtonStyle}>Search</button>
      </form>
      <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginBottom: "0.8rem", alignItems: "center" }}>
        <select aria-label="Status" value={filters.status} onChange={(e) => set("status", e.target.value)} style={{ ...inputStyle, width: "auto" }}>
          <option value="all">All statuses</option>
          <option value="needs_review">Drafts to review</option>
          <option value="draft">Draft</option>
          <option value="published">Published</option>
          <option value="archived">Archived</option>
        </select>
        <select aria-label="Manufacturer" value={filters.manufacturerId} onChange={(e) => set("manufacturerId", e.target.value)} style={{ ...inputStyle, width: "auto" }}>
          <option value="">All manufacturers</option>
          {makers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
        <select aria-label="Supplier" value={filters.supplierId} onChange={(e) => set("supplierId", e.target.value)} style={{ ...inputStyle, width: "auto" }}>
          <option value="">All suppliers</option>
          {suppliers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
        {crop ? (
          <>
            <select aria-label="Category" value={filters.category} onChange={(e) => set("category", e.target.value)} style={{ ...inputStyle, width: "auto" }}>
              <option value="">All categories</option>
              {options?.categories.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <select aria-label="Classification" value={filters.classification} onChange={(e) => set("classification", e.target.value)} style={{ ...inputStyle, width: "auto" }}>
              <option value="">All classifications</option>
              {options?.classifications.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <input aria-label="IRAC/FRAC group" placeholder="IRAC/FRAC group" defaultValue={filters.resistanceGroup}
              onBlur={(e) => set("resistanceGroup", e.target.value.trim())} style={{ ...inputStyle, width: 140 }} />
          </>
        ) : null}
        <label style={{ fontSize: "0.83rem", display: "flex", gap: "0.35rem", alignItems: "center" }}>
          <input type="checkbox" checked={filters.missingDocumentation} onChange={(e) => set("missingDocumentation", String(e.target.checked))} />
          Missing verified {crop ? "label" : "product sheet"}
        </label>
      </div>
      {error ? <p style={errorBannerStyle}>{error}</p> : null}
      {!data ? <p style={mutedTextStyle}>Loading…</p> : data.total === 0 ? (
        <p style={mutedTextStyle}>No products match.</p>
      ) : (
        <>
          <p style={{ ...mutedTextStyle, marginBottom: "0.4rem" }}>{data.total} product{data.total === 1 ? "" : "s"}</p>
          <div style={{ overflowX: "auto" }}>
            <table style={tableStyle}>
              <thead>
                <tr>
                  <th style={thStyle}>Trade name</th>
                  <th style={thStyle}>Manufacturer</th>
                  {crop ? <th style={thStyle}>PCP no.</th> : null}
                  {crop ? <th style={thStyle}>Category</th> : null}
                  <th style={thStyle}>{crop ? "Active ingredients" : "Organisms"}</th>
                  <th style={thStyle}>Status</th>
                  <th style={thStyle}>Updated</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((p) => (
                  <tr key={p.id}>
                    <td style={tdStyle}>
                      <Link to={`/admin/libraries/products/${p.id}`} style={{ fontWeight: 600 }}>{p.tradeName || "Untitled draft"}</Link>
                      {p.missingDocumentation ? <div><Pill kind="warning">No verified {crop ? "label" : "sheet"}</Pill></div> : null}
                    </td>
                    <td style={tdStyle}>{p.manufacturerName ?? "—"}</td>
                    {crop ? <td style={tdStyle}>{p.registrationNumbers.join(", ") || "—"}</td> : null}
                    {crop ? <td style={tdStyle}>{labelFor(options?.categories, p.category)}{p.classification && p.classification !== "conventional" ? ` · ${labelFor(options?.classifications, p.classification)}` : ""}</td> : null}
                    <td style={tdStyle}>{(crop ? p.actives : p.organisms).join(", ") || "—"}</td>
                    <td style={tdStyle}>
                      <div style={{ display: "flex", gap: "0.3rem", flexWrap: "wrap" }}>
                        <Pill kind={p.status}>{p.status === "published" ? `Published v${p.publishedVersionNumber}` : undefined}</Pill>
                        {p.hasDraft && p.status !== "draft" ? <Pill kind="draft">Revision</Pill> : null}
                      </div>
                    </td>
                    <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{formatWhen(p.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.total > PAGE ? (
            <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", marginTop: "0.6rem" }}>
              <button type="button" disabled={filters.offset === 0} style={secondaryButtonStyle}
                onClick={() => { const n = new URLSearchParams(params); n.set("offset", String(Math.max(0, filters.offset - PAGE))); setParams(n); }}>Previous</button>
              <span style={mutedTextStyle}>{filters.offset + 1}–{Math.min(filters.offset + PAGE, data.total)} of {data.total}</span>
              <button type="button" disabled={filters.offset + PAGE >= data.total} style={secondaryButtonStyle}
                onClick={() => { const n = new URLSearchParams(params); n.set("offset", String(filters.offset + PAGE)); setParams(n); }}>Next</button>
            </div>
          ) : null}
        </>
      )}
    </>
  );
}
