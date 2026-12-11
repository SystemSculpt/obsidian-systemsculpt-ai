import type { SearchResult } from "../embeddings/types";

export function normalizeSearchQuery(query: string): string {
  return query.toLowerCase().trim();
}

export function presentSearchTerms(terms: readonly string[], fields: readonly string[]): string[] {
  return terms.filter((term) => fields.some((field) => field.includes(term)));
}

export function refineSemanticSearchResults(query: string, results: SearchResult[]): SearchResult[] {
  const normalized = normalizeSearchQuery(query);
  const tokens = [...new Set(normalized.split(/\s+/)
    .map((token) => token.replace(/[^a-z0-9]/gi, ""))
    .filter((token) => token.length > 1))];
  if (tokens.length === 0) return results;

  return results.map((result) => {
    const haystack = `${result.path} ${result.metadata.title} ${result.metadata.excerpt}`.toLowerCase();
    const lexicalScore = haystack.includes(normalized)
      ? 1
      : presentSearchTerms(tokens, [haystack]).length / tokens.length;
    return {
      ...result,
      score: Math.min(1, 0.85 * result.score + 0.15 * lexicalScore),
      metadata: { ...result.metadata, lexicalScore },
    };
  }).sort((left, right) => right.score - left.score);
}
