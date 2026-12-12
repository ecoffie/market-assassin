/**
 * Grades one SEO enrichment paragraph against the opportunity it describes (used by
 * scripts/eval-seo-enrich-model.mts to compare models before a swap). Pure.
 *
 * The prompt's contract (src/lib/seo/enrich.ts): 2–4 sentences, ~50–80 words, facts from the input ONLY. So:
 *   - usable: 40–800 characters (the same guard generateOppSummary applies before it stores a summary);
 *   - invented numbers: any number in the paragraph (amounts, years, codes, counts) that does not appear in the input;
 *   - words: reported, so a model that writes far past ~80 words is visible.
 */
export interface EnrichGrade {
  usable: boolean;
  words: number;
  inventedNumbers: string[];
}

const NUMBER = /\d[\d,]*(?:\.\d+)?/g;

function numbersIn(text: string): Set<string> {
  return new Set((text.match(NUMBER) ?? []).map((n) => n.replace(/,/g, '').replace(/\.0+$/, '')));
}

export function gradeEnrichment(paragraph: string | null, input: string): EnrichGrade {
  const p = (paragraph ?? '').trim();
  const known = numbersIn(input);
  const invented = [...numbersIn(p)].filter((n) => !known.has(n));
  return {
    usable: p.length >= 40 && p.length <= 800,
    words: p ? p.split(/\s+/).length : 0,
    inventedNumbers: invented,
  };
}
