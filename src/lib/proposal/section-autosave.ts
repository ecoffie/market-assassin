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

/** Where an edit belongs. Captured when the edit is queued and kept through retries. */
export interface SectionSaveTarget {
  email: string;
  fileName: string;
}

export interface SectionAutosave {
  /** Record an edit for `target`; it is saved after `delayMs` without further edits to that section. */
  edit(id: string, text: string, target: SectionSaveTarget): void;
  /** Save every failed section again, now, to the target it was edited under. */
  retry(): void;
  /** Save everything pending now. Used when the page unmounts or the proposal changes. */
  flush(): void;
  /** Forget a section's pending and failed plain-text edits (another writer now owns it). */
  discard(id: string): void;
  /** Stop timers without saving. */
  dispose(): void;
}

interface Entry {
  id: string;
  text: string;
  target: SectionSaveTarget;
}

const keyOf = (id: string, t: SectionSaveTarget) => `${t.email}\u0000${t.fileName}\u0000${id}`;

export function createSectionAutosave(opts: {
  save: (id: string, text: string, target: SectionSaveTarget) => Promise<boolean>;
  onState: (state: SectionSaveState) => void;
  delayMs?: number;
}): SectionAutosave {
  const delay = opts.delayMs ?? 1500;
  const pending = new Map<string, Entry>();
  const failed = new Map<string, Entry>();
  const inflight = new Set<string>();
  const discarded = new Set<string>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const report = () => {
    if (failed.size) opts.onState('error');
    else if (inflight.size) opts.onState('saving');
    else if (pending.size) opts.onState('unsaved');
    else opts.onState('saved');
  };

  const run = async (key: string): Promise<void> => {
    clearTimeout(timers.get(key));
    timers.delete(key);
    // One save per section and target at a time, so an older save can never land after a newer one.
    if (inflight.has(key) || !pending.has(key)) return;
    const entry = pending.get(key)!;
    pending.delete(key);
    inflight.add(key);
    discarded.delete(key);
    report();
    let ok = false;
    try { ok = await opts.save(entry.id, entry.text, entry.target); } catch { ok = false; }
    inflight.delete(key);
    // A discard while the save was in flight means the editor now owns the section: do not resurrect it.
    const wasDiscarded = discarded.delete(key);
    // A newer edit supersedes this attempt either way; it is saved next.
    if (!ok && !pending.has(key) && !wasDiscarded) failed.set(key, entry);
    if (ok && !pending.has(key)) failed.delete(key);
    if (pending.has(key) && !timers.has(key)) { void run(key); return; }
    report();
  };

  return {
    edit(id, text, target) {
      const key = keyOf(id, target);
      pending.set(key, { id, text, target });
      failed.delete(key);
      clearTimeout(timers.get(key));
      timers.set(key, setTimeout(() => { void run(key); }, delay));
      report();
    },
    retry() {
      for (const [key, entry] of Array.from(failed)) {
        failed.delete(key);
        if (!pending.has(key)) pending.set(key, entry);
        void run(key);
      }
    },
    flush() {
      for (const key of Array.from(pending.keys())) void run(key);
    },
    discard(id) {
      let touched = false;
      for (const map of [pending, failed]) {
        for (const [key, entry] of Array.from(map)) {
          if (entry.id !== id) continue;
          map.delete(key);
          clearTimeout(timers.get(key));
          timers.delete(key);
          touched = true;
        }
      }
      for (const key of Array.from(inflight)) {
        if (key.endsWith(`\u0000${id}`)) { discarded.add(key); touched = true; }
      }
      if (touched) report();
    },
    dispose() {
      for (const t of Array.from(timers.values())) clearTimeout(t);
      timers.clear();
    },
  };
}
