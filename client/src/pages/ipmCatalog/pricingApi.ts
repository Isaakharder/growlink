import { apiFetch } from "../../lib/api";

// Negotiated prices (A4a). Amounts are decimal strings from and to the server
// and are never turned into JavaScript numbers, so nothing is rounded here.

export type Currency = "CAD" | "USD" | "EUR";

export type PriceEntry = {
  id: string;
  optionId: string;
  effectiveFrom: string;
  year: number;
  kind: "price" | "correction" | "withdrawal";
  amount: string | null;
  currency: Currency | null;
  package: { versionId: string; packageKey: string; sizeValue: string | null; sizeUnit: string | null; containerType: string | null; organisms: string | null };
  perUnit: { unit: "L" | "kg" | "item"; amount: string } | null;
  perMillionOrganisms: string | null;
  replacesEntryId: string | null;
  source: "manual" | "copied" | "imported";
  copiedFromEntryId: string | null;
  copiedFrom: { year: number; effectiveFrom: string; amount: string | null; currency: Currency | null } | null;
  confirmed: boolean;
  note: string | null;
  reason: string | null;
  createdByName: string;
  createdAt: string;
};

export type HistoryEntry = PriceEntry & { inForce: boolean; confirmation: { byName: string; at: string } | null };

export type PriceItem = {
  optionId: string;
  productId: string;
  library: "crop_protection" | "biological";
  tradeName: string | null;
  displayName: string | null;
  productStatus: string;
  enabled: boolean;
  optionStatus: "active" | "inactive";
  preferred: boolean;
  supplierId: string | null;
  supplierName: string | null;
  supplierProductCode: string | null;
  packageKey: string | null;
  package: { sizeValue: string | null; sizeUnit: string | null; containerType: string | null } | null;
  entries: PriceEntry[];
  firstPriceFrom: string | null;
  unconfirmed: number;
};

export type PriceYear = {
  year: number;
  currentYear: number;
  today: string;
  defaultCurrency: Currency;
  currencies: Currency[];
  items: PriceItem[];
};

export type PriceInput = { effectiveFrom: string; amount: string; currency: Currency; note?: string | null; replacesEntryId?: string; reason?: string };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(`/api/ipm/pricing${path}`, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { message?: string }).message ?? "Prices couldn't be loaded. Please try again.");
  return body as T;
}

const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export const pricingApi = {
  year: (year?: number) => request<PriceYear>(year ? `?year=${year}` : ""),
  history: (optionId: string) => request<{ entries: HistoryEntry[] }>(`/options/${encodeURIComponent(optionId)}/history`),
  save: (optionId: string, input: PriceInput) => request<{ entry: PriceEntry }>(`/options/${encodeURIComponent(optionId)}/prices`, post(input)),
  withdraw: (entryId: string, reason: string) => request<{ entry: PriceEntry }>(`/entries/${encodeURIComponent(entryId)}/withdraw`, post({ reason })),
  confirm: (entryIds: string[]) => request<{ confirmed: number }>("/confirm", post({ entryIds }))
};

/** Same rule as the server: up to 10 digits, at most 4 decimals, above zero. */
export function amountProblem(raw: string): string | null {
  const t = raw.trim();
  if (!t) return "Enter the price.";
  if (!/^(?:0|[1-9]\d{0,9})(?:\.\d{1,4})?$/.test(t)) return "Use digits with at most 4 decimals, without symbols or separators.";
  if (/^0(?:\.0+)?$/.test(t)) return "A price must be above zero.";
  return null;
}

/** "1234567.5" → "1,234,567.50": grouping and at least 2 decimals, by string only. */
export function formatAmount(amount: string): string {
  const [whole, frac = ""] = amount.split(".");
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${frac.padEnd(2, "0")}`;
}

export function money(amount: string | null, currency: string | null): string {
  return amount && currency ? `${currency} ${formatAmount(amount)}` : "—";
}

export function packageLabel(p: { sizeValue: string | null; sizeUnit: string | null; containerType: string | null } | null): string {
  if (!p) return "No package";
  const unit = p.sizeUnit === "count" ? "items" : p.sizeUnit === "US_gal" ? "US gal" : p.sizeUnit;
  const size = p.sizeValue ? `${p.sizeValue} ${unit ?? ""}`.trim() : "";
  return [size, p.containerType].filter(Boolean).join(" ") || "Package";
}
