// Manual yield entry's form state and save flow, shared by the desktop
// Data Entry → Enter Kg Manually dialog (KgEntriesTab) and the mobile
// website's Yield Logging page, so both enter, validate, check for an
// existing week and save a harvest identically. The pages only lay it out.
//
// What it decides, from the selected variety's crop (Setup → Products):
//   * the unit: a new harvest uses the crop's default unit (kg, lb or pcs);
//     an edit keeps the unit the harvest was recorded in
//   * per size or one total: Bell Peppers always per size; another crop per
//     size once it has active sizes, else one total; an old harvest opens
//     as it was recorded
//   * an existing harvest of that variety and week in the same storage
//     (weight or pieces) is not saved over: the page is asked to confirm
//     adding to it (pendingAppend), as the server then adds to it
import { useMemo, useState } from "react";
import { apiFetch } from "../api";
import { roundTo } from "../roundTo";
import { getCurrentWeek, localIsoDate } from "./weekOptions";
import {
  buildManualKgEntryPayload,
  buildPieceEntryPayload,
  enteredUnitOf,
  entersSizes,
  entrySizeFields,
  entryUnitOf,
  findExistingWeekEntry,
  formBySize,
  formTotalKg,
  formTotalPieces,
  formTotalWeight,
  kgPerM2For,
  kgToWeight,
  manualKgEntrySaveTarget,
  newEntryUnit,
  newHarvestBySize,
  piecesPerM2For,
  sizeFieldValues,
  sizesForCrop,
  totalCasesFor,
  unsizedAmount,
  weekEntriesUrl,
  zeroSizeKgFields,
  type EntryUnit,
  type LbEntryPayload,
  type ManualKgEntryForm,
  type ManualKgEntryPayload,
  type ManualKgEntryProduct,
  type PieceEntryPayload,
  type WeightUnit,
  type YieldSizeOption
} from "./manualKgEntry";

export const YIELD_ENTRY_OPTIONS_URL = "/api/yield-entry-options";

/** A variety the form can record a harvest for. */
export type ManualEntryVariety = {
  id: string;
  name: string;
  area_m2: number;
  case_kg: number;
  status?: string;
  color?: string | null;
  product_code?: string;
};

/** A recorded weight harvest as /api/yield-entries lists it (stored in kg). */
export type RecordedWeightEntry = {
  id: string;
  variety_id: string;
  variety_name?: string;
  year: number;
  week: number;
  packed_date: string | null;
  size_kg: Record<string, number>;
  total_kg: number;
  average_fruit_weight_g: number | null;
  product_code?: string | null;
  unit_code?: "kg";
  /** The unit it was entered in (migration 0167); absent from an older server: kg. */
  entry_unit_code?: "kg" | "lb";
};

/** A recorded piece count (migration 0151). */
export type RecordedPieceEntry = {
  id: string;
  variety_id: string;
  variety_name?: string;
  year: number;
  week: number;
  packed_date: string | null;
  unit_code: "pcs";
  total_pieces: number;
  size_pieces?: Record<string, number>;
  pieces_per_m2?: number | null;
  product_code?: string | null;
};

export type RecordedEntry = RecordedWeightEntry | RecordedPieceEntry;

export const isPieceEntry = (entry: { unit_code?: string | null }): entry is RecordedPieceEntry => entryUnitOf(entry) === "pcs";

export type ManualEntrySavePayload = ManualKgEntryPayload | LbEntryPayload | PieceEntryPayload;

export type ManualEntryOptions = {
  varieties: ManualEntryVariety[];
  products: ManualKgEntryProduct[];
  /** Active Bell Pepper sizes, as the import screens use them. */
  yieldSizes: YieldSizeOption[];
  /** Every crop's sizes, active and retired. */
  sizes: YieldSizeOption[];
};

/** /api/yield-entry-options, normalized for a server from before per-crop sizes or products. */
export async function loadManualEntryOptions(): Promise<ManualEntryOptions> {
  const response = await apiFetch(YIELD_ENTRY_OPTIONS_URL);
  if (!response.ok) {
    throw new Error(`Failed to load entry options (${response.status})`);
  }
  const data = (await response.json()) as {
    varieties: ManualEntryVariety[];
    yieldSizes: YieldSizeOption[];
    sizes?: YieldSizeOption[];
    products?: ManualKgEntryProduct[];
  };
  const yieldSizes = [...data.yieldSizes].sort((a, b) => a.sort_order - b.sort_order);
  return {
    varieties: data.varieties,
    products: data.products ?? [],
    yieldSizes,
    sizes: data.sizes ?? yieldSizes.map((size) => ({ ...size, product_code: "bell_pepper" }))
  };
}

/** A pound harvest's stored kg as the form shows it: pounds to 6 decimals. */
const formAmount = (kg: number, unit: WeightUnit) => (unit === "lb" ? String(roundTo(kgToWeight(kg, unit), 6)) : String(kg));

export type PendingAppend = {
  varietyName: string;
  week: number;
  year: number;
  payload: ManualEntrySavePayload;
  unit: EntryUnit;
};

export type SubmitOutcome = "saved" | "confirm-append" | "invalid" | "failed";

export function useManualYieldEntry({
  varieties,
  products,
  sizes,
  onSaved
}: {
  varieties: ManualEntryVariety[];
  products: ManualKgEntryProduct[];
  sizes: YieldSizeOption[];
  /** After a save: the payload sent and the server's message (e.g. "Added to existing … entry."). */
  onSaved?: (result: { payload: ManualEntrySavePayload; message: string | null; edited: boolean }) => void | Promise<void>;
}) {
  const currentYear = new Date().getFullYear();
  const [form, setForm] = useState<ManualKgEntryForm>({
    variety_id: "",
    year: String(currentYear),
    week: String(getCurrentWeek(currentYear)),
    packed_date: localIsoDate(new Date()),
    average_fruit_weight_g: "",
    size_kg: {},
    total_kg: "",
    total_pieces: ""
  });
  const [editingId, setEditingId] = useState<string | null>(null);
  // The unit of the entry being edited: an old harvest opens in the unit it was recorded in.
  const [editingUnit, setEditingUnit] = useState<EntryUnit | null>(null);
  // The sizes of the harvest being edited, so a retired size it carries stays on the form.
  const [editingEntrySizes, setEditingEntrySizes] = useState<Record<string, number> | null>(null);
  // An edited harvest that has kg or pieces not allocated to any size shows them in their own field.
  const [showUnsizedField, setShowUnsizedField] = useState(false);
  const [pendingAppend, setPendingAppend] = useState<PendingAppend | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedVariety = useMemo(() => varieties.find((variety) => variety.id === form.variety_id), [form.variety_id, varieties]);
  const selectedProduct = useMemo(
    () => products.find((product) => product.code === selectedVariety?.product_code),
    [products, selectedVariety]
  );

  // A new harvest is entered in its crop's default unit; an edit keeps the entry's own unit.
  const formUnit: EntryUnit = editingId && editingUnit ? editingUnit : newEntryUnit(selectedProduct);
  const enterPieces = formUnit === "pcs";
  // Weight is typed in kg or pounds; pounds are converted to kg when saved.
  const weightUnit: WeightUnit = formUnit === "lb" ? "lb" : "kg";
  const enterBySize = formBySize(form, selectedProduct);
  const enterSizes = !enterPieces && enterBySize;
  const enterPieceSizes = enterPieces && enterBySize;
  // The selected variety's crop's active sizes, plus any other size the
  // harvest being edited carries (a retired size stays readable).
  const formSizeFields = useMemo(
    () => entrySizeFields(sizes, selectedVariety?.product_code, editingId ? editingEntrySizes : null),
    [sizes, selectedVariety, editingId, editingEntrySizes]
  );

  const totalKg = useMemo(() => formTotalKg(form, selectedProduct, weightUnit), [form, selectedProduct, weightUnit]);
  const totalWeight = useMemo(() => formTotalWeight(form, selectedProduct), [form, selectedProduct]);
  const totalPieces = formTotalPieces(form);
  const piecesPerM2 = totalPieces === null ? null : piecesPerM2For(totalPieces, selectedVariety);
  const kgPerM2 = useMemo(() => kgPerM2For(totalKg, selectedVariety), [selectedVariety, totalKg]);
  const totalCases = useMemo(() => totalCasesFor(totalKg, selectedVariety), [selectedVariety, totalKg]);

  // The size part of a fresh form for a variety: zero for each of its crop's
  // active sizes, entered per size when the crop has sizes (Bell Peppers
  // always), else one total. Never carries another crop's sizes.
  function freshSizeState(
    varietyId: string,
    {
      sizeList = sizes,
      productList = products,
      varietyList = varieties
    }: { sizeList?: YieldSizeOption[]; productList?: ManualKgEntryProduct[]; varietyList?: ManualEntryVariety[] } = {}
  ): Pick<ManualKgEntryForm, "size_kg" | "size_pieces" | "by_size" | "unsized" | "total_kg" | "total_pieces"> {
    const productCode = varietyList.find((variety) => variety.id === varietyId)?.product_code;
    const product = productList.find((item) => item.code === productCode);
    const active = sizesForCrop(sizeList, productCode);
    return {
      size_kg: zeroSizeKgFields(active),
      size_pieces: zeroSizeKgFields(active),
      by_size: newHarvestBySize(product, active),
      unsized: "",
      total_kg: "",
      total_pieces: ""
    };
  }

  /**
   * Freshly loaded options: values already typed for a variety that is still
   * offered stay; anything else starts from the first variety's crop.
   */
  function applyLoadedOptions(options: Pick<ManualEntryOptions, "varieties" | "products" | "sizes">) {
    setForm((current) => {
      const hasCurrentVariety = options.varieties.some((variety) => variety.id === current.variety_id);
      const variety_id = hasCurrentVariety ? current.variety_id : (options.varieties[0]?.id ?? "");
      if (hasCurrentVariety && Object.keys(current.size_kg).length) {
        return current;
      }
      return {
        ...current,
        variety_id,
        ...freshSizeState(variety_id, { sizeList: options.sizes, productList: options.products, varietyList: options.varieties })
      };
    });
  }

  // A variety of another crop starts from that crop's sizes: values typed
  // for one crop's sizes are never carried over to another's.
  function changeVariety(varietyId: string) {
    const fromCrop = varieties.find((variety) => variety.id === form.variety_id)?.product_code;
    const toCrop = varieties.find((variety) => variety.id === varietyId)?.product_code;
    if (fromCrop === toCrop) {
      setForm((current) => ({ ...current, variety_id: varietyId }));
      return;
    }
    setEditingEntrySizes(null);
    setShowUnsizedField(false);
    setForm((current) => ({ ...current, variety_id: varietyId, ...freshSizeState(varietyId) }));
  }

  /** A blank new harvest for the variety (default: the first), this week, packed today. */
  function startNew(varietyId: string = varieties[0]?.id ?? "") {
    setError(null);
    setEditingId(null);
    setEditingUnit(null);
    setEditingEntrySizes(null);
    setShowUnsizedField(false);
    setForm({
      variety_id: varietyId,
      year: String(currentYear),
      week: String(getCurrentWeek(currentYear)),
      packed_date: localIsoDate(new Date()),
      average_fruit_weight_g: "",
      ...freshSizeState(varietyId)
    });
  }

  // An old harvest opens as it was recorded: per size if it has sizes (Bell
  // Peppers always), as one total if it was recorded as one, and in the unit
  // it was recorded in. No size breakdown is invented for a total, and an
  // amount recorded without a size keeps its own field so the total stays.
  function beginEdit(entry: RecordedEntry) {
    const productCode = entry.product_code ?? varieties.find((variety) => variety.id === entry.variety_id)?.product_code;
    const product = products.find((item) => item.code === productCode);

    if (isPieceEntry(entry)) {
      const entrySizes = entry.size_pieces ?? {};
      const bySize = Object.keys(entrySizes).length > 0;
      const fields = entrySizeFields(sizes, productCode ?? undefined, entrySizes);
      const unsized = bySize ? unsizedAmount(entry.total_pieces, entrySizes) : 0;
      setEditingId(entry.id);
      setEditingUnit("pcs");
      setEditingEntrySizes(entrySizes);
      setShowUnsizedField(unsized > 0);
      setForm({
        variety_id: entry.variety_id,
        year: String(entry.year),
        week: String(entry.week),
        packed_date: entry.packed_date ?? localIsoDate(new Date()),
        average_fruit_weight_g: "",
        size_kg: {},
        size_pieces: sizeFieldValues(fields, entrySizes),
        by_size: bySize,
        unsized: unsized > 0 ? String(unsized) : "",
        total_kg: "",
        total_pieces: String(entry.total_pieces)
      });
      setError(null);
      return;
    }

    const entrySizes = entry.size_kg ?? {};
    const bySize = entersSizes(product) || Object.keys(entrySizes).length > 0;
    const fields = entrySizeFields(sizes, productCode ?? undefined, entrySizes);
    // Bell Pepper totals are always their sizes' sum; only a crop whose sizes are optional keeps unsized kg.
    const unsized = bySize && !entersSizes(product) ? roundTo(unsizedAmount(entry.total_kg, entrySizes), 6) : 0;
    // A harvest entered in pounds opens in pounds (its stored kg shown as lb).
    const unit: WeightUnit = enteredUnitOf(entry) === "lb" ? "lb" : "kg";
    const sizeValues = sizeFieldValues(fields, entrySizes);
    if (unit === "lb") {
      for (const [id, value] of Object.entries(sizeValues)) sizeValues[id] = formAmount(Number(value), unit);
    }

    setEditingId(entry.id);
    setEditingUnit(unit);
    setEditingEntrySizes(entrySizes);
    setShowUnsizedField(unsized > 0);
    setForm({
      variety_id: entry.variety_id,
      year: String(entry.year),
      week: String(entry.week),
      packed_date: entry.packed_date ?? localIsoDate(new Date()),
      average_fruit_weight_g: entry.average_fruit_weight_g === null ? "" : String(entry.average_fruit_weight_g),
      size_kg: sizeValues,
      by_size: bySize,
      unsized: unsized > 0 ? formAmount(unsized, unit) : "",
      total_kg: entry.total_kg === null || entry.total_kg === undefined ? "" : formAmount(entry.total_kg, unit),
      total_pieces: ""
    });
    setError(null);
  }

  // The variety's harvest already recorded that week, in the same storage
  // (weight or pieces), fetched fresh so a just-changed year/week can't race.
  async function findExistingEntry(varietyId: string, year: number, week: number, unit: EntryUnit) {
    try {
      const res = await apiFetch(weekEntriesUrl(year, week, { withPieces: unit === "pcs" }));
      if (!res.ok) return null;
      const data = (await res.json()) as RecordedEntry[];
      return findExistingWeekEntry(data, varietyId, unit);
    } catch {
      return null;
    }
  }

  async function executeSubmit(payload: ManualEntrySavePayload): Promise<SubmitOutcome> {
    setSaving(true);
    const edited = editingId !== null;
    try {
      const { method, url } = manualKgEntrySaveTarget(editingId);
      const response = await apiFetch(url, { method, body: JSON.stringify(payload) });
      if (!response.ok) {
        let message = `${edited ? "Update" : "Save"} failed`;
        try {
          const body = (await response.json()) as { message?: string };
          if (body.message) message = body.message;
        } catch {
          // Ignore
        }
        throw new Error(message);
      }

      let message: string | null = null;
      try {
        const body = (await response.json()) as { message?: string };
        if (body.message) message = body.message;
      } catch {
        // Ignore
      }

      setEditingId(null);
      setEditingUnit(null);
      setEditingEntrySizes(null);
      setShowUnsizedField(false);
      setForm((current) => ({ ...current, average_fruit_weight_g: "", ...freshSizeState(current.variety_id) }));
      await onSaved?.({ payload, message, edited });
      return "saved";
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Failed to save yield entry");
      return "failed";
    } finally {
      setSaving(false);
    }
  }

  /**
   * Validates and saves the form. A new harvest for a variety and week that
   * already has one in the same storage is held in pendingAppend until the
   * page confirms (confirmAppend) or cancels (cancelAppend).
   */
  async function submit(): Promise<SubmitOutcome> {
    setError(null);
    const built = enterPieces
      ? buildPieceEntryPayload(form, formSizeFields)
      : buildManualKgEntryPayload(form, formSizeFields, selectedProduct, weightUnit);
    if (!built.ok) {
      setError(built.error);
      return "invalid";
    }
    const payload = built.payload;

    if (!editingId) {
      const existing = await findExistingEntry(payload.variety_id, payload.year, payload.week, formUnit);
      if (existing) {
        const varietyName = varieties.find((v) => v.id === payload.variety_id)?.name ?? "this variety";
        setPendingAppend({ varietyName, week: payload.week, year: payload.year, payload, unit: formUnit });
        return "confirm-append";
      }
    }

    return executeSubmit(payload);
  }

  async function confirmAppend(): Promise<SubmitOutcome> {
    if (!pendingAppend) return "invalid";
    const { payload } = pendingAppend;
    setPendingAppend(null);
    return executeSubmit(payload);
  }

  function cancelAppend() {
    setPendingAppend(null);
  }

  /** Leaves any edit: the form keeps its variety, year and week. */
  function clearEditing() {
    setEditingId(null);
    setEditingUnit(null);
    setEditingEntrySizes(null);
    setShowUnsizedField(false);
    setError(null);
  }

  return {
    form,
    setForm,
    editingId,
    formUnit,
    weightUnit,
    enterPieces,
    enterBySize,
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
    saving,
    error,
    setError,
    freshSizeState,
    applyLoadedOptions,
    changeVariety,
    startNew,
    beginEdit,
    submit,
    confirmAppend,
    cancelAppend,
    clearEditing
  };
}

export type ManualYieldEntry = ReturnType<typeof useManualYieldEntry>;
