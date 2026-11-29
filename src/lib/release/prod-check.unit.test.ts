/** PR-declared production checks: grammar, safety (methods + hosts), evaluation, and the serving-deployment id. */
import { describe, expect, it } from 'vitest';
import { evaluateStep, extractDeploymentId, isFirewallResponse, parseProdChecks, readJsonPath, resolveTarget, tokenize } from './prod-check';

const block = (lines: string) => `## Production checks\n\n\`\`\`prod-check\n${lines}\n\`\`\`\n`;

describe('parseProdChecks', () => {
  it('reads the examples from the PR template', () => {
    const r = parseProdChecks(block([
      '# comment',
      'GET /prime-lookup -> 308 /prime-lookup.html -> 200',
      'GET /api/app/uei-check?email=probe@example.com → 401 contains "Strong authentication"',
      'GET /trust -> 200 !contains "Lorem ipsum"',
      'GET /api/health -> 200 json ok = true json status = "ok"',
      'HEAD https://mcp.getmindy.ai/mcp -> 401',
    ].join('\n')));
    expect(r.errors).toEqual([]);
    expect(r.hasBlock).toBe(true);
    expect(r.checks).toHaveLength(5);
    const [redirect, uei, trust, health, head] = r.checks;
    expect(redirect!.url).toBe('https://getmindy.ai/prime-lookup');
    expect(redirect!.steps).toEqual([
      { status: 308, location: 'https://getmindy.ai/prime-lookup.html', clauses: [] },
      { status: 200, location: null, clauses: [] },
    ]);
    expect(uei!.steps[0]!.clauses).toEqual([{ kind: 'contains', text: 'Strong authentication', negate: false }]);
    expect(trust!.steps[0]!.clauses[0]).toMatchObject({ negate: true });
    expect(health!.steps[0]!.clauses).toEqual([{ kind: 'json', path: 'ok', value: true }, { kind: 'json', path: 'status', value: 'ok' }]);
    expect(head).toMatchObject({ method: 'HEAD', url: 'https://mcp.getmindy.ai/mcp' });
  });

  it('reports the line number and reason for each bad line, and keeps the good ones', () => {
    const r = parseProdChecks(block([
      'POST /api/app/vault/identity -> 200',
      'GET https://evil.example.com/ -> 200',
      'GET http://getmindy.ai/ -> 200',
      'GET /x -> 200 -> 200',
      'GET /x -> abc',
      'GET /ok -> 200',
    ].join('\n')));
    expect(r.checks.map((c) => c.url)).toEqual(['https://getmindy.ai/ok']);
    expect(r.errors).toHaveLength(5);
    expect(r.errors[0]).toMatch(/^line 4: only GET and HEAD/);
    expect(r.errors[1]).toMatch(/Mindy|getmindy\.ai/);
    expect(r.errors[3]).toMatch(/must be a 3xx redirect/);
    expect(r.errors[4]).toMatch(/HTTP status/);
  });

  it('no block → hasBlock false; text outside blocks is ignored', () => {
    expect(parseProdChecks('GET /x -> 200').hasBlock).toBe(false);
    expect(parseProdChecks(null)).toEqual({ checks: [], errors: [], hasBlock: false });
  });
});

describe('safety', () => {
  it('only https on Mindy hosts, no credentials or ports', () => {
    expect(resolveTarget('/a?b=1')).toBe('https://getmindy.ai/a?b=1');
    expect(resolveTarget('https://mcp.getmindy.ai/mcp')).toBe('https://mcp.getmindy.ai/mcp');
    expect(resolveTarget('https://getmindy.ai.evil.com/')).toBeNull();
    expect(resolveTarget('https://user:pw@getmindy.ai/')).toBeNull();
    expect(resolveTarget('https://getmindy.ai:8443/')).toBeNull();
    expect(resolveTarget('//evil.example.com/x')).toBeNull();
  });
});

describe('evaluateStep', () => {
  const res = (over: Partial<{ status: number; location: string | null; body: string }> = {}) => ({ url: 'https://getmindy.ai/prime-lookup', status: 200, location: null, body: '', ...over });

  it('checks status and a relative Location against the expected absolute URL', () => {
    const [c] = parseProdChecks(block('GET /prime-lookup -> 308 /prime-lookup.html -> 200')).checks;
    expect(evaluateStep(c!.steps[0]!, res({ status: 308, location: '/prime-lookup.html' }))).toEqual([]);
    expect(evaluateStep(c!.steps[0]!, res({ status: 404 }))).toEqual(['status 404, expected 308', 'Location (none), expected https://getmindy.ai/prime-lookup.html']);
  });

  it('contains / !contains / json, with readable failures', () => {
    const [c] = parseProdChecks(block('GET /api/x -> 200 contains "ok" !contains "error" json a.b[1] = 2')).checks;
    expect(evaluateStep(c!.steps[0]!, res({ body: '{"ok":1,"a":{"b":[1,2]}}' }))).toEqual([]);
    expect(evaluateStep(c!.steps[0]!, res({ body: '{"error":1,"a":{"b":[1,3]}}' }))).toEqual([
      'body does not contain "ok"',
      'body contains "error", expected it not to',
      'json a.b[1] = 3, expected 2',
    ]);
    expect(evaluateStep(c!.steps[0]!, res({ body: '<html>ok</html>' }))).toEqual(['json a.b[1]: response is not JSON']);
  });
});

describe('helpers', () => {
  it('tokenize keeps quoted strings with escapes', () => {
    expect(tokenize('200 contains "a \\"b\\" c" json x = 1')).toEqual(['200', 'contains', '"a "b" c', 'json', 'x', '=', '1']);
    expect(() => tokenize('contains "open')).toThrow(/unterminated/);
  });
  it('readJsonPath distinguishes missing from null', () => {
    expect(readJsonPath({ a: null }, 'a')).toEqual({ found: true, value: null });
    expect(readJsonPath({ a: {} }, 'a.b')).toEqual({ found: false, value: undefined });
  });
  it('extracts the Vercel deployment id from served HTML', () => {
    expect(extractDeploymentId('<html data-dpl-id="dpl_AZ915WRfLR86DCVeK6uou3dFRsiL" lang="en">')).toBe('dpl_AZ915WRfLR86DCVeK6uou3dFRsiL');
    expect(extractDeploymentId('<html>')).toBeNull();
  });
});

describe('firewall responses', () => {
  it('x-vercel-mitigated marks a response the app did not give', () => {
    expect(isFirewallResponse({ mitigated: 'challenge' })).toBe(true);
    expect(isFirewallResponse({ mitigated: null })).toBe(false);
    expect(isFirewallResponse({})).toBe(false);
  });
});
