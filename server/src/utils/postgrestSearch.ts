/**
 * Build a PostgREST `.or()` filter that matches `term` (case-insensitive,
 * substring) in any of `columns`, without letting the term change the filter.
 *
 * The term is reduced to letters, digits, spaces and a few punctuation marks
 * common in names and codes, capped in length, and placed inside a quoted
 * value, so characters that PostgREST treats as syntax (commas, parentheses,
 * quotes, backslashes, colons, `*`) and LIKE wildcards (`%`) cannot appear.
 * Returns null when nothing searchable remains.
 */
export function ilikeAnyFilter(columns: string[], term: string, maxLength = 100): string | null {
  const cleaned = term
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N} \-_.#/&+']/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength)
    .trim();
  if (!cleaned) return null;
  return columns.map((column) => `${column}.ilike."%${cleaned}%"`).join(",");
}
