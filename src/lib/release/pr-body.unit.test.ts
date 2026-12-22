import { describe, expect, it } from 'vitest';
import { fencedBlocks, findStamps, parseSections, proseLines, sectionsNamed, stripHtmlComments, withoutSections } from './pr-body';

const SHA = '0123456789abcdef0123456789abcdef01234567';

describe('reading a PR body for the hard gates', () => {
  it('removes HTML comments, so a template placeholder can never stand in for content', () => {
    expect(stripHtmlComments('a<!-- ## Proof\nHead: x -->b')).toBe('ab');
    expect(sectionsNamed('## Problem\nx\n<!-- ## Proof -->', 'Proof')).toEqual([]);
  });

  it('splits by heading, keeps subheadings inside their section, and ignores headings in fences', () => {
    const body = '## Proof\nline\n### Detail\nmore\n## Risk\nr\n```\n## Proof\n```\n';
    const sections = parseSections(body);
    expect(sections.map((s) => [s.title, s.level])).toEqual([['Proof', 2], ['Detail', 3], ['Risk', 2]]);
    expect(sections[0]!.text).toContain('### Detail');
    expect(sectionsNamed(body, 'Proof')).toHaveLength(1);
  });

  it('matches a section name case-insensitively with a parenthetical or dash note, never a longer word', () => {
    expect(sectionsNamed('## proof (on this head)\nx', 'Proof')).toHaveLength(1);
    expect(sectionsNamed('## **Proof** — fresh\nx', 'Proof')).toHaveLength(1);
    expect(sectionsNamed('## Proofreading\nx', 'Proof')).toEqual([]);
  });

  it('tracks CommonMark fences: a longer fence holds a shorter one, ~~~ is a fence, an inline triple backtick is not', () => {
    const text = 'a\n````\n```\ninner\n```\n````\nb\n~~~\ntilde\n~~~\nc ```x``` d';
    expect(proseLines(text).map((l) => l.line)).toEqual(['a', 'b', 'c ```x``` d']);
    expect(fencedBlocks(text).map((b) => b.lines)).toEqual([['```', 'inner', '```'], ['tilde']]);
  });

  it('an unclosed fence is still a block, and hides what follows from prose', () => {
    const text = 'before\n```text\n$ cmd\nout';
    expect(fencedBlocks(text)).toEqual([{ info: 'text', lines: ['$ cmd', 'out'] }]);
    expect(proseLines(text).map((l) => l.line)).toEqual(['before']);
  });

  it('reads Head stamps in prose only, and reports a short or placeholder value as malformed', () => {
    expect(findStamps(`Head: ${SHA}`)).toEqual({ shas: [SHA], malformed: [] });
    expect(findStamps(`- **Head:** \`${SHA.toUpperCase()}\``)).toEqual({ shas: [SHA], malformed: [] });
    expect(findStamps('Head: abc1234').malformed).toEqual(['abc1234']);
    expect(findStamps('Head: <unstamped: commit first, then re-run>').malformed).toHaveLength(1);
    expect(findStamps('Head:').malformed).toEqual(['(empty)']);
    expect(findStamps(`\`\`\`\nHead: ${SHA}\n\`\`\``)).toEqual({ shas: [], malformed: [] });
    expect(findStamps(`Head: ${SHA}ff`).shas).toEqual([]);
  });

  it('removes a named section through the next heading of the same level, nothing more', () => {
    const body = '## Proof\np\n## Self-review\ns1\n### sub\ns2\n## Risk\nr\n';
    expect(withoutSections(body, 'Self-review')).toBe('## Proof\np\n## Risk\nr\n');
    expect(withoutSections('## Proof\np', 'Self-review')).toBe('## Proof\np');
  });

  it('normalizes CRLF bodies', () => {
    expect(parseSections('## Proof\r\nHead: x\r\n')[0]!.text).toBe('Head: x\n');
  });
});
