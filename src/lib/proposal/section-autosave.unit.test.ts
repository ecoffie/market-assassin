import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSectionAutosave, sectionSaveLabel, type SectionSaveState } from './section-autosave';

function deferred() {
  let resolve!: (v: boolean) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<boolean>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('section autosave status', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2031-03-01T12:00:00Z')); });
  afterEach(() => { vi.useRealTimers(); });

  it('labels every state, and only "saved" says Saved', () => {
    expect(sectionSaveLabel('idle')).toBe('Edits save automatically');
    expect(sectionSaveLabel('unsaved')).toBe('Unsaved changes');
    expect(sectionSaveLabel('saving')).toBe('Saving…');
    expect(sectionSaveLabel('saved')).toBe('Saved');
    expect(sectionSaveLabel('error')).toBe('Not saved — retry');
  });

  it('goes unsaved → saving → saved only after the save call succeeds', async () => {
    const states: SectionSaveState[] = [];
    const d = deferred();
    const save = vi.fn(() => d.promise);
    const a = createSectionAutosave({ save, onState: s => states.push(s), delayMs: 1500 });
    a.edit('technical', 'one');
    a.edit('technical', 'one two');
    expect(states.at(-1)).toBe('unsaved');
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1500);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('technical', 'one two');
    expect(states.at(-1)).toBe('saving');
    expect(states).not.toContain('saved');
    d.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)).toBe('saved');
  });

  it('reports an error (never Saved) when the save fails, and retry saves the same text', async () => {
    const states: SectionSaveState[] = [];
    const save = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const a = createSectionAutosave({ save, onState: s => states.push(s), delayMs: 1500 });
    a.edit('management', 'draft text');
    await vi.advanceTimersByTimeAsync(1500);
    expect(states.at(-1)).toBe('error');
    expect(states).not.toContain('saved');
    a.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenLastCalledWith('management', 'draft text');
    expect(states.at(-1)).toBe('saved');
  });

  it('treats a thrown save (network down) as not saved', async () => {
    const states: SectionSaveState[] = [];
    const a = createSectionAutosave({ save: () => Promise.reject(new Error('offline')), onState: s => states.push(s) });
    a.edit('exec_summary', 'x');
    await vi.advanceTimersByTimeAsync(1500);
    expect(states.at(-1)).toBe('error');
  });

  it('never runs two saves for one section at once; the newest text is saved last', async () => {
    const first = deferred();
    const calls: string[] = [];
    const save = vi.fn((_id: string, text: string) => { calls.push(text); return calls.length === 1 ? first.promise : Promise.resolve(true); });
    const states: SectionSaveState[] = [];
    const a = createSectionAutosave({ save, onState: s => states.push(s), delayMs: 1500 });
    a.edit('technical', 'v1');
    await vi.advanceTimersByTimeAsync(1500);
    a.edit('technical', 'v2');
    await vi.advanceTimersByTimeAsync(1500);
    expect(calls).toEqual(['v1']);
    first.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual(['v1', 'v2']);
    expect(states.at(-1)).toBe('saved');
  });

  it('flush saves pending edits immediately', async () => {
    const save = vi.fn().mockResolvedValue(true);
    const a = createSectionAutosave({ save, onState: () => {}, delayMs: 1500 });
    a.edit('pricing', 'p');
    a.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledWith('pricing', 'p');
  });
});

describe('Proposals panel wiring', () => {
  it('autosaves plain-text section edits and no longer says edits are session-only', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = readFileSync(join(__dirname, '../../components/app/panels/ProposalsPanel.tsx'), 'utf8');
    expect(src).not.toContain('Edits live in this session only');
    expect(src).toContain('createSectionAutosave(');
    expect(src).toMatch(/sectionAutosaveRef\.current\?\.edit\(sectionType, text\)/);
    expect(src).toContain('sectionSaveLabel(sectionSaveState)');
  });
});
