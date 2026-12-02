import { describe, expect, it } from 'vitest';
import { summarizeEngagement } from './engagement-report';

describe('summarizeEngagement', () => {
  it('counts unique openers and clickers and groups clicks by link', () => {
    const s = summarizeEngagement(['a@x.com', 'A@x.com', 'b@x.com'], [
      { event_type: 'email.delivered', user_email: 'a@x.com', metadata: {} },
      { event_type: 'email.opened', user_email: 'a@x.com', metadata: {} },
      { event_type: 'email.opened', user_email: 'a@x.com', metadata: {} },
      { event_type: 'email.clicked', user_email: 'a@x.com', metadata: { resend: { click: { link: 'https://youtu.be/x' } } } },
      { event_type: 'email.clicked', user_email: 'b@x.com', metadata: { resend: { click: { link: 'https://youtu.be/x' } } } },
      { event_type: 'email.clicked', user_email: 'b@x.com', metadata: { resend: { click: { link: 'https://getmindy.ai/claim' } } } },
    ]);
    expect(s.sends).toBe(3);
    expect(s.uniqueRecipients).toBe(2);
    expect(s.uniqueOpeners).toBe(1);
    expect(s.uniqueClickers).toBe(2);
    expect(s.clicksByLink[0]).toEqual({ link: 'https://youtu.be/x', clicks: 2, uniqueClickers: 2 });
    expect(s.tracked).toEqual({ opens: true, clicks: true });
  });
  it('reports tracking as off when there are no open or click events, not a proven zero', () => {
    const s = summarizeEngagement(['a@x.com'], [{ event_type: 'email.delivered', user_email: 'a@x.com', metadata: {} }]);
    expect(s.uniqueClickers).toBe(0);
    expect(s.tracked).toEqual({ opens: false, clicks: false });
  });
});
