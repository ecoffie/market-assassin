import { describe, expect, it } from 'vitest';
import { eventRowSource } from './event-source';

// Used by both /api/app/target-events and the federal_events MCP query. SBA calendar rows live in
// sam_events but are not SAM.gov notices.
describe('eventRowSource', () => {
  it('labels SBA calendar rows as sba, by source or by sba: notice id', () => {
    expect(eventRowSource({ source: 'official_calendar', notice_id: 'sba:86550' })).toBe('sba');
    expect(eventRowSource({ source: null, notice_id: 'sba:1' })).toBe('sba');
  });
  it('labels AI rows as ai and SAM or legacy null-source rows as sam', () => {
    expect(eventRowSource({ source: 'ai_web_search', notice_id: 'x' })).toBe('ai');
    expect(eventRowSource({ source: 'sam_gov', notice_id: 'abc' })).toBe('sam');
    expect(eventRowSource({ source: null, notice_id: 'abc' })).toBe('sam');
  });
});
