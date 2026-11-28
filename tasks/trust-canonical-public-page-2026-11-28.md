# Canonical public /trust page (queued AFTER Mindy Day, 2026-11-28)

Owner: Design & Output · Review: Agent 4 · Status: **planned, not started**

## Why
- The data-trust page lives at `/app/trust` and `/app/trust/enterprise`, inside the app shell and dark-slate theme. Prospects and slides use `getmindy.ai/trust`.
- The 2026-11-28 stopgap added 307 redirects (`src/lib/seo/trust-alias-redirects.ts`): `/trust` and `/security` go to `/app/trust`, and `/trust/enterprise` goes to `/app/trust/enterprise`.
- **The page cannot be indexed today.** It sets `robots: { index: true }`, but `src/app/robots.ts` disallows `/app/` (line 41). It is also missing from the static sitemap (`staticEntries()` in `src/lib/seo/sitemap-sections.ts`). A trust page prospects can't find in search is a sales cost.

## Scope
1. **Move the pages.** Move `src/app/app/trust/page.tsx` to `src/app/trust/page.tsx`, and `.../enterprise/page.tsx` to `src/app/trust/enterprise/page.tsx`.
   - Restyle both on the public-site design (public header and footer, light theme, design tokens), not the app's dark slate.
   - Keep every claim word for word. Each one maps to a shipped control, so this is a presentation move, not a copy rewrite.
   - The unsourced-numbers guard and the no-em-dash rule still apply to any new static text.
2. **Reverse the redirects.** Redirect `/app/trust` to `/trust` and `/app/trust/enterprise` to `/trust/enterprise`.
   - Keep `/security` going to `/trust`.
   - Delete the stopgap `/trust` and `/trust/enterprise` aliases, which would otherwise loop.
   - Stay at 307 until the move is production-proven, then decide whether to make it 308.
3. **Internal links.** Point these at `/trust`:
   - `src/components/app/panels/VaultPanel.tsx:257`
   - `src/app/app/trust/page.tsx:153`, which becomes a link to `/trust/enterprise`
   - the enterprise page links at lines 148, 198 and 331
   - Re-grep `"/app/trust"` across `src/` and emails before merging.
4. **SEO.**
   - Add `/trust` (and `/trust/enterprise`) to `staticEntries()`.
   - Give both pages a canonical URL in their metadata.
   - Confirm the robots `/app/` disallow no longer matters for these pages.
5. **Tests.**
   - Update `trust-alias-redirects.unit.test.ts`: the redirect map, a no-loop check, and that each destination is a real page.
   - Add a sitemap check that `/trust` is included.
   - Add a render check that the pages use the public layout.
   - Run the screenshot harness at phone and desktop widths, light and dark.

## Acceptance (production)
- `curl -sI https://getmindy.ai/trust` returns 200.
- `/app/trust`, `/app/trust/enterprise` and `/security` return 307 to the matching `/trust` URL.
- `/sitemap-static.xml` lists `/trust`.
- No internal link to `/app/trust` remains.
- Claims are identical to before; diff the rendered text.

## Out of scope
- Any change to the trust claims themselves, or to the enterprise offer or pricing.
- `www.` host handling. The aliases are scoped to the `getmindy.ai` host, like `authAliasRedirects`; decide separately.

## Done in this docs PR (Eric, 2026-11-28)
- The security contact is **admin@getmindy.ai**. `docs/SECURITY-CUSTOMER-FACING.md` now says so (it said hello@govconedu.com).
