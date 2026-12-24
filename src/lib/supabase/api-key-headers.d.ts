export function isOpaqueSupabaseKey(key: string | null | undefined): boolean;

export function supabaseRestHeaders(
  key: string | null | undefined,
  extra?: Record<string, string>,
): Record<string, string>;

export function withOpaqueKeyFetch(
  supabaseKey: string | null | undefined,
  baseFetch?: typeof fetch,
): typeof fetch;
