/**
 * Privacy policy section 9 (AI assistants) against what the ChatGPT tools do. A tool that saves, changes, deletes or
 * drafts something must be described there, so a new one fails here until the policy names it.
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { chatgptRegistrationList } from '@/lib/mcp/chatgpt-profile';
import { ACCESS_TTL_SEC, REFRESH_TTL_SEC } from '@/lib/mcp/oauth/tokens';
import { OAUTH_RESOURCE, OAUTH_RESOURCE_CHATGPT } from '@/lib/mcp/oauth/resources';
import PrivacyPolicyPage from './page';

const html = renderToStaticMarkup(<PrivacyPolicyPage />);
const section = html
  .slice(html.indexOf('id="mcp-connector"'), html.indexOf('10. Your Rights'))
  .replace(/<[^>]+>/g, ' ')
  .replace(/\s+/g, ' ');

const DISCLOSED: Record<string, RegExp> = {
  save_past_performance: /save a past-performance record to your company profile/,
  schedule_market_search: /create, change or delete a scheduled market search that emails you/,
  update_market_schedule: /create, change or delete a scheduled market search/,
  delete_market_schedule: /create, change or delete a scheduled market search/,
  generate_market_report: /save a market report/,
  draft_proposal: /return proposal drafts, which are not saved/,
  draft_proposal_section: /return proposal drafts, which are not saved/,
};

describe('privacy policy: the connector for AI assistants', () => {
  it('names Claude and ChatGPT with the address each one connects to', () => {
    expect(section).toContain('Claude and ChatGPT');
    expect(section).toContain(OAUTH_RESOURCE);
    expect(section).toContain(OAUTH_RESOURCE_CHATGPT);
  });

  it('describes every ChatGPT tool that is not read-only', () => {
    const writes = chatgptRegistrationList().filter((t) => t.annotations.readOnlyHint !== true).map((t) => t.name);
    expect(writes.sort()).toEqual(Object.keys(DISCLOSED).sort());
    for (const name of writes) expect(section, name).toMatch(DISCLOSED[name]);
  });

  it('states what is returned, what is logged and how long access lasts', () => {
    expect(section).toMatch(/Anyone who has that link can open the report/);
    expect(section).toMatch(/work email and phone number/);
    expect(section).toMatch(/search words/);
    expect(section).not.toMatch(/adds contacts to a CRM/);
    expect(ACCESS_TTL_SEC).toBe(60 * 60);
    expect(REFRESH_TTL_SEC).toBe(60 * 24 * 60 * 60);
    // Access tokens are signed and never looked up again, so nothing ends them early. No section may say otherwise.
    expect(html).not.toMatch(/access immediately|invalidates them immediately/);
    expect(section).toMatch(/ends within an hour/);
    expect(section).toMatch(/not used for 60 days expires/);
  });
});
