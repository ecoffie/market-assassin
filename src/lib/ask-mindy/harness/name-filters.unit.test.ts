import { describe, it, expect } from 'vitest';
import { falseNameFlag, dropFalseNameFlags } from './name-filters';
import { claimViolations } from './index';

/** P4d false-alarm filters for the name-family checks. Synthetic records only. */

const EV = '{"title":"O&M SERVICES TSIF FREEDOM CENTER","office":"MICC FORT BRAGG","awardee":"RIVER STONE LLC"}';
const flag = (kind: string, text: string) => `${kind} not in the tool results: ${text}`;

describe('falseNameFlag: each filter', () => {
  it('category: a kind-of-work phrase with no organisation head is a description', () => {
    expect(falseNameFlag(flag('name', 'Facilities Support Services'), '', EV, EV)).toBe('category');
    expect(falseNameFlag(flag('name', 'Key Product Service Codes'), '', EV, EV)).toBe('category');
  });
  it('category never drops a kind-of-work phrase the answer states as the company holding the work (Codex P2)', () => {
    const rs = '{"awardee":"River Stone LLC"}';
    for (const a of ['Integrated Technical Services is the incumbent.', 'The contract was awarded to Integrated Technical Services.',
      'Incumbent: **Integrated Technical Services**', 'Integrated Technical Services won the last award.',
      'Integrated Technical Services is a subcontractor on it.', 'Team with Integrated Technical Services on the recompete.',
      'Vendor: Integrated Technical Services', 'Contractor: Integrated Technical Services', 'Sub: Integrated Technical Services',
      'The incumbent is Integrated Technical Services.',
      '[Integrated Technical Services](https://example.com) is the incumbent.',
      'The incumbent is [Integrated Technical Services](https://example.com).', 'The incumbent is _Integrated Technical Services_.']) {
      expect(falseNameFlag(flag('name', 'Integrated Technical Services'), a, rs, rs)).toBeNull();
    }
    expect(falseNameFlag(flag('name', 'Integrated Technical Services'), 'They buy Integrated Technical Services every year.', rs, rs)).toBe('category');
  });
  it('orderfree never combines words from two listed entries (; or ,), and never applies to a program (Codex)', () => {
    const ev = '{"programs":"Orion Training Program; Vega Research Program"}';
    expect(falseNameFlag(flag('name', 'Orion Research Program'), 'Contact the Orion Research Program.', ev, ev)).toBeNull();
    const ev2 = '{"sites":"Orion Training Center; Vega Research Center"}';
    expect(falseNameFlag(flag('name', 'Orion Research Center'), '', ev2, ev2)).toBeNull();
    const ev3 = '{"sites":"Orion Training Center, Vega Research Center"}';
    expect(falseNameFlag(flag('name', 'Orion Research Center'), 'Contact the Orion Research Center.', ev3, ev3)).toBeNull();
    // Words gathered from across a sentence are not a reworded title (Codex review of #3489).
    const ev4 = '{"description":"Vega Training Center supports the Orion mission"}';
    expect(falseNameFlag(flag('name', 'Orion Training Center'), 'Contact the Orion Training Center.', ev4, ev4)).toBeNull();
    // Nor from two entities joined by "and" (Codex review of #3489).
    const ev5 = '{"sites":"Vega Research Center and Orion Training Center"}';
    expect(falseNameFlag(flag('name', 'Orion Research Center'), 'Contact the Orion Research Center.', ev5, ev5)).toBeNull();
    // Nor across a sentence end, while an abbreviation inside one name does not split it (Codex review of #3489).
    const ev6 = '{"sites":"Vega Research Center. Orion Training Center"}';
    expect(falseNameFlag(flag('name', 'Orion Research Center'), 'Contact the Orion Research Center.', ev6, ev6)).toBeNull();
    const ev7 = '{"site":"Support Center Ft. Orion"}';
    expect(falseNameFlag(flag('name', 'Ft. Orion Support Center'), '', ev7, ev7)).toBe('orderfree');
  });
  it('title never excuses an invented installation or program named in it (Codex)', () => {
    expect(falseNameFlag(flag('name', 'Market Report for Federal Training Base'), '', '{}', '{}')).toBeNull();
    expect(falseNameFlag(flag('name', 'Market Report for Community Living Program'), '', '{}', '{}')).toBeNull();
  });
  it('category never drops a phrase ending in an organisation head', () => {
    expect(falseNameFlag(flag('name', 'Facilities Support Office'), '', EV, EV)).toBeNull();
    expect(falseNameFlag(flag('name', 'Mission and Installation Contracting Command'), '', EV, EV)).toBeNull();
    // Installations and programs are organisations too (Codex P2 on #3489).
    expect(falseNameFlag(flag('name', 'Federal Training Base'), '', '{}', '{}')).toBeNull();
    expect(falseNameFlag(flag('name', 'Community Living Program'), '', '{}', '{}')).toBeNull();
    // A trailing work tag doesn't hide the head (Codex review of #3489).
    expect(falseNameFlag(flag('name', 'Federal Training Base HVAC'), 'Contact the Federal Training Base HVAC team.', '{}', '{}')).toBeNull();
    expect(falseNameFlag(flag('name', 'Market Report for Federal Training Base HVAC'), '', '{}', '{}')).toBeNull();
  });
  it('title: a document title built from grounded or generic parts', () => {
    const g = `${EV}\nMy company is Larkspur Field Services LLC`;
    expect(falseNameFlag(flag('name', 'Market Report for Larkspur Field Services LLC'), '', EV, g)).toBe('title');
    expect(falseNameFlag(flag('name', 'Market Report for Larkspur Field Services LLC'), '', EV, EV)).toBeNull();
  });
  it('orderfree: a reworded notice title whose words are all in one short field', () => {
    expect(falseNameFlag(flag('name', 'O&M Services TSIF Freedom Center'), '', EV, EV)).toBe('orderfree');
  });
  it('orderfree never grounds a company with a legal suffix in another order', () => {
    expect(falseNameFlag(flag('name', 'Stone River LLC'), '', EV, EV)).toBeNull();
    const ev = '{"awardee":"RIVER STONE CORPORATION","other":"RIVER STONE COMPANY"}';
    const sv = '{"awardee":"RIVER STONE SERVICES"}';
    expect(falseNameFlag(flag('name', 'Stone River Services'), '', sv, sv)).toBeNull();
    // Every company suffix names.ts knows counts (Codex P2: Holdings).
    const ho = '{"awardee":"River Stone Holdings"}';
    expect(falseNameFlag(flag('name', 'Stone River Holdings'), '', ho, ho)).toBeNull();
    for (const n of ['Stone River Corporation', 'Stone River Company', 'Stone River Incorporated', 'Stone River Co']) {
      expect(falseNameFlag(flag('name', n), '', ev, ev)).toBeNull();
    }
  });
  it('a person flag is never order-free; an office or name is never grounded across two records', () => {
    const ev = 'John Smith (Contracting Officer); Jane Doe (Specialist)';
    expect(falseNameFlag('person not in the tool results: John Doe', '', ev, ev)).toBeNull();
    const ev2 = '{"office":"Small Business Office","site":"Fort Hood"}\n{"office":"Contracting Office","site":"Fort Bragg"}';
    expect(falseNameFlag('office not named in the tool results: Small Business Office at Fort Bragg', '', ev2, ev2)).toBeNull();
    expect(falseNameFlag(flag('name', 'Small Business Office at Fort Bragg'), '', ev2, ev2)).toBeNull();
  });
  it('orderfree ignores long description fields', () => {
    const long = `{"description":"${'filler words '.repeat(20)}freedom center tsif services"}`;
    expect(falseNameFlag(flag('name', 'Freedom Center TSIF Services'), '', long, long)).toBeNull();
  });
  it('shout: an all-caps word in a run of three all-caps words is emphasis', () => {
    const answer = '### ONE QUESTION TO SHARPEN THE HUNT\nWhat do you sell?';
    expect(falseNameFlag(flag('acronym', 'SHARPEN'), answer, EV, EV)).toBe('shout');
    // The same acronym in a claim elsewhere keeps the flag (Codex review of #3489).
    const both = '### ONE QUESTION TO SHARPEN THE HUNT\nContact the SHARPEN office for awards.';
    expect(falseNameFlag(flag('acronym', 'SHARPEN'), both, '{}', '{}')).toBeNull();
  });
  it('shout keeps an acronym in a comma list or in prose', () => {
    expect(falseNameFlag(flag('acronym', 'OSDBU'), 'Call the OSDBU, OSBP, SBA offices.', EV, EV)).toBeNull();
    expect(falseNameFlag(flag('acronym', 'DISO'), 'Ask the DISO about it.', EV, EV)).toBeNull();
    expect(falseNameFlag(flag('acronym', 'NWD'), 'Contact the USACE NWD POC.', EV, EV)).toBeNull();
  });
  it('alias: a renamed installation is grounded by its other name', () => {
    expect(falseNameFlag(flag('name', 'Fort Liberty'), '', EV, EV)).toBe('alias');
    expect(falseNameFlag(flag('name', 'Fort Cavazos'), '', EV, EV)).toBeNull();
    const co = '{"awardee":"Fort Bragg Services LLC","office":"MICC FORT BRAGG"}';
    expect(falseNameFlag(flag('name', 'Fort Liberty Services LLC'), '', co, co)).toBeNull();
    expect(falseNameFlag(flag('name', 'Fort Liberty Services'), '', co, co)).toBeNull();
    const fh = '{"awardee":"Fort Bragg Holdings"}';
    expect(falseNameFlag(flag('name', 'Fort Liberty Holdings'), '', fh, fh)).toBeNull();
    // Trailing status or state tags don't hide the company ending (Codex review of #3489).
    for (const [ev, n] of [['Fort Bragg Services SDVOSB', 'Fort Liberty Services SDVOSB'], ['Fort Bragg Services TX', 'Fort Liberty Services TX']]) {
      const e = `{"awardee":"${ev}"}`;
      expect(falseNameFlag(flag('name', n), `${n} is the incumbent.`, e, e)).toBeNull();
    }
    const lee = '{"office":"FORT LEE CONTRACTING"}';
    expect(falseNameFlag(flag('name', 'Fort Gregg-Adams'), '', lee, lee)).toBe('alias');
    expect(falseNameFlag(flag('name', 'Fort Leeds Depot'), '', lee, lee)).toBeNull();
  });
  it('identifier and vehicle flags are never touched', () => {
    expect(falseNameFlag('identifier not in the tool results: W912XX26R0001', '', EV, EV)).toBeNull();
    expect(falseNameFlag('vehicle not named in the tool results: OASIS+', '', EV, EV)).toBeNull();
  });
  it('an invented office stays flagged', () => {
    expect(falseNameFlag(flag('name', 'Fort Worth District'), '', EV, EV)).toBeNull();
  });
});

describe('Neon review follow-ups on #3489', () => {
  it('shout: a heading with lower-case prose is not emphasis', () => {
    expect(falseNameFlag(flag('acronym', 'NWD'), '### Contact the USACE NWD POC', '{}', '{}')).toBeNull();
    expect(falseNameFlag(flag('acronym', 'SHARPEN'), '## ONE QUESTION TO SHARPEN THE HUNT', '{}', '{}')).toBe('shout');
  });
  it('orderfree: and / & / or after a word outside the name ends the run', () => {
    for (const j of ['and', '&', 'or']) {
      const ev = `{"sites":"Vega Research Facility ${j} Orion Training Center"}`;
      expect(falseNameFlag(flag('name', 'Orion Research Center'), 'Contact the Orion Research Center.', ev, ev)).toBeNull();
    }
    // A conjunction joining two of the name's own words still runs on.
    const ev = '{"title":"O&M Services for TSIF & Freedom Center"}';
    expect(falseNameFlag(flag('name', 'Freedom Center O&M Services for TSIF'), '', ev, ev)).toBe('orderfree');
  });
  it('orderfree: two places in one field never make a third', () => {
    const ev = '{"sites":"Fort Bragg / Camp Lejeune"}';
    expect(falseNameFlag(flag('name', 'Camp Bragg'), 'Work at Camp Bragg.', ev, ev)).toBeNull();
    const ok = '{"site":"Camp Lejeune Base Operations"}';
    expect(falseNameFlag(flag('name', 'Base Operations Camp Lejeune'), '', ok, ok)).toBe('orderfree');
  });
  it('title: two named parts from different records are never excused together', () => {
    const ev = '{"office":"Contracting Division"}\n{"site":"Fort Bragg"}';
    expect(falseNameFlag(flag('name', 'Market Report for Contracting Division of Fort Bragg'), '', ev, ev)).toBeNull();
    // One grounded organisation whose own name holds "of" is still one part (Codex review of #3508).
    for (const org of ['Office of Naval Research', 'Army Corps of Engineers']) {
      const e = `{"agency":"${org}"}`;
      expect(falseNameFlag(flag('name', `Market Report for ${org}`), '', e, e)).toBe('title');
    }
  });
  it('a verbless appositive states a company, and jv / pc are legal words', () => {
    const rs = '{"awardee":"River Stone LLC"}';
    for (const a of ['Integrated Technical Services (incumbent) holds it.', '**Integrated Technical Services** — incumbent',
      'Integrated Technical Services: prime contractor', 'Integrated Technical Services - the incumbent']) {
      expect(falseNameFlag(flag('name', 'Integrated Technical Services'), a, rs, rs)).toBeNull();
    }
    for (const sfx of ['JV', 'PC']) {
      const ev = `{"awardee":"River Stone ${sfx}"}`;
      expect(falseNameFlag(flag('name', `Stone River ${sfx}`), '', ev, ev)).toBeNull();
    }
  });
});

describe('dropFalseNameFlags + claimViolations', () => {
  it('drops only the false alarms', () => {
    const out = dropFalseNameFlags([flag('name', 'Fort Liberty'), flag('name', 'Fort Worth District')], '', EV, EV);
    expect(out).toEqual([flag('name', 'Fort Worth District')]);
  });
  it('claimViolations: Fort Liberty passes when the results say Fort Bragg; Fort Worth District is still caught', () => {
    const calls = [{ tool: 'find_opportunities', result_excerpt: EV }];
    const q = 'Find facilities work for me.';
    const ok = claimViolations(q, 'other', 'Work at Fort Liberty is bought by MICC Fort Bragg.', calls);
    expect(ok.some((v) => v.includes('Fort Liberty'))).toBe(false);
    const bad = claimViolations(q, 'other', 'Contact the Fort Worth District about it.', calls);
    expect(bad.some((v) => v.includes('Fort Worth District'))).toBe(true);
    const base = claimViolations(q, 'other', 'Contact the Federal Training Base.', [{ tool: 'find_opportunities', result_excerpt: '{}' }]);
    expect(base.some((v) => v.includes('Federal Training Base'))).toBe(true);
  });
});
