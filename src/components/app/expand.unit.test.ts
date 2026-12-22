// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { expandFrom, collapseTo, EXPAND_NAME } from './motion';

type Doc = Document & { startViewTransition?: unknown };

function setMotion(reduce: boolean) {
  window.matchMedia = vi.fn().mockReturnValue({ matches: reduce }) as unknown as typeof window.matchMedia;
}

/** A fake View Transitions API that records the card's name when the browser would snapshot it. */
function fakeTransitions() {
  const seen: { before?: string; during?: string } = {};
  let card: HTMLElement | null = null;
  (document as Doc).startViewTransition = vi.fn((cb: () => void) => {
    seen.before = card?.style.viewTransitionName;
    cb();
    seen.during = card?.style.viewTransitionName;
    return { finished: Promise.resolve() };
  });
  return { seen, watch: (el: HTMLElement) => { card = el; } };
}

afterEach(() => {
  delete (document as Doc).startViewTransition;
  document.body.innerHTML = '';
});

describe('expandFrom / collapseTo', () => {
  it('without View Transitions support, just runs the update', () => {
    setMotion(false);
    const card = document.body.appendChild(document.createElement('div'));
    const update = vi.fn();
    expandFrom(card, update);
    collapseTo(card, update);
    expect(update).toHaveBeenCalledTimes(2);
    expect(card.style.viewTransitionName).toBe('');
  });

  it('with reduced motion, never starts a transition', () => {
    setMotion(true);
    const { watch } = fakeTransitions();
    const card = document.body.appendChild(document.createElement('div'));
    watch(card);
    const update = vi.fn();
    expandFrom(card, update);
    expect(update).toHaveBeenCalledTimes(1);
    expect((document as Doc).startViewTransition).not.toHaveBeenCalled();
  });

  it('expand: the card holds the shared name for the snapshot, then hands it to the detail view', async () => {
    setMotion(false);
    const { seen, watch } = fakeTransitions();
    const card = document.body.appendChild(document.createElement('div'));
    watch(card);
    const update = vi.fn();
    expandFrom(card, update);
    expect(update).toHaveBeenCalledTimes(1);
    expect(seen.before).toBe(EXPAND_NAME);
    expect(seen.during).toBe('');
    await Promise.resolve(); await Promise.resolve();
    expect(card.style.viewTransitionName).toBe('');
  });

  it('collapse: the card takes the name back after the detail view is gone, then clears it', async () => {
    setMotion(false);
    const { seen, watch } = fakeTransitions();
    const card = document.body.appendChild(document.createElement('div'));
    watch(card);
    const update = vi.fn();
    collapseTo(card, update);
    expect(update).toHaveBeenCalledTimes(1);
    expect(seen.before).toBe('');
    expect(seen.during).toBe(EXPAND_NAME);
    await Promise.resolve(); await Promise.resolve();
    expect(card.style.viewTransitionName).toBe('');
  });

  it('collapse with the card gone (filtered away, dismissed) still closes', () => {
    setMotion(false);
    fakeTransitions();
    const card = document.createElement('div'); // never attached
    const update = vi.fn();
    collapseTo(card, update);
    collapseTo(null, update);
    expect(update).toHaveBeenCalledTimes(2);
    expect((document as Doc).startViewTransition).not.toHaveBeenCalled();
  });

  it('if the browser throws starting a transition, the update still runs', () => {
    setMotion(false);
    (document as Doc).startViewTransition = vi.fn(() => { throw new Error('InvalidStateError'); });
    const card = document.body.appendChild(document.createElement('div'));
    const update = vi.fn();
    expandFrom(card, update);
    expect(update).toHaveBeenCalledTimes(1);
    expect(card.style.viewTransitionName).toBe('');
  });
});
