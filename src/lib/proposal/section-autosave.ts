/**
 * Autosave for the plain-text section editor on the Proposals "tools" page.
 *
 * Before this, typing in that textarea changed React state only (the page even said
 * "Edits live in this session only"), so a reload lost the work and the user saw no
 * save button. Edits now go through the same save path as the Word-style editor
 * (POST /api/app/proposal/drafts), debounced per section, and the page shows the
 * real result of that call. 'saved' is only ever reported after `save` resolved true.
 */

export type SectionSaveState = 'idle' | 'unsaved' | 'saving' | 'saved' | 'error';

export function sectionSaveLabel(state: SectionSaveState): string {
  switch (state) {
    case 'saving': return 'Saving…';
    case 'saved': return 'Saved';
    case 'unsaved': return 'Unsaved changes';
    case 'error': return 'Not saved — retry';
    default: return 'Edits save automatically';
  }
}

export interface SectionAutosave {
  /** Record an edit; it is saved after `delayMs` without further edits to that section. */
  edit(id: string, text: string): void;
  /** Save every failed section again, now. */
  retry(): void;
  /** Save everything pending now (used when the page unmounts). */
  flush(): void;
  /** Stop timers without saving. */
  dispose(): void;
}

export function createSectionAutosave(opts: {
  save: (id: string, text: string) => Promise<boolean>;
  onState: (state: SectionSaveState) => void;
  delayMs?: number;
}): SectionAutosave {
  const delay = opts.delayMs ?? 1500;
  const pending = new Map<string, string>();
  const failed = new Map<string, string>();
  const inflight = new Set<string>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const report = () => {
    if (failed.size) opts.onState('error');
    else if (inflight.size) opts.onState('saving');
    else if (pending.size) opts.onState('unsaved');
    else opts.onState('saved');
  };

  const run = async (id: string): Promise<void> => {
    clearTimeout(timers.get(id));
    timers.delete(id);
    // One save per section at a time, so an older save can never land after a newer one.
    if (inflight.has(id) || !pending.has(id)) return;
    const text = pending.get(id)!;
    pending.delete(id);
    inflight.add(id);
    report();
    let ok = false;
    try { ok = await opts.save(id, text); } catch { ok = false; }
    inflight.delete(id);
    // A newer edit supersedes this attempt either way; it is saved next.
    if (!ok && !pending.has(id)) failed.set(id, text);
    if (ok && !pending.has(id)) failed.delete(id);
    if (pending.has(id) && !timers.has(id)) { void run(id); return; }
    report();
  };

  return {
    edit(id, text) {
      pending.set(id, text);
      failed.delete(id);
      clearTimeout(timers.get(id));
      timers.set(id, setTimeout(() => { void run(id); }, delay));
      report();
    },
    retry() {
      for (const [id, text] of Array.from(failed)) {
        failed.delete(id);
        if (!pending.has(id)) pending.set(id, text);
        void run(id);
      }
    },
    flush() {
      for (const id of Array.from(pending.keys())) void run(id);
    },
    dispose() {
      for (const t of Array.from(timers.values())) clearTimeout(t);
      timers.clear();
    },
  };
}
