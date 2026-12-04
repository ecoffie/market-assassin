/**
 * Which source a sam_events row came from. SBA calendar rows (source 'official_calendar', notice_id
 * 'sba:…') are not SAM.gov notices and must not be labeled as one. Legacy rows with a null source are SAM.
 */
export function eventRowSource(row: { source?: string | null; notice_id?: string | null }): 'sam' | 'sba' | 'ai' {
  if (row.source === 'ai_web_search') return 'ai';
  if (row.source === 'official_calendar' || String(row.notice_id ?? '').startsWith('sba:')) return 'sba';
  return 'sam';
}
