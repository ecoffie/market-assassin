import { describe, it, expect } from 'vitest';
import { extractStructuredIntent } from './intent';

const residual = (q: string) => extractStructuredIntent(q).residual;

describe('customer framing is stripped before concept classification (search-plan eval)', () => {
  it('"I sell X and want to sell to Y": the capability stays, the buyer is still extracted', () => {
    const i = extractStructuredIntent('I sell janitorial services and want to sell to the VA');
    expect(i.residual).toBe('janitorial services');
    expect(i.agencies.map((a) => a.resolveAs)).toEqual(['VA']);
    expect(i.stripped).toEqual(expect.arrayContaining(['i sell', 'and want to sell to']));
  });
  it('"want to work with Y" is a clause, not a capability', () => {
    const i = extractStructuredIntent('I sell cybersecurity services and want to work with SOCOM');
    expect(i.residual).toBe('cybersecurity services');
    expect(i.agencies.map((a) => a.resolveAs)).toEqual(['SOCOM']);
  });
  it('question frames: "where\'s the money for", "who buys"', () => {
    expect(residual("Where's the money for HVAC maintenance?")).toBe('hvac maintenance');
    expect(residual('Who buys commercial roofing in the federal government?')).toBe('commercial roofing federal government'); // connective filler goes once a frame was stripped
  });
  it('stacked frames with a separating comma collapse to the capability (one alternative, not two)', () => {
    expect(residual('Help me, where do I start? I do landscaping.')).toBe('landscaping');
  });
  it('"help me" alone leaves nothing to search for', () => {
    expect(residual('help me')).toBe('');
  });
  it('"coming up" and the words of an extracted set-aside are not capabilities', () => {
    const r = extractStructuredIntent('HVAC maintenance contracts coming up for recompete in Texas');
    expect(r.residual).toBe('hvac maintenance');
    expect(r.horizonHint).toBe('recompete');
    const w = extractStructuredIntent('women-owned small business set-asides for translation services');
    expect(w.setAsides).toEqual(['wosb']);
    expect(w.residual).toBe('translation services');
  });
  it('frame words that are the capability are kept', () => {
    expect(residual('help desk support')).toBe('help desk support');
    expect(residual('money transmitter services')).toBe('money transmitter services');
    expect(residual('surplus property sales')).toBe('surplus property sales');
    expect(residual('set aside compliance consulting')).toBe('set aside compliance consulting'); // no set-aside extracted
    expect(residual('janitorial services for the VA where do I start')).not.toBe('');
  });
  it('"want to work IN VA" is a place (Virginia), never the VA agency (Codex on #3060)', () => {
    const i = extractStructuredIntent('I sell janitorial services and want to work in VA');
    expect(i.states).toEqual(['VA']);
    expect(i.agencies).toEqual([]);
    expect(i.residual).toBe('janitorial services');
  });
  it('"Where is the money in VA for HVAC maintenance?" keeps the Virginia filter (Codex on #3060)', () => {
    const i = extractStructuredIntent('Where is the money in VA for HVAC maintenance?');
    expect(i.states).toEqual(['VA']);
    expect(i.agencies).toEqual([]);
    expect(i.residual).toMatch(/hvac maintenance/);
  });
  it('set-aside words that are part of the CAPABILITY stay; the set-aside mention itself is stripped (Codex on #3060)', () => {
    const c = extractStructuredIntent('WOSB set-aside compliance consulting');
    expect(c.setAsides.length).toBeGreaterThan(0);
    expect(c.residual).toMatch(/set.?aside compliance consulting/);
    const m = extractStructuredIntent('HUBZone set-asides for translation services');
    expect(m.residual).toBe('translation services');
    const e = extractStructuredIntent('janitorial WOSB set-asides');
    expect(e.residual).toBe('janitorial');
  });
});

