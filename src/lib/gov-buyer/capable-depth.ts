/** Award-history failures leave capable depth unmeasured, even when a census exists. */
export function measuredCapableDepth(result: { capableDepth: number; dataDegraded?: boolean } | null | undefined): number | null {
  return result && !result.dataDegraded ? result.capableDepth : null;
}
