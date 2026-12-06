/**
 * Feature-usage pattern matching on whole tokens, not substrings: 'map' matches the panel 'map' and the surface
 * 'opportunity-map' but not '/sitemap'; 'team' does not match 'teaming'. A token boundary is the start or end of the
 * text, or any character outside [a-z0-9_] (so '-', '/', ' ' and '.' all separate tokens).
 * Shared by the feature-usage dashboard and the INT-004 classifier probe, so the two can never disagree.
 */
const cache = new Map<string, RegExp>();

export function matchesFeaturePattern(text: string, pattern: string): boolean {
  let re = cache.get(pattern);
  if (!re) {
    re = new RegExp(`(^|[^a-z0-9_])${pattern.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9_])`);
    cache.set(pattern, re);
  }
  return re.test(text.toLowerCase());
}
