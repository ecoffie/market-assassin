/**
 * Engagement summary for one email stream (email_type), from the Resend webhook's
 * email_provider_events rows. Opens and clicks are only recorded when Resend open/click
 * tracking is on for the sending domain, so zero events means "not tracked or nobody
 * engaged", never a proven zero: `tracked` says which.
 */
export type EngagementEvent = { event_type: string; user_email: string | null; metadata: unknown };

export type EngagementSummary = {
  sends: number;
  uniqueRecipients: number;
  eventsByType: Record<string, number>;
  uniqueOpeners: number;
  uniqueClickers: number;
  clicksByLink: Array<{ link: string; clicks: number; uniqueClickers: number }>;
  tracked: { opens: boolean; clicks: boolean };
};

function clickLink(metadata: unknown): string | null {
  const m = (metadata && typeof metadata === 'object' ? metadata : {}) as { resend?: { click?: { link?: unknown } } };
  const link = m.resend?.click?.link;
  return typeof link === 'string' && link ? link : null;
}

export function summarizeEngagement(sendEmails: Array<string | null>, events: EngagementEvent[]): EngagementSummary {
  const eventsByType: Record<string, number> = {};
  const openers = new Set<string>();
  const clickers = new Set<string>();
  const links = new Map<string, { clicks: number; who: Set<string> }>();
  for (const e of events) {
    eventsByType[e.event_type] = (eventsByType[e.event_type] || 0) + 1;
    const who = (e.user_email || '').toLowerCase();
    if (e.event_type === 'email.opened' && who) openers.add(who);
    if (e.event_type === 'email.clicked') {
      if (who) clickers.add(who);
      const link = clickLink(e.metadata) || '(unknown link)';
      const l = links.get(link) || { clicks: 0, who: new Set<string>() };
      l.clicks++;
      if (who) l.who.add(who);
      links.set(link, l);
    }
  }
  return {
    sends: sendEmails.length,
    uniqueRecipients: new Set(sendEmails.filter(Boolean).map((e) => String(e).toLowerCase())).size,
    eventsByType,
    uniqueOpeners: openers.size,
    uniqueClickers: clickers.size,
    clicksByLink: [...links.entries()]
      .map(([link, v]) => ({ link, clicks: v.clicks, uniqueClickers: v.who.size }))
      .sort((a, b) => b.clicks - a.clicks),
    tracked: { opens: (eventsByType['email.opened'] || 0) > 0, clicks: (eventsByType['email.clicked'] || 0) > 0 },
  };
}
