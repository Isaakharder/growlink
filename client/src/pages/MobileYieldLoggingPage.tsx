import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "../lib/api";
import { roundTo } from "../lib/roundTo";
import { ModalOverlay } from "../components/ModalOverlay";
import { createWeekOptions } from "../lib/yieldEntries/weekOptions";
import { enteredUnitOf, kgToWeight, type ManualKgEntryProduct, type YieldSizeOption } from "../lib/yieldEntries/manualKgEntry";
import {
  isPieceEntry,
  loadManualEntryOptions,
  useManualYieldEntry,
  type ManualEntryVariety,
  type RecordedEntry
} from "../lib/yieldEntries/useManualYieldEntry";

// Yield Logging (mobile website only; see yieldLogging/access.tsx): Data
// Entry → Enter Kg Manually for a phone. The form's state, validation,
// existing-week check and save are the desktop's own (useManualYieldEntry),
// against the same /api/yield-entries; only the layout is mobile. The Daily
// Yield sampling workflow is a separate page and is not touched here.

const RECENT_URL = "/api/yield-entries/recent?limit=10&units=all";

const UNIT_NAMES: Record<string, string> = { kg: "kilograms (kg)", lb: "pounds (lb)", pcs: "pieces (pcs)" };

/** A recorded harvest's amount as a line of text: kg (with its pounds), or pieces. */
function amountText(entry: RecordedEntry) {
  if (isPieceEntry(entry)) return `${entry.total_pieces.toLocaleString("en-US")} pcs`;
  const kg = `${roundTo(entry.total_kg, 2).toLocaleString("en-US")} kg`;
  return enteredUnitOf(entry) === "lb" ? `${roundTo(kgToWeight(entry.total_kg, "lb"), 2).toLocaleString("en-US")} lb (${kg})` : kg;
}

export function MobileYieldLoggingPage() {
  const currentYear = new Date().getFullYear();
  const [varieties, setVarieties] = useState<ManualEntryVariety[]>([]);
  const [products, setProducts] = useState<ManualKgEntryProduct[]>([]);
  const [sizes, setSizes] = useState<YieldSizeOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [recent, setRecent] = useState<RecordedEntry[]>([]);
  const formTop = useRef<HTMLHeadingElement | null>(null);

  const entry = useManualYieldEntry({
    varieties,
    products,
    sizes,
    onSaved: async ({ payload, message, edited }) => {
      const name = varieties.find((v) => v.id === payload.variety_id)?.name ?? "Harvest";
      setSavedMessage(message ?? `${edited ? "Updated" : "Saved"} ${name}, week ${payload.week}, ${payload.year}.`);
      await loadRecent();
    }
  });
  const {
    form,
    setForm,
    editingId,
    formUnit,
    weightUnit,
    enterPieces,
    enterSizes,
    enterPieceSizes,
    formSizeFields,
    showUnsizedField,
    selectedVariety,
    selectedProduct,
    totalKg,
    totalWeight,
    totalPieces,
    piecesPerM2,
    kgPerM2,
    totalCases,
    pendingAppend,
    saving
  } = entry;

  async function loadRecent() {
    try {
      const res = await apiFetch(RECENT_URL);
      if (!res.ok) return;
      const body = (await res.json()) as { entries: RecordedEntry[] };
      setRecent(body.entries);
    } catch {
      // The list keeps its last state; saving still works.
    }
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const options = await loadManualEntryOptions();
        if (cancelled) return;
        setVarieties(options.varieties);
        setProducts(options.products);
        setSizes(options.sizes);
        entry.applyLoadedOptions(options);
      } catch (error) {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : "Failed to load data entry options");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    void loadRecent();
    return () => {
      cancelled = true;
    };
    // Loaded once on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Crops that have a variety to record, in the order the server sends them.
  const crops = useMemo(
    () => products.filter((product) => varieties.some((variety) => variety.product_code === product.code)),
    [products, varieties]
  );
  const cropCode = selectedVariety?.product_code ?? crops[0]?.code ?? "";
  const cropVarieties = varieties.filter((variety) => variety.product_code === cropCode);
  const weekOptions = useMemo(() => createWeekOptions(Number(form.year)), [form.year]);

  function changeCrop(code: string) {
    const first = varieties.find((variety) => variety.product_code === code);
    if (first) entry.changeVariety(first.id);
  }

  function beginEdit(recorded: RecordedEntry) {
    setSavedMessage(null);
    entry.beginEdit(recorded);
    formTop.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }

  function cancelEdit() {
    setSavedMessage(null);
    entry.startNew(form.variety_id || undefined);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSavedMessage(null);
    await entry.submit();
  }

  const unitWord = enterPieces ? "pcs" : weightUnit;
  const amountInput = enterPieces
    ? { inputMode: "numeric" as const, pattern: "[0-9]*", step: "1" }
    : { inputMode: "decimal" as const, step: "any" };
  const cropName = selectedProduct?.name ?? "This crop";

  return (
    <section className="mobile-page mobile-yield-page mobile-yield-log">
      <h2>Yield Logging</h2>
      <p>Record a weekly harvest, as on Data Entry → Enter Kg Manually.</p>

      {loadError ? <p className="form-error" role="alert">{loadError}</p> : null}
      {savedMessage ? <p className="mobile-yield-log-saved" role="status">{savedMessage}</p> : null}

      <div className="mobile-yield-card">
        <h3 ref={formTop}>{editingId ? "Edit harvest" : "New harvest"}</h3>
        {loading ? <p>Loading…</p> : null}
        {!loading && varieties.length === 0 && !loadError ? (
          <p>No active varieties. Add one in Setup → Varieties on desktop.</p>
        ) : null}

        {!loading && varieties.length > 0 ? (
          <form className="mobile-yield-form mobile-yield-log-form" onSubmit={handleSubmit} noValidate>
            <label>
              Crop
              <select value={cropCode} onChange={(event) => changeCrop(event.target.value)}>
                {crops.map((crop) => (
                  <option key={crop.code} value={crop.code}>
                    {crop.name}
                  </option>
                ))}
              </select>
            </label>

            <label>
              Variety
              <select value={form.variety_id} onChange={(event) => entry.changeVariety(event.target.value)}>
                {cropVarieties.map((variety) => (
                  <option key={variety.id} value={variety.id}>
                    {variety.name}
                  </option>
                ))}
              </select>
            </label>

            <div className="mobile-yield-log-pair">
              <label>
                Year
                <select value={form.year} onChange={(event) => setForm((current) => ({ ...current, year: event.target.value, week: "1" }))}>
                  {[currentYear - 1, currentYear, currentYear + 1].map((year) => (
                    <option key={year} value={String(year)}>
                      {year}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Week
                <select value={form.week} onChange={(event) => setForm((current) => ({ ...current, week: event.target.value }))}>
                  {weekOptions.map((week) => (
                    <option key={week.value} value={String(week.value)}>
                      {week.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label>
              Packed date
              <input type="date" value={form.packed_date} onChange={(event) => setForm((current) => ({ ...current, packed_date: event.target.value }))} />
            </label>

            <p className="mobile-yield-log-unit">
              {editingId
                ? `This harvest was recorded in ${UNIT_NAMES[formUnit]}, so it is edited in ${UNIT_NAMES[formUnit]}.`
                : `${cropName} is recorded in ${UNIT_NAMES[formUnit]} (Setup → Products).`}
              {enterPieces ? " Whole counts only; pieces are kept apart from weight." : ""}
            </p>

            {enterSizes || enterPieceSizes ? (
              <fieldset className="mobile-yield-log-sizes">
                <legend>By size ({unitWord})</legend>
                {formSizeFields.map((size) => {
                  const key = enterPieceSizes ? "size_pieces" : "size_kg";
                  const values = enterPieceSizes ? form.size_pieces ?? {} : form.size_kg;
                  return (
                    <label key={size.id}>
                      {size.name} ({unitWord}){size.retired ? " · retired" : ""}
                      <input
                        type="number"
                        min="0"
                        {...amountInput}
                        value={values[size.id] ?? "0"}
                        onFocus={(event) => event.target.select()}
                        onChange={(event) =>
                          setForm((current) => ({ ...current, [key]: { ...(current[key] ?? {}), [size.id]: event.target.value } }))
                        }
                      />
                    </label>
                  );
                })}
                {showUnsizedField ? (
                  <label>
                    Not sized ({unitWord})
                    <input
                      type="number"
                      min="0"
                      {...amountInput}
                      value={form.unsized ?? ""}
                      onChange={(event) => setForm((current) => ({ ...current, unsized: event.target.value }))}
                    />
                  </label>
                ) : null}
              </fieldset>
            ) : enterPieces ? (
              <label>
                Total harvested pieces
                <input
                  type="number"
                  min="0"
                  {...amountInput}
                  value={form.total_pieces ?? ""}
                  onChange={(event) => setForm((current) => ({ ...current, total_pieces: event.target.value }))}
                />
              </label>
            ) : (
              <label>
                Total harvested {weightUnit}
                <input
                  type="number"
                  min="0"
                  {...amountInput}
                  value={form.total_kg ?? ""}
                  onChange={(event) => setForm((current) => ({ ...current, total_kg: event.target.value }))}
                />
              </label>
            )}

            <dl className="mobile-yield-log-totals" aria-label="Totals">
              {enterPieces ? (
                <>
                  <div>
                    <dt>Total pieces</dt>
                    <dd>{totalPieces === null ? "–" : totalPieces.toLocaleString("en-US")}</dd>
                  </div>
                  <div>
                    <dt>Pieces/m²</dt>
                    <dd>{piecesPerM2 === null ? "–" : roundTo(piecesPerM2, 3)}</dd>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <dt>Total {weightUnit}</dt>
                    <dd>{roundTo(totalWeight, 3)}</dd>
                  </div>
                  {weightUnit === "lb" ? (
                    <div>
                      <dt>Saved as</dt>
                      <dd>{roundTo(totalKg, 3)} kg</dd>
                    </div>
                  ) : null}
                  <div>
                    <dt>kg/m²</dt>
                    <dd>{kgPerM2 === null ? "–" : roundTo(kgPerM2, 3)}</dd>
                  </div>
                  <div>
                    <dt>Cases</dt>
                    <dd>{roundTo(totalCases, 3)}</dd>
                  </div>
                </>
              )}
            </dl>

            {!enterPieces ? (
              <label>
                Average fruit weight (g, optional)
                <input
                  type="number"
                  min="0"
                  inputMode="decimal"
                  step="any"
                  value={form.average_fruit_weight_g}
                  onChange={(event) => setForm((current) => ({ ...current, average_fruit_weight_g: event.target.value }))}
                />
              </label>
            ) : null}

            {entry.error ? (
              <p className="form-error mobile-yield-log-error" role="alert">
                {entry.error}
              </p>
            ) : null}

            <button type="submit" className="mobile-yield-log-save" disabled={saving}>
              {saving ? "Saving…" : editingId ? "Save changes" : "Save harvest"}
            </button>
            {editingId ? (
              <button type="button" className="mobile-yield-log-secondary" onClick={cancelEdit} disabled={saving}>
                Cancel edit
              </button>
            ) : null}
          </form>
        ) : null}
      </div>

      <div className="mobile-yield-card">
        <h3>Recent entries</h3>
        {recent.length === 0 ? <p>No yield entries yet.</p> : null}
        {recent.length > 0 ? (
          <ul className="mobile-yield-log-recent" role="list">
            {recent.map((recorded) => (
              <li key={recorded.id}>
                <div>
                  <strong>{recorded.variety_name ?? "–"}</strong>
                  <span>
                    Week {recorded.week}, {recorded.year} · {amountText(recorded)}
                  </span>
                </div>
                <button
                  type="button"
                  aria-label={`Edit ${recorded.variety_name ?? "entry"} week ${recorded.week}, ${recorded.year}`}
                  onClick={() => beginEdit(recorded)}
                  disabled={saving}
                >
                  Edit
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      {pendingAppend ? (
        <ModalOverlay onClose={entry.cancelAppend} contentClassName="variety-modal mobile-yield-log-confirm" titleId="yield-log-append-title" trapFocus>
          <h2 id="yield-log-append-title">Add to Existing Entry?</h2>
          <p>
            {pendingAppend.unit === "pcs" ? "A piece count" : "An entry"} already exists for <strong>{pendingAppend.varietyName}</strong> Week{" "}
            {pendingAppend.week}, {pendingAppend.year}.{" "}
            {pendingAppend.unit === "pcs"
              ? "Add these pieces to the existing weekly count?"
              : `Add these ${pendingAppend.unit === "lb" ? "pounds (saved as kg)" : "kg"} to the existing weekly total?`}
          </p>
          <div className="mobile-yield-log-confirm-actions">
            <button type="button" className="mobile-yield-log-save" onClick={() => void entry.confirmAppend()} disabled={saving}>
              {saving ? "Saving…" : "Add to Existing"}
            </button>
            <button type="button" className="mobile-yield-log-secondary" onClick={entry.cancelAppend} disabled={saving}>
              Cancel
            </button>
          </div>
        </ModalOverlay>
      ) : null}
    </section>
  );
}
