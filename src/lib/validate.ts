export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

/**
 * Strip HTML-like tags and enforce max length.
 */
export function sanitizeString(input: unknown, maxLength: number = 500): string {
  if (typeof input !== 'string') return '';
  return input.replace(/<[^>]*>/g, '').slice(0, maxLength);
}

/**
 * Validate report generation inputs from the POST body.
 */
export function validateReportInputs(body: Record<string, unknown>): ValidationResult {
  const errors: string[] = [];

  const inputs = body.inputs as Record<string, unknown> | undefined;
  const selectedAgencies = body.selectedAgencies as unknown[];

  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) {
    errors.push('inputs object is required');
  } else {
    // Alternative searches ("Remove Business Type Filter", "Keep Business Type Only",
    // "Remove All Filters") legitimately clear businessType and/or naicsCode; allow
    // omitted/empty filter fields while rejecting non-string values.
    if (inputs.businessType !== undefined && inputs.businessType !== null && typeof inputs.businessType !== 'string') {
      errors.push('inputs.businessType must be a string');
    }
    if (inputs.naicsCode !== undefined && inputs.naicsCode !== null && typeof inputs.naicsCode !== 'string') {
      errors.push('inputs.naicsCode must be a string');
    }
    if (inputs.pscCode !== undefined && inputs.pscCode !== null && typeof inputs.pscCode !== 'string') {
      errors.push('inputs.pscCode must be a string');
    }
  }

  if (!Array.isArray(selectedAgencies) || selectedAgencies.length === 0) {
    errors.push('selectedAgencies must be a non-empty array');
  } else if (selectedAgencies.length > 50) {
    errors.push('selectedAgencies cannot exceed 50 items');
  }

  return { valid: errors.length === 0, errors };
}
