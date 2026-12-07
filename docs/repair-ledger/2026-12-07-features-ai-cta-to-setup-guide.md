| Date | Area | Fix | Proof anchor | Verified | Status |
|---|---|---|---|---|---|
| 2026-12-07 | Public site / Mindy in your AI feature page | The "Connect Mindy to your AI" button on `/features/mindy-in-your-ai` pointed to `/mcp/about`, a pitch for developers building agents. It now points to `/mcp/setup`, the no-coding step-by-step guide for connecting Mindy to Claude or ChatGPT. Label unchanged. | `tryHref: '/mcp/setup'` → `src/lib/public-site/features.ts` | `src/lib/public-site/features-ai-cta.unit.test.ts` (red before, green after); tsc clean | Draft PR |
