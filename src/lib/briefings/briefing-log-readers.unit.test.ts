/**
 * briefing_log holds sent, failed and skipped rows, and on a Monday a customer can have a weekly row and a daily row on
 * the same date. So a reader that ignores the status counts a skip as a send, and an update by customer and date alone
 * can mark a skipped weekly row as sent. This reads every use of the table in the app.
 */
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const files = execFileSync('git', ['ls-files', 'src'], { encoding: 'utf8' }).split('\n').filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
const uses = files.flatMap((file) => {
  const src = readFileSync(file, 'utf8');
  return [...src.matchAll(/\.from\('briefing_log'\)/g)].map((m) => {
    // The statement, without comments, up to the `;` or `,` that ends it at the outer level.
    const code = src.slice(m.index).replace(/\/\/.*$/gm, '');
    let depth = 0, end = 0;
    for (; end < code.length; end++) {
      const c = code[end];
      if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) { if (--depth < 0) break; }
      else if (depth === 0 && (c === ';' || c === ',')) break;
    }
    return { file, chain: code.slice(0, end) };
  });
});

describe('every use of briefing_log tells a send from a skip', () => {
  it('finds the uses', () => { expect(uses.length).toBeGreaterThan(30); });

  it('an update by customer and date names the briefing type', () => {
    const loose = uses.filter((u) => u.chain.includes('.update(') && u.chain.includes(".eq('briefing_date'") && !u.chain.includes(".eq('briefing_type'"));
    expect(loose.map((u) => u.file)).toEqual([]);
  });

  it('a read filters on delivery_status or returns it', () => {
    const blind = uses.filter((u) => u.chain.includes('.select(') && !u.chain.includes('delivery_status'));
    expect(blind.map((u) => u.file)).toEqual([]);
  });
});
