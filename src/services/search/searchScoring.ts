import { normalizeSearchQuery, presentSearchTerms } from "./SearchLexicalSignals";

interface ScoringContext {
  searchTerms: string[];
  originalQuery: string;
  searchPath?: string;
}

export interface ScoredResult {
  file: string;
  path: string;
  score: number;
  matchDetails: {
    keywordsFound: string[];
    keywordsMissing: string[];
    matchLocations: ('filename' | 'path' | 'content' | 'metadata' | 'graph')[];
    reasoning: string;
    entityMatches?: unknown[];
    semanticSimilarity?: number;
  };
  contexts?: unknown[];
  created?: string;
  modified?: string;
  fileSize?: number;
}

interface FormattedScoredResult {
  file: string;
  path: string;
  score: number;
  reasoning: string;
  keywordsFound: string[];
  keywordsMissing: string[];
  contexts?: unknown[];
  created?: string;
  modified?: string;
  fileSize?: number;
}

export interface FormattedScoredResults {
  results: FormattedScoredResult[];
  totalFound: number;
  searchSummary: {
    topScore: number;
    averageScore: number;
    confidenceLevel: "high" | "medium" | "low";
  };
  metaInfo?: unknown[];
  truncated?: boolean;
  notice?: string;
}

export function extractSearchTerms(query: string): string[] {
  const terms = normalizeSearchQuery(query)
    .split(/[\s\-_]+/)
    .filter(term => term.length > 0);
  
  const variations: string[] = [];
  
  variations.push(...terms);
  
  if (terms.length > 1) {
    variations.push(terms.map((t, i) => 
      i === 0 ? t : t.charAt(0).toUpperCase() + t.slice(1)
    ).join(''));
    
    variations.push(terms.map(t => 
      t.charAt(0).toUpperCase() + t.slice(1)
    ).join(''));
  }
  
  if (terms.length > 1) {
    variations.push(terms.join('_'));
  }
  
  if (terms.length > 1) {
    variations.push(terms.join('-'));
  }
  
  return [...new Set(variations)];
}

export function calculateScore(
  filePath: string,
  content: string | undefined,
  context: ScoringContext
): ScoredResult {
  const filename = filePath.split('/').pop() || '';
  const lowerFilename = filename.toLowerCase();
  const pathParts = filePath.toLowerCase().split('/');
  const lowerContent = content?.toLowerCase() || '';
  
  let score = 0;
  const keywordsFound: string[] = [];
  const matchLocations: ('filename' | 'path' | 'content')[] = [];
  const reasons: string[] = [];
  
  for (const term of context.searchTerms) {
    const lowerTerm = term.toLowerCase();
    let termFound = false;
    
    if (lowerFilename.includes(lowerTerm)) {
      score += 40;
      termFound = true;
      if (!matchLocations.includes('filename')) {
        matchLocations.push('filename');
      }
      reasons.push(`"${term}" in filename (+40)`);
    }
    
    if (pathParts.some(part => part.includes(lowerTerm))) {
      score += 20;
      termFound = true;
      if (!matchLocations.includes('path')) {
        matchLocations.push('path');
      }
      reasons.push(`"${term}" in path (+20)`);
    }
    
    if (lowerContent.includes(lowerTerm)) {
      score += 10;
      termFound = true;
      if (!matchLocations.includes('content')) {
        matchLocations.push('content');
      }
      reasons.push(`"${term}" in content (+10)`);
    }
    
    if (termFound && !keywordsFound.includes(term)) {
      keywordsFound.push(term);
    }
  }
  
  const originalTerms = normalizeSearchQuery(context.originalQuery)
    .split(/[\s\-_]+/)
    .filter(t => t.length > 0);
  
  const foundOriginalTerms = presentSearchTerms(originalTerms, [lowerFilename, ...pathParts, lowerContent]);
  
  if (foundOriginalTerms.length === originalTerms.length && originalTerms.length > 1) {
    score += 30;
    reasons.push(`All original terms found (+30)`);
  }
  
  if (content && content.toLowerCase().includes(context.originalQuery.toLowerCase())) {
    score += 20;
    reasons.push(`Exact phrase match (+20)`);
  }
  
  score = Math.min(100, Math.max(0, score));
  
  const keywordsMissing = originalTerms.filter(term => 
    !keywordsFound.map(k => k.toLowerCase()).includes(term.toLowerCase())
  );
  
  return {
    file: filename,
    path: filePath,
    score,
    matchDetails: {
      keywordsFound,
      keywordsMissing,
      matchLocations,
      reasoning: reasons.join(', ')
    }
  };
}

export function sortByScore(results: ScoredResult[]): ScoredResult[] {
  return results.sort((a, b) => b.score - a.score);
}

export function formatScoredResults(
  results: ScoredResult[],
  maxResults: number = 25
): FormattedScoredResults {
  const topResults = results.slice(0, maxResults);
  
  return {
    results: topResults.map(r => ({
      file: r.file,
      path: r.path,
      score: r.score,
      reasoning: r.matchDetails.reasoning,
      keywordsFound: r.matchDetails.keywordsFound,
      keywordsMissing: r.matchDetails.keywordsMissing,
      contexts: r.contexts,
      created: r.created,
      modified: r.modified,
      fileSize: r.fileSize
    })),
    totalFound: results.length,
    searchSummary: {
      topScore: topResults[0]?.score || 0,
      averageScore: topResults.length > 0 
        ? Math.round(topResults.reduce((sum, r) => sum + r.score, 0) / topResults.length)
        : 0,
      confidenceLevel: topResults[0]?.score >= 70 ? 'high' : 
                      topResults[0]?.score >= 40 ? 'medium' : 'low'
    }
  };
}
