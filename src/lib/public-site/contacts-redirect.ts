/**
 * Where the retired /contacts page sends a visitor. It forwards ONLY `email` (the activation flow on /briefings reads
 * it) and drops every other query param, so legacy links like /contacts?reset=success cannot pass anything into the
 * app. Kept as a page (not a next.config redirect) because a config redirect forwards the whole query string.
 */
export function contactsRedirectTarget(params: { get(name: string): string | null }): string {
  const email = (params.get('email') || '').trim();
  return email ? `/briefings?email=${encodeURIComponent(email)}` : '/briefings';
}
