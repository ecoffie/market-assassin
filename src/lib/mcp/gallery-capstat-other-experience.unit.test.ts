import { describe, expect, it } from 'vitest';
import { GALLERY_PROMPTS } from './gallery-prompts';
import { buildPastPerformanceRow } from '@/mcp/tools/company-profile';
import { isMcpTool } from './tool-registry';

/**
 * Customer call 2026-12-08: a capability statement built from a UEI left out the customer's commercial work,
 * and the example prompt never said that other experience can be added. The prompt now tells the user to list
 * it, and names save_past_performance — which must really exist and really accept non-federal work.
 */
describe('capability statement gallery prompt — other experience', () => {
  const prompt = GALLERY_PROMPTS['capability-statement'];

  it('tells the user to list commercial or state/local work and names save_past_performance', () => {
    expect(prompt).toContain(
      'If I also have commercial or state and local work that is not in SAM, include it too, and save each project to my company record with save_past_performance.',
    );
    // The paste slots stay at the end so the user fills them in.
    expect(prompt.endsWith('[paste your UEI] [list any other work: client, what you did, when, value]')).toBe(true);
  });

  it('the claim is true: save_past_performance is a registered tool that accepts a commercial customer', () => {
    expect(isMcpTool('save_past_performance')).toBe(true);
    const built = buildPastPerformanceRow({
      userEmail: 'test@example.com',
      title: 'Grounds maintenance, office park',
      customer: 'Acme Property Management (commercial client)',
      scope: 'Weekly mowing and landscaping for a 40-acre commercial campus.',
      confirm_real: true,
    });
    expect(built.ok).toBe(true);
  });
});
