// Product Libraries (A3b-1, migration 0179): the values the database accepts,
// with display names, and the server's similar-name matching. The database
// checks every value again; a test checks these lists match its constraints.

type Option = { value: string; label: string };
const opts = (pairs: [string, string][]): Option[] => pairs.map(([value, label]) => ({ value, label }));

export const LIBRARY_OPTIONS = {
  libraries: opts([
    ["crop_protection", "Crop protection"],
    ["biological", "Biologicals"]
  ]),
  categories: opts([
    ["insecticide", "Insecticide"],
    ["acaricide", "Acaricide (miticide)"],
    ["fungicide", "Fungicide"],
    ["bactericide", "Bactericide"],
    ["nematicide", "Nematicide"],
    ["herbicide", "Herbicide"],
    ["plant_growth_regulator", "Plant growth regulator"],
    ["adjuvant", "Adjuvant"],
    ["disinfectant", "Disinfectant"],
    ["molluscicide", "Molluscicide"],
    ["other", "Other"]
  ]),
  classifications: opts([
    ["conventional", "Conventional"],
    ["microbial", "Microbial"],
    ["biochemical", "Biochemical"],
    ["other", "Other"]
  ]),
  concentrationUnits: opts(
    (["g/L", "g/kg", "%w/w", "%w/v", "%v/v", "CFU/g", "CFU/mL", "spores/g", "IU/mg", "other"] as const).map((u) => [u, u])
  ),
  resistanceSchemes: opts([
    ["IRAC", "IRAC"],
    ["FRAC", "FRAC"],
    ["HRAC", "HRAC"]
  ]),
  registrationStatuses: opts([
    ["registered", "Registered"],
    ["discontinued", "Discontinued"],
    ["suspended", "Suspended"],
    ["cancelled", "Cancelled"],
    ["unknown", "Unknown"]
  ]),
  documentKinds: opts([
    ["label", "Label"],
    ["product_sheet", "Manufacturer product sheet"],
    ["safety_data_sheet", "Safety data sheet"],
    ["product_photo", "Product photo"],
    ["package_photo", "Package photo"],
    ["other", "Other"]
  ]),
  environments: opts([
    ["greenhouse", "Greenhouse"],
    ["outdoor", "Outdoor"],
    ["greenhouse_and_outdoor", "Greenhouse and outdoor"],
    ["other", "Other"]
  ]),
  rateUnits: opts([
    ["mL", "mL"],
    ["L", "L"],
    ["g", "g"],
    ["kg", "kg"],
    ["%", "%"],
    ["other", "Other"]
  ]),
  rateBases: opts([
    ["per_hectare", "per hectare"],
    ["per_acre", "per acre"],
    ["per_100m2", "per 100 m²"],
    ["per_m2", "per m²"],
    ["per_1000L_water", "per 1,000 L water"],
    ["per_100L_water", "per 100 L water"],
    ["per_L_water", "per L water"],
    ["per_plant", "per plant"],
    ["of_spray_solution", "of spray solution"],
    ["other", "other"]
  ]),
  applicationPeriods: opts([
    ["crop_cycle", "per crop cycle"],
    ["season", "per season"],
    ["year", "per year"],
    ["other", "other"]
  ]),
  cumulativeUnits: opts([
    ["mL", "mL"],
    ["L", "L"],
    ["g", "g"],
    ["kg", "kg"],
    ["other", "Other"]
  ]),
  cumulativeBases: opts([
    ["per_hectare", "per hectare"],
    ["per_acre", "per acre"],
    ["per_100m2", "per 100 m²"],
    ["per_m2", "per m²"],
    ["per_crop_cycle", "per crop cycle"],
    ["per_season", "per season"],
    ["per_year", "per year"],
    ["other", "other"]
  ]),
  organismTypes: opts([
    ["insect", "Insect"],
    ["mite", "Mite"],
    ["nematode", "Nematode"],
    ["other", "Other"]
  ]),
  situations: opts([
    ["preventative", "Preventative"],
    ["curative", "Curative"],
    ["both", "Preventative and curative"]
  ]),
  releaseUnits: opts([
    ["organisms", "organisms"],
    ["sachets", "sachets"],
    ["cards", "cards"],
    ["bottles", "bottles"],
    ["g", "g"],
    ["mL", "mL"],
    ["other", "other"]
  ]),
  releaseBases: opts([
    ["per_m2", "per m²"],
    ["per_100m2", "per 100 m²"],
    ["per_hectare", "per hectare"],
    ["per_plant", "per plant"],
    ["per_row_m", "per metre of row"],
    ["per_hotspot", "per hotspot"],
    ["other", "other"]
  ]),
  sizeUnits: opts([
    ["mL", "mL"],
    ["L", "L"],
    ["US_gal", "US gal"],
    ["g", "g"],
    ["kg", "kg"],
    ["lb", "lb"],
    ["count", "count"]
  ]),
  contentUnits: opts([
    ["organisms", "organisms"],
    ["g", "g"],
    ["mL", "mL"],
    ["other", "other"]
  ]),
  nameTypes: opts([
    ["alternate_trade_name", "Alternate trade name"],
    ["former_name", "Former name"]
  ]),
  authorities: [{ countryCode: "CA", authorityCode: "PMRA", name: "Pest Management Regulatory Agency (Health Canada)", numberLabel: "PCP registration number", numberPattern: "^[0-9]{1,6}$" }]
};

export const values = (list: Option[]) => new Set(list.map((o) => o.value));

// ── similar names (suggestions only; nothing is ever merged) ─────────────────

const LEGAL = /\b(inc|incorporated|ltd|limited|llc|llp|corp|corporation|co|company|gmbh|ag|sa|bv|nv|plc|ulc)\b/g;

/** Same rules as public.input_normalize_name. */
export function normalizeName(name: string): string {
  return name.toLowerCase().replace(/&/g, " and ").replace(LEGAL, " ").replace(/[^a-z0-9]+/g, "");
}

function trigrams(s: string): Set<string> {
  const padded = `  ${s} `;
  const out = new Set<string>();
  for (let i = 0; i < padded.length - 2; i++) out.add(padded.slice(i, i + 3));
  return out;
}

/** Dice similarity of two normalized names' trigrams (0..1). */
export function nameSimilarity(a: string, b: string): number {
  const na = normalizeName(a);
  const nb = normalizeName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ta = trigrams(na);
  const tb = trigrams(nb);
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return (2 * shared) / (ta.size + tb.size);
}

export const SIMILAR_NAME_THRESHOLD = 0.6;

/** True when two names are similar enough to need a duplicate review. */
export function namesLookAlike(a: string, b: string): boolean {
  const na = normalizeName(a);
  const nb = normalizeName(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const [short, long] = na.length <= nb.length ? [na, nb] : [nb, na];
  if (short.length >= 5 && long.startsWith(short)) return true;
  return nameSimilarity(a, b) >= SIMILAR_NAME_THRESHOLD;
}
