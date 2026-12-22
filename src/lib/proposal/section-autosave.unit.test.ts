import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSectionAutosave, sectionSaveLabel, type SectionSaveState, type SectionSaveTarget } from './section-autosave';

const T1: SectionSaveTarget = { email: 'a@x.com', fileName: 'RFP One.pdf' };
const T2: SectionSaveTarget = { email: 'a@x.com', fileName: 'RFP Two.pdf' };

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
    a.edit('technical', 'one', T1);
    a.edit('technical', 'one two', T1);
    expect(states.at(-1)).toBe('unsaved');
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1500);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('technical', 'one two', T1);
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
    a.edit('management', 'draft text', T1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(states.at(-1)).toBe('error');
    expect(states).not.toContain('saved');
    a.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenLastCalledWith('management', 'draft text', T1);
    expect(states.at(-1)).toBe('saved');
  });

  it('treats a thrown save (network down) as not saved', async () => {
    const states: SectionSaveState[] = [];
    const a = createSectionAutosave({ save: () => Promise.reject(new Error('offline')), onState: s => states.push(s) });
    a.edit('exec_summary', 'x', T1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(states.at(-1)).toBe('error');
  });

  it('never runs two saves for one section at once; the newest text is saved last', async () => {
    const first = deferred();
    const calls: string[] = [];
    const save = vi.fn((_id: string, text: string, _t: SectionSaveTarget) => { calls.push(text); return calls.length === 1 ? first.promise : Promise.resolve(true); });
    const states: SectionSaveState[] = [];
    const a = createSectionAutosave({ save, onState: s => states.push(s), delayMs: 1500 });
    a.edit('technical', 'v1', T1);
    await vi.advanceTimersByTimeAsync(1500);
    a.edit('technical', 'v2', T1);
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
    a.edit('pricing', 'p', T1);
    a.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledWith('pricing', 'p', T1);
  });

  it('keeps the proposal an edit was typed under, so a retry after switching proposals goes to the old file', async () => {
    const save = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const a = createSectionAutosave({ save, onState: () => {}, delayMs: 1500 });
    a.edit('technical', 'text for one', T1);
    await vi.advanceTimersByTimeAsync(1500);
    // The user opens proposal two and clicks "Not saved — retry".
    a.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith('technical', 'text for one', T1);
    for (const call of save.mock.calls) expect(call[2]).not.toEqual(T2);
  });

  it('flushing at a proposal switch saves the queued edit to the proposal it was typed in', async () => {
    const save = vi.fn().mockResolvedValue(true);
    const a = createSectionAutosave({ save, onState: () => {}, delayMs: 1500 });
    a.edit('technical', 'old proposal text', T1);
    a.flush();
    a.edit('technical', 'new proposal text', T2);
    await vi.advanceTimersByTimeAsync(1500);
    expect(save.mock.calls).toEqual([
      ['technical', 'old proposal text', T1],
      ['technical', 'new proposal text', T2],
    ]);
  });

  it('discard drops a failed plain-text edit so retry cannot overwrite newer editor content', async () => {
    const save = vi.fn().mockResolvedValue(false);
    const states: SectionSaveState[] = [];
    const a = createSectionAutosave({ save, onState: s => states.push(s), delayMs: 1500 });
    a.edit('technical', 'older plain text', T1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(states.at(-1)).toBe('error');
    a.discard('technical');
    expect(states.at(-1)).toBe('saved');
    save.mockClear();
    a.retry();
    await vi.advanceTimersByTimeAsync(1500);
    expect(save).not.toHaveBeenCalled();
  });

  it('discard cancels a pending edit and a save already in flight does not become a failure', async () => {
    const d = deferred();
    const save = vi.fn(() => d.promise);
    const a = createSectionAutosave({ save, onState: () => {}, delayMs: 1500 });
    a.edit('pricing', 'p1', T1);
    await vi.advanceTimersByTimeAsync(1500);
    a.edit('pricing', 'p2', T1);
    a.discard('pricing');
    d.resolve(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(save).toHaveBeenCalledTimes(1);
    save.mockClear();
    a.retry();
    await vi.advanceTimersByTimeAsync(1500);
    expect(save).not.toHaveBeenCalled();
  });
});

describe('Proposals panel wiring', () => {
  it('autosaves plain-text section edits and no longer says edits are session-only', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = readFileSync(join(__dirname, '../../components/app/panels/ProposalsPanel.tsx'), 'utf8');
    expect(src).not.toContain('Edits live in this session only');
    expect(src).toContain('createSectionAutosave(');
    expect(src).toMatch(/sectionAutosaveRef\.current\?\.edit\(sectionType, text, \{ email: sectionSaveCtx\.current\.email/);
    expect(src).toMatch(/sectionAutosaveRef\.current\?\.discard\(id\)/);
    expect(src).toContain('onSectionSaved={onEditorSectionSaved}');
    expect(src).not.toMatch(/const \{ email: who, fileName \} = sectionSaveCtx\.current/);
    expect(src).toContain('sectionSaveLabel(sectionSaveState)');
  });
});
