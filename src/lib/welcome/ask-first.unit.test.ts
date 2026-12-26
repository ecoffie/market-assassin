import { describe, it, expect } from 'vitest';
import { CHAT_DRAFT_KEY, stashChatDraft, takeChatDraft } from './ask-first';

function mem() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); }, m };
}

describe('the chat draft handoff', () => {
  it('is read once', () => {
    const s = mem();
    stashChatDraft(s, 'What can I bid on right now?');
    expect(s.m.get(CHAT_DRAFT_KEY)).toBe('What can I bid on right now?');
    expect(takeChatDraft(s)).toBe('What can I bid on right now?');
    expect(takeChatDraft(s)).toBeNull();
  });
  it('never stores a blank draft, and survives unavailable storage', () => {
    const s = mem();
    stashChatDraft(s, '  ');
    expect(s.m.size).toBe(0);
    const throwing = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); }, removeItem: () => { throw new Error('x'); } };
    expect(() => stashChatDraft(throwing, 'q')).not.toThrow();
    expect(takeChatDraft(throwing)).toBeNull();
    expect(takeChatDraft(null)).toBeNull();
  });
});
