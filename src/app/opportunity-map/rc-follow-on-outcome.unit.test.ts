/**
 * Maps recompete drawer "Follow-on" row (follow-on-outcome.ts): presentation only. The outcome rides the existing
 * recompete-detail fetch; the row shows a verified kept/lost label, or "Follow-on not established yet" once the end date
 * has passed, and nothing for a contract still running with no verified outcome.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const routeSrc = readFileSync(join(__dirname, 'route.ts'), 'utf8');
function fn(name: string): string {
  const start = routeSrc.indexOf(`function ${name}(`);
  expect(start).toBeGreaterThan(-1);
  const open = routeSrc.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < routeSrc.length; i++) {
    if (routeSrc[i] === '{') depth++;
    else if (routeSrc[i] === '}') { depth--; if (depth === 0) return routeSrc.slice(start, i + 1); }
  }
  throw new Error('unbalanced');
}

const esc = 'function esc(s){ return (s==null?"":String(s)).replace(/[&<>"]/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;"}[c]; }); }';
function paint(o: Record<string, unknown>, oc: unknown): string {
  const box = { innerHTML: 'stale' };
  const doc = { getElementById: (id: string) => (id === 'rcOutcomeBox' ? box : null) };
  new Function('document', 'window', `${esc}; ${fn('paintRecompeteOutcome')}; paintRecompeteOutcome(arguments[2], arguments[3]);`)(doc, {}, o, oc);
  return box.innerHTML;
}

describe('Maps recompete drawer follow-on outcome', () => {
  it('rides the recompete-detail fetch with the contract number and UEI (no new round)', () => {
    const load = fn('loadRecompeteIntel');
    expect(load).toContain("'&piid='+encodeURIComponent(o.sol||'')+'&uei='+encodeURIComponent(o.uei||'')");
    expect(load).toContain('paintRecompeteOutcome(o,x&&x.follow_on_outcome);');
    expect((load.match(/fetch\(/g) || []).length).toBe(1);
    expect(fn('recompeteRender')).toContain('<div id="rcOutcomeBox" data-testid="rc-follow-on-outcome"></div>');
  });

  it('a running contract with an unknown outcome shows nothing', () => {
    expect(paint({ exp: '2999-01-01' }, { status: 'unknown', label: 'Follow-on not established yet' })).toBe('');
  });

  it('a passed end date with an unknown outcome reads "not established yet", never "not recompeted"', () => {
    const html = paint({ exp: '2020-01-01' }, { status: 'unknown', label: 'Follow-on not established yet' });
    expect(html).toContain('Follow-on not established yet');
    expect(html.toLowerCase()).not.toMatch(/not recompeted|no follow-on/);
  });

  it('a verified outcome shows its label, escaped', () => {
    expect(paint({ exp: '2999-01-01' }, { status: 'lost', label: 'Lost to A&B <Co>' })).toContain('Lost to A&amp;B &lt;Co&gt;');
    expect(paint({ exp: '2020-01-01' }, { status: 'kept', label: 'Kept by the incumbent' })).toContain('Kept by the incumbent');
  });

  it('no outcome in the response shows nothing', () => {
    expect(paint({ exp: '2020-01-01' }, undefined)).toBe('');
  });
});
