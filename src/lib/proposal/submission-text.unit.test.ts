// @vitest-environment jsdom
/**
 * Exported proposals must be submission-ready: no "Generated <date> via Mindy" line in the body and
 * no citation markers. A customer had to strip both by hand before submitting to the government.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { stripCitationMarkers } from './submission-text';
import { buildDocx } from './export-document';

const MARKED =
  'Our team has delivered 14 cloud migrations[1] on schedule.² We hold FedRAMP Moderate<sup>3</sup> and '
  + 'meet NIST 800-53 [2, 4] controls^5 across [1-3] programs.[^6] See 【7†source】 too.\n\n'
  + '[^6]: https://example.com/source';

const MARKER = /\[\d|\[\^|<sup|[¹²³⁰⁴-⁹]|\^\d|【/;

describe('stripCitationMarkers', () => {
  it('removes every citation shape and leaves clean prose', () => {
    const out = stripCitationMarkers(MARKED);
    expect(out).not.toMatch(MARKER);
    expect(out).not.toContain('example.com');
    expect(out).toContain('Our team has delivered 14 cloud migrations on schedule. We hold FedRAMP Moderate and meet NIST 800-53 controls across programs. See too.');
  });

  it('keeps bracketed placeholders, numbers and normal spacing untouched', () => {
    const text = 'Contract [Contract Number], value $2.5M, 3 years. Section 5.2 : [Insert CPARS rating].';
    expect(stripCitationMarkers(text)).toBe(text);
  });
});

describe('stripCitationMarkers keeps measurement exponents (Codex #3186)', () => {
  it('keeps superscript and caret exponents after a unit or a digit', () => {
    const spec = 'Slab area 500 m², tank 200 m³, density 2.4 kg/m³, accel 9.8 m/s², 200 m^3 and 10^6 cycles, 10⁶ hours, 1,200 sq ft².';
    expect(stripCitationMarkers(spec)).toBe(spec);
  });

  it('still strips a superscript or caret citation glued to a word or punctuation', () => {
    expect(stripCitationMarkers('We delivered 14 migrations¹ and met every milestone.² Data^3 shows it.'))
      .toBe('We delivered 14 migrations and met every milestone. Data shows it.');
  });
});

describe('server .docx export route (src/app/api/app/proposal/export/route.ts)', () => {
  const src = readFileSync(join(__dirname, '../../app/api/app/proposal/export/route.ts'), 'utf8');

  it('writes no "via Mindy" line into the document body', () => {
    expect(src).not.toMatch(/via Mindy/);
    expect(src).not.toMatch(/text: `Generated \$\{/);
  });

  it('runs every drafted section through the citation stripper', () => {
    expect(src).toMatch(/function paragraphsFromMarkdown[\s\S]{0,400}stripCitationMarkers\(md\)/);
  });
});

describe('editor Word export (buildDocx)', () => {
  it('exports body text with no citation markers, given a section with markers', async () => {
    const html = '<p>Our team has delivered 14 cloud migrations[1] on schedule.² FedRAMP Moderate[^3] held.</p>'
      + '<ul><li>NIST 800-53 controls [2, 4]</li></ul>';
    const blob = await buildDocx({
      title: 'Technical Volume',
      sections: [{ label: 'Technical Approach', html }],
      font: 'times',
      fontSize: 12,
      loadImage: async () => null,
    });
    const bytes = await new Promise<Uint8Array>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer));
      r.onerror = () => reject(r.error);
      r.readAsArrayBuffer(blob);
    });
    const JSZip = (await import('jszip')).default;
    const xml = await (await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string');
    const text = xml.replace(/<[^>]+>/g, '');
    expect(text).toContain('Our team has delivered 14 cloud migrations on schedule.');
    expect(text).toContain('NIST 800-53 controls');
    expect(text).not.toMatch(MARKER);
    expect(text).not.toContain('via Mindy');
  });
});

describe('editor export cleans citations across formatted runs (Codex #3186)', () => {
  const docText = async (html: string) => {
    const blob = await buildDocx({ title: 'T', sections: [{ label: 'S', html }], font: 'times', fontSize: 12, loadImage: async () => null });
    const bytes = await new Promise<Uint8Array>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer));
      r.onerror = () => reject(r.error);
      r.readAsArrayBuffer(blob);
    });
    const JSZip = (await import('jszip')).default;
    return (await (await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string'));
  };

  it('drops a footnote definition whose source text is formatted', async () => {
    const xml = await docText('<p>Body text stays.</p><p>[^1]: <em>Source title</em> https://example.com/src</p>');
    const text = xml.replace(/<[^>]+>/g, '');
    expect(text).toContain('Body text stays.');
    expect(text).not.toContain('Source title');
    expect(text).not.toContain('example.com');
  });

  it('removes a marker split across formatting and keeps the formatting of the prose', async () => {
    const xml = await docText('<p>We hold <strong>FedRAMP Moderate</strong><em>[</em>1] today.</p><ul><li>NIST <em>controls [2</em>, 4]</li></ul>');
    const text = xml.replace(/<[^>]+>/g, '');
    expect(text).toContain('We hold FedRAMP Moderate today.');
    expect(text).toContain('NIST controls');
    expect(text).not.toMatch(/\[|\]/);
    // "FedRAMP Moderate" is still bold in the exported Word file.
    expect(xml).toMatch(/<w:b\/>[\s\S]{0,400}FedRAMP Moderate/);
  });
});
