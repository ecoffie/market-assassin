/**
 * Proposal bid gates: the prompt that derives GO/NO-GO eliminators from a solicitation, and the call settings. Moved
 * out of src/app/api/app/proposal/bid-gates/route.ts unchanged, so scripts/eval-bid-models.mts runs the exact
 * production request. src/lib/evals/bid-models-prompts.unit.test.ts pins the bytes.
 */
/** The callLLM settings the route sends (job 'reasoning', json). maxTokens is the ceiling #3331's guard checks. */
export const BID_GATES_CALL = { maxTokens: 1200, temperature: 0.1, maxInputChars: 40000 } as const;

export const BID_GATES_DERIVE_PROMPT = `You are reading a federal solicitation to find the GO/NO-GO eliminators that would actually DISQUALIFY a typical small-business bidder — the things where a "No" is both LIKELY and FATAL. Extract ONLY concrete, opportunity-specific eliminators that genuinely separate qualified from unqualified bidders:
- Required SPECIALTY licenses / certifications a bidder might NOT have (e.g. specific state electrical license, security clearance, ISO cert) — NOT generic ones.
- Minimum past-performance with real thresholds (e.g. "3 similar projects over $1M in the last 5 years" — quote the real numbers).
- BONDING that requires real capacity (bid bond %, payment/performance bonds on large-dollar work) — bonding capacity genuinely eliminates undercapitalized bidders.
- Mandatory site visit a bidder must attend to be eligible.
- Key personnel minimums (e.g. "PM with 10 years + PE license").

ALSO flag these high-stakes PREREQUISITES — you must ALREADY HOLD them to bid, and many don't:
- CMMC certification (Cybersecurity Maturity Model Certification) at the required level — a hard gate for DoD work touching CUI.
- Contract VEHICLE requirements: must you already hold a GSA Schedule / MAS, a specific IDIQ, GWAC, MAC, BPA, SEWP, OASIS, 8(a) STARS, etc.? If the work is a task order OFF an existing vehicle, only current holders can bid.
- Active facility/personnel SECURITY CLEARANCE at a required level.
- A specific SIN (Special Item Number) under a Schedule.

DO NOT include near-universal requirements that almost everyone already satisfies — these are NOT eliminators, skip them entirely:
- SAM.gov / SAM registration (everyone bidding is registered)
- Being a small business / meeting the size standard (already handled separately)
- Generic "submit a complete proposal" / "acknowledge amendments" / standard FAR reps & certs
- General/commercial liability insurance at ORDINARY amounts (e.g. $100K–$2M per occurrence) — Eric's rule: "you won't be bidding if you didn't already have it." It is NOT a differentiator. ONLY surface insurance if it is a SPECIALTY type many lack (pollution/environmental, professional/E&O for A-E, marine, aviation) OR an unusually high amount (>$5M) that signals real risk capacity.
- Standard wage determinations / SCA / Davis-Bacon compliance (applies to everyone on that work)

Return ONLY JSON: {"gates":[{"question":"a yes/no question phrased for the bidder","detail":"the specific requirement, with real numbers/names from the text","source":"the clause or section if visible"}]}
If nothing rises to a real eliminator, return {"gates":[]}. Quote REAL specifics — never generic placeholders. Aim for 2-4 high-signal gates, not a long checklist.`;
