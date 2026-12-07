/**
 * robots.txt rules for the GAO protest collector. The collector reads gao.gov's robots.txt before any
 * other request and refuses to fetch a path it disallows. The crawl delay it honors is the larger of the
 * file's Crawl-delay and our own floor (420 s, the value GAO published when this was written).
 *
 * Matching follows RFC 9309: the group for the most specific matching user-agent wins (else `*`); within
 * it, the longest matching rule wins, and Allow wins a tie; `*` matches any run of characters and a
 * trailing `$` anchors the end. Crawl-delay is not in RFC 9309 but GAO publishes it, so we read it.
 */

export const MIN_CRAWL_DELAY_S = 420;

interface Rule { allow: boolean; pattern: string }
interface Group { agents: string[]; rules: Rule[]; crawlDelay: number | null }

export interface RobotsPolicy {
  /** True when `path` (path + query) may be fetched by our agent. */
  isAllowed(path: string): boolean;
  /** Seconds between requests: max(file's Crawl-delay for our group, MIN_CRAWL_DELAY_S). */
  crawlDelaySeconds: number;
  /** The user-agent group that applied ('*' when no specific group matched; null when none at all). */
  matchedAgent: string | null;
}

function parseGroups(text: string): Group[] {
  const groups: Group[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const field = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (field === 'user-agent') {
      if (!current || !lastWasAgent) { current = { agents: [], rules: [], crawlDelay: null }; groups.push(current); }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (field === 'allow' || field === 'disallow') {
      // An empty Disallow means "allow everything" and adds no rule.
      if (value) current.rules.push({ allow: field === 'allow', pattern: value });
    } else if (field === 'crawl-delay') {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) current.crawlDelay = n;
    }
  }
  return groups;
}

function patternMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const re = new RegExp('^' + body.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + (anchored ? '$' : ''));
  return re.test(path);
}

/** Parse robots.txt for `userAgent` (its product token, e.g. 'Mindy-Institute'). */
export function parseRobots(text: string, userAgent: string): RobotsPolicy {
  const groups = parseGroups(text);
  const token = userAgent.toLowerCase();
  let best: Group | null = null;
  let bestLen = -1;
  let matchedAgent: string | null = null;
  for (const g of groups) {
    for (const a of g.agents) {
      if (a !== '*' && token.includes(a) && a.length > bestLen) { best = g; bestLen = a.length; matchedAgent = a; }
    }
  }
  if (!best) {
    best = groups.find((g) => g.agents.includes('*')) ?? null;
    matchedAgent = best ? '*' : null;
  }
  // RFC 9309 §2.2.1: every group naming the matched agent is COMBINED (a file may split one agent's rules across
  // several groups). The strictest (largest) Crawl-delay among them wins.
  const mine = matchedAgent ? groups.filter((g) => g.agents.includes(matchedAgent!)) : [];
  const rules = mine.flatMap((g) => g.rules);
  const delays = mine.map((g) => g.crawlDelay).filter((d): d is number => typeof d === 'number');
  const delay = delays.length ? Math.max(...delays) : null;
  return {
    matchedAgent,
    crawlDelaySeconds: Math.max(MIN_CRAWL_DELAY_S, delay ?? 0),
    isAllowed(path: string): boolean {
      let winner: Rule | null = null;
      for (const r of rules) {
        if (!patternMatches(r.pattern, path)) continue;
        if (!winner || r.pattern.length > winner.pattern.length || (r.pattern.length === winner.pattern.length && r.allow)) winner = r;
      }
      return winner ? winner.allow : true;
    },
  };
}
