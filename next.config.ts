import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";
import { agencySlugRedirects } from "./src/lib/seo/agency-slug-redirects";
import { authAliasRedirects } from "./src/lib/seo/auth-alias-redirects";
import { trustAliasRedirects } from "./src/lib/seo/trust-alias-redirects";
import { govWorkspaceRedirects } from "./src/lib/seo/gov-workspace-redirects";

/**
 * Git worktrees live at `.claude/worktrees/<slug>` inside the parent checkout.
 * Next.js walks UP for lockfiles and selects the OUTERMOST `package-lock.json`
 * as the workspace root (`find-root.js`). `next dev` in a worktree then resolves
 * CSS/lightningcss against the *parent* `node_modules` — which does not contain
 * this checkout's `lightningcss.darwin-arm64.node` — so `globals.css` 500s.
 *
 * Pin both roots to THIS config file's directory. Next requires the two values
 * to match; if they differ it warns and uses `outputFileTracingRoot`. On a
 * normal clone with one lockfile this equals the inferred default.
 */
const PROJECT_ROOT = path.dirname(fileURLToPath(import.meta.url));

/** The pdf.js files pdf-parse 2.x loads at runtime (its worker is a dynamic import the tracer cannot see). */
const CHAT_PDF_WORKER_FILES = [
  './node_modules/pdfjs-dist/legacy/build/pdf.mjs',
  './node_modules/pdfjs-dist/legacy/build/pdf.min.mjs',
  './node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
  './node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs',
];

/**
 * CONFIGURATION NOTES
 * ===================
 * Content Generator is now integrated locally at /public/content-generator/
 * API calls go directly to govcon-content-generator.vercel.app
 * No proxy rewrites needed - simplifies architecture
 */

const nextConfig: NextConfig = {
  outputFileTracingRoot: PROJECT_ROOT,
  turbopack: {
    root: PROJECT_ROOT,
  },
  // Skip type checking during builds (we run tsc separately)
  typescript: {
    ignoreBuildErrors: false,
  },
  // Experimental features for React 19 compatibility
  experimental: {
    // Use React Compiler if available
  },
  // Packages that must NOT be bundled by the Next compiler — they
  // need to be required at runtime from node_modules so their
  // internals (WASM, dynamic imports, eval'd workers) work right.
  // pdf-parse and mammoth both rely on dynamic loading patterns
  // that webpack mangles. mammoth was working accidentally; pdf-parse
  // was throwing 'DOMMatrix is not defined' until we added this
  // (paired with the polyfills in src/lib/sam/pdf-extract.ts).
  // @sparticuz/chromium + puppeteer-core ship a native Chromium binary that the
  // bundler must NOT try to trace or rewrite — externalize them so the brotli
  // archive reaches the lambda intact. Without this the DIBBS direct fetcher
  // (lib/dibbs/direct.ts) fails at runtime with "Could not find Chrome".
  serverExternalPackages: ['pdf-parse', 'mammoth', '@sparticuz/chromium', 'puppeteer-core'],
  // Force-include pdfjs-dist worker files in the serverless bundle.
  // Vercel's output tracer doesn't pick up dynamic require() paths
  // inside pdfjs-dist, so 'pdf.worker.mjs' wasn't getting deployed,
  // causing 'Setting up fake worker failed: Cannot find module...'
  // when pdf-parse tried to spawn its worker. Glob covers both
  // legacy/ and build/ variants so we don't have to guess which
  // pdf-parse 2.x is actually using.
  //
  // Scoped to routes that actually import pdf-parse / pdf-extract —
  // NEVER '/api/**/*'. That glob put ~32MB of pdfjs-dist on every
  // API function, including the MRR download streamer (measured
  // 389.73 MB uncompressed on Vercel Preview, limit 250 MB).
  outputFileTracingIncludes: {
    ...Object.fromEntries(
      [
        '/api/pipeline/**/*',
        '/api/app/vault/documents/**/*',
        '/api/app/proposal/upload/**/*',
        '/api/app/chat/documents/**/*',
        '/api/app/proposal/pursuit-docs/**/*',
        '/api/actions/add-to-pipeline/**/*',
        '/api/admin/heal-pursuit-attachments/**/*',
        '/api/admin/refetch-pursuit-docs/**/*',
        '/api/admin/heal-pursuit-notice-ids/**/*',
      ].map((route) => [
        route,
        [
          './node_modules/pdfjs-dist/**/*.mjs',
          './node_modules/pdfjs-dist/**/*.js',
          './node_modules/pdfjs-dist/legacy/build/*',
          './node_modules/pdfjs-dist/build/*',
        ],
      ]),
    ),
    // @sparticuz/chromium ships its browser as BROTLI ARCHIVES in bin/ —
    // chromium.br (~65MB), al2023.tar.br, fonts.tar.br. Nothing require()s them, so
    // the tracer never sees them and they do not reach the lambda. Externalizing the
    // package (serverExternalPackages above) is NOT enough on its own: that stops the
    // bundler relocating the module, but the binary still has to be traced in.
    //
    // Symptom when this is missing (prod, 2026-08-02):
    //   The input directory "/var/task/node_modules/@sparticuz/chromium/bin"
    //   does not exist.
    // Scoped to the ONE route that needs a browser rather than '/api/**/*' — 65MB on
    // every API function would be wasteful and risks the function size ceiling.
    '/api/cron/sync-dibbs/**/*': ['./node_modules/@sparticuz/chromium/bin/**/*'],
    // The scheduled Ask Mindy regression reads its prompt fixtures (and the synthetic attachment) at run time.
    '/api/cron/ask-mindy-regression/**/*': ['./tests/fixtures/ask-mindy-competition.json', './tests/fixtures/claude-mcp-baseline/**/*'],
    // The daily published-URL check reads its committed list at runtime (src/app/api/cron/published-urls).
    '/api/cron/published-urls/**/*': ['./docs/ops/published-urls.txt'],
    // Same requirement, second browser route: the Market Research memo renders
    // HTML -> PDF for a contracting officer. Verified on prod 2026-08-17 — the
    // export answered `content-type: text/html` with the identical
    // "/var/task/node_modules/@sparticuz/chromium/bin does not exist" error,
    // because the trace above is scoped to the DIBBS route only. Each route
    // needing a browser must be listed HERE; externalizing the package does not
    // carry the binary across routes.
    '/api/gov-buyer/market-research/export/**/*': ['./node_modules/@sparticuz/chromium/bin/**/*'],
    // Third browser route: the document engine renders DocModel -> PDF (src/lib/documents/render-pdf.ts).
    '/api/app/documents/render': ['./node_modules/@sparticuz/chromium/bin/**/*'],
    '/api/app/documents/render/**/*': ['./node_modules/@sparticuz/chromium/bin/**/*'],
    // Fourth browser route: Ask Mindy chat. Research mode calls create_document INSIDE the chat function, so the
    // document's PDF is rendered there (prod 2026-11-27: Word/Excel/CSV saved, "the PDF could not be produced right
    // now"; last Vault PDF Nov 22). Exact key only: the chat sub-routes (documents, uploads...) do not render PDFs.
    // Chromium renders research-report PDFs. The pdf.js worker lets Ask Mindy READ a PDF picked from Google Drive /
    // OneDrive: the chat route itself downloads and parses it (src/lib/connected-apps/files.ts → pdf-parse). Without
    // the worker pdf-parse throws, and the file was reported as "no readable text" (prod, 2026-11-27). Only the
    // legacy build pdf-parse 2.x loads (~4.5 MB): this route already carries Chromium, so not the 32 MB glob above.
    '/api/app/chat': ['./node_modules/@sparticuz/chromium/bin/**/*', ...CHAT_PDF_WORKER_FILES],
    // Fifth: the hosted market report's PDF download (src/app/reports/[id]/pdf/route.ts). '*' stands in for
    // the [id] segment (Next matches these keys with picomatch, where brackets are a character class).
    '/reports/*/pdf': ['./node_modules/@sparticuz/chromium/bin/**/*'],
    // Ralph Phase 1 MRR assembler reads a vendored .docx by absolute cwd path.
    // Nothing `require()`s the binary, so NFT never sees it → ENOENT on Vercel
    // at assembling_documents (job.error: open '.../mrr-rfo-may-2026-prototype.docx').
    '/api/app/market-research': [
      './src/lib/mrr/templates/mrr-rfo-may-2026-prototype.docx',
    ],
    '/api/app/market-research/**/*': [
      './src/lib/mrr/templates/mrr-rfo-may-2026-prototype.docx',
    ],
  },
  // Download streams bound artifacts only. The previous `/api/**/*` pdfjs
  // include and dynamic cwd tracing cannot be reached from this route.
  outputFileTracingExcludes: (() => {
    const downloadExcludes = [
      './node_modules/pdfjs-dist/**/*',
      './node_modules/pdf-parse/**/*',
      './node_modules/@sparticuz/chromium/**/*',
      './node_modules/puppeteer-core/**/*',
      './node_modules/docx/**/*',
      './node_modules/mammoth/**/*',
      './presentations/**/*',
      './public/**/*',
      './docs/**/*',
      './data/**/*',
      './scripts/**/*',
      './tmp/**/*',
      './projects/**/*',
    ];
    return {
      '/api/app/market-research/download': downloadExcludes,
      '/api/app/market-research/download/**/*': downloadExcludes,
    };
  })(),
  // Public-site fonts live under a versioned path, so a new font version ships
  // as /v2/ and the year-long immutable cache can never serve a stale file.
  async headers() {
    return [
      {
        source: '/fonts/mp/v1/:file*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
      // Self-hosted app fonts (formerly next/font/google): same versioned-path rule.
      {
        source: '/fonts/app/v1/:file*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
      // Self-hosted Leaflet for the Map (formerly unpkg.com): the folder name is the version.
      {
        source: '/vendor/leaflet/:version/:file*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
    ];
  },
  // Rewrites for host-based routing
  async rewrites() {
    return {
      // beforeFiles rewrites run BEFORE filesystem checks
      // This allows host-based routing to override page.tsx
      beforeFiles: [
        // MCP OAuth discovery metadata. Next ignores `.well-known` folders in the
        // app dir, so serve the RFC 8414 / RFC 9728 docs from API routes at the
        // spec-required well-known paths. Both the apex and the mcp subdomain.
        {
          source: '/.well-known/oauth-authorization-server',
          destination: '/api/oauth/metadata/authorization-server',
        },
        {
          source: '/.well-known/oauth-authorization-server/:path*',
          destination: '/api/oauth/metadata/authorization-server',
        },
        {
          source: '/.well-known/oauth-protected-resource',
          destination: '/api/oauth/metadata/protected-resource',
        },
        // The ChatGPT profile resource (https://mcp.getmindy.ai/chatgpt/mcp) gets its OWN
        // RFC 9728 document — resource = the ChatGPT URL — so ChatGPT requests a token for
        // that audience. MUST sit above the generic :path* rule, which serves the full
        // endpoint's metadata to every other suffix (Claude's /mcp included) unchanged.
        {
          source: '/.well-known/oauth-protected-resource/chatgpt/mcp',
          destination: '/api/oauth/metadata/protected-resource/chatgpt',
        },
        {
          source: '/.well-known/oauth-protected-resource/:path*',
          destination: '/api/oauth/metadata/protected-resource',
        },
        // OpenAI plugin domain verification (plain-text token; 404 until OPENAI_APPS_CHALLENGE is set).
        {
          source: '/.well-known/openai-apps-challenge',
          destination: '/api/openai-apps-challenge',
        },
        // mcp.getmindy.ai — hosted MCP edge. The handler lives at
        // src/app/mcp/[transport]/route.ts (basePath '/mcp'), so raw endpoints
        // are /mcp/mcp, /mcp/sse, /mcp/message. These rewrites let remote MCP
        // clients use the clean subdomain paths instead of the doubled prefix.
        {
          source: '/mcp',
          has: [{ type: 'host', value: 'mcp.getmindy.ai' }],
          destination: '/mcp/mcp',
        },
        {
          source: '/sse',
          has: [{ type: 'host', value: 'mcp.getmindy.ai' }],
          destination: '/mcp/sse',
        },
        {
          source: '/message',
          has: [{ type: 'host', value: 'mcp.getmindy.ai' }],
          destination: '/mcp/message',
        },
        // ── THE HOMEPAGE CUTOVER — EXECUTED 2026-08-24 on Eric's explicit go-ahead. ──
        // getmindy.ai root now serves TODAY'S INTEL: the product is the front door.
        //
        //   before:  getmindy.ai → marketing site → eventually the product
        //   after:   getmindy.ai → live procurement intelligence → Map
        //
        // The previous ⛔ guard here named '/opportunity-map' as the parked proposal. That is
        // NOT what shipped: the map itself is Leaflet-rendered and not crawlable, whereas
        // /today is server-rendered HTML with a full SEO head (title, canonical, og, JSON-LD),
        // which is why it — not the raw map — became the homepage.
        //
        // GATED ON EVIDENCE, not opinion: the six Bucket-A legacy corridors were removed
        // (logo escapes, sign-in modal on all 8 sub-routes, signup `next`, native sign-out,
        // account-menu repoints, canonical ownership), then anonymous + authenticated + mobile
        // browser journeys all ran with ZERO navigations into /app.
        //
        // ROLLBACK = restore `destination: '/mindy-landing'` here and set MAPS_HOME_PATH back
        // to '/today' in src/lib/mindy/maps-home.ts. /mindy-landing is deliberately kept
        // reachable for exactly this reason — do not delete it.
        {
          source: '/',
          has: [
            {
              type: 'host',
              value: 'getmindy.ai',
            },
          ],
          // 2026-11-05: the apex now serves the Zoom-style marketing homepage (/home).
          // Today's Intel stays live at /today and is still MAPS_HOME_PATH, so the Maps
          // logo and post-signout keep landing signed-in users in the product.
          // ROLLBACK to the product-as-homepage = set this back to '/today' and
          // MAPS_HOME_PATH back to '/'.
          destination: '/home',
        },
      {
        source: '/signin',
        has: [{ type: 'host', value: 'getmindy.ai' }],
        destination: '/app',
      },
        {
          source: '/signup',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/app/signup',
        },
        {
          source: '/onboarding',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/app/onboarding',
        },
        {
          source: '/setup-password',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/app/setup-password',
        },
        {
          source: '/setup-account',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/app/setup-account',
        },
        {
          source: '/forgot-password',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/app/forgot-password',
        },
        {
          source: '/reset-password',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/app/reset-password',
        },
        {
          source: '/auth/callback',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/app/auth/callback',
        },
        {
          source: '/market-intelligence',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/market-intelligence',
        },
        {
          source: '/opportunity-hunter',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/opportunity-hunter',
        },
        {
          source: '/expiring-contracts',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/expiring-contracts',
        },
        {
          source: '/forecasts',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/forecasts',
        },
        {
          source: '/bd-assist',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/bd-assist',
        },
        {
          source: '/compare/govwin',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/compare/govwin',
        },
        {
          source: '/compare/sam-gov',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/compare/sam-gov',
        },
        {
          source: '/pricing',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/pricing',
        },
        {
          source: '/about',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/about',
        },
        {
          source: '/try',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/try',
        },
        {
          source: '/free-resources',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/free-resources',
        },
        // Glossary — SEO surface targeting "what is a CAGE code"-style
        // definition queries. Index + per-term detail pages, all static.
        {
          source: '/glossary',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/glossary',
        },
        {
          source: '/glossary/:slug*',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/glossary/:slug*',
        },
        {
          source: '/privacy',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/privacy',
        },
        {
          source: '/terms',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/terms',
        },
        // Blog — index + dynamic post pages. Pattern mirrors /glossary
        // above (index + :slug*) so getmindy.ai/blog and
        // getmindy.ai/blog/<slug> both resolve to the Next routes.
        {
          source: '/blog',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/blog',
        },
        {
          source: '/blog/:slug*',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/blog/:slug*',
        },
        // NAICS directory — top-100-by-spend index + per-code detail
        // pages. Static prerender at build; pattern mirrors /glossary
        // and /blog (index + :code*) so both /naics and /naics/<code>
        // route to the matching Next surface on the getmindy.ai host.
        {
          source: '/naics',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/naics',
        },
        {
          source: '/naics/:code*',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/naics/:code*',
        },
        // Agencies directory — buyer-intent SEO surface for
        // "[agency] contract opportunities" / "who sells to [agency]"
        // queries. Index + per-agency detail pages, statically
        // prerendered. Same index + :slug* pattern as /glossary,
        // /blog, /naics so getmindy.ai/agencies and
        // getmindy.ai/agencies/<slug> both route to the Next pages.
        {
          source: '/agencies',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/agencies',
        },
        {
          source: '/agencies/:slug*',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/agencies/:slug*',
        },
        // Set-asides — high-intent SEO for "8a contracts",
        // "hubzone contracts", "sdvosb contracts", "wosb contracts".
        // Four explicit program pages (no dynamic route) plus an
        // index, all statically prerendered.
        {
          source: '/set-asides',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/set-asides',
        },
        {
          source: '/set-asides/:program*',
          has: [{ type: 'host', value: 'getmindy.ai' }],
          destination: '/set-asides/:program*',
        },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
  // Redirects for legacy URLs and convenience
  async redirects() {
    return [
      // Abbreviation URLs customers type. The canonical pages already exist.
      ...agencySlugRedirects(),
      // /login, /sign-in -> /signin and /register -> /pricing (they used to 404).
      ...authAliasRedirects(),
      // /app/trust -> /trust, /app/trust/enterprise -> /trust/enterprise, /security -> /trust (the trust pages are public now).
      ...trustAliasRedirects(),
      // /agency (broken sign-in) and /gov/market-research (old workspace) -> /app/market-research (/gov audit, 2026-11-30).
      ...govWorkspaceRedirects(),
      // ── RETIRED LEGACY STOREFRONT (Eric, 2026-07-28) ────────────────────────────────
      // These 7 routes are pure SALES pages for products we no longer sell. Their Stripe
      // payment links were deactivated the same day (10 links: GovCon Starter Bundle $697,
      // Pro Giant Bundle $997, Market Assassin Standard $297 / Premium $497 / Premium
      // Upgrade $200, Content Generator Standard $197 / Full Fix $397 / Full Fix Upgrade
      // $200, Recompete Tracker $397, Opportunity Hunter Pro $49), so every buy-button on
      // them now leads to a Stripe "no longer available" page. Redirecting is kinder than
      // showing a checkout that cannot complete.
      //
      // ⚠️ DELIBERATELY NOT REDIRECTED — these are LIVE CUSTOMER TOOLS, not sales pages,
      // and shop.govcongiants.com/activate sends paying customers straight to them:
      //     /opportunity-hunter  /content-generator  /federal-market-assassin
      //     /recompete           /contractor-database
      // ~15 customers still hold access (measured 2026-07-28: 8 contractor-db, 7 MA,
      // 7 recompete, 7 hunter-pro, 4 content-gen). /federal-market-assassin in particular
      // is a working tool — it generates 8 strategic reports against /api/reports/*.
      // Redirecting any of those five would break people who paid. Their now-dead
      // buy-buttons are cosmetic and should be stripped in a separate, surgical pass.
      //
      // 308 (permanent) — these products are not coming back.
      ...[
        '/store',
        '/bundles/starter',
        '/bundles/pro',
        '/content-generator-product',   // the SALES page; /content-generator is the tool
        '/expiring-contracts',
        '/market-assassin',             // the SALES page; /federal-market-assassin is the tool
        // Added 2026-09-27: their payment links (Ultimate Giant Bundle $1,497, Federal
        // Contractor Database $497) were deactivated in Stripe the same day. The DB TOOL
        // (/contractor-database) and its gate (/database-locked) stay live for buyers.
        '/bundles/ultimate',
        '/contractor-database-product', // the SALES page; /contractor-database is the tool
        // NOT '/market-assassin-locked' — it looks like a sales page but is the ACCESS GATE.
        // Verified 2026-07-28: proxy.ts redirects unentitled users there, the tool itself
        // router.replace()s there in 3 places, and /api/ma-access/[token] sends both its
        // error paths there. Retiring it would drop a paying customer with a transient auth
        // failure onto the homepage with no explanation of what happened. Same reasoning
        // applies to /database-locked (the contractor-database gate) — left alone.
      ].map((source) => ({
        source,
        has: [{ type: 'host' as const, value: 'getmindy.ai' }],
        destination: '/',
        permanent: true,
      })),
      // ── RETIRED OLD PAGES (2026-12-04) ──────────────────────────────────────────────
      // Pages with no live links and no paying customers behind them. Permanent, so old
      // bookmarks land on the current page and Google drops the old URL.
      // Deliberately NOT here: the legacy customer tools and their gates (see above),
      // /mindy-landing (the homepage rollback target), /weird (live public page) and
      // /test-protocol (used by the health-check cron).
      ...[
        { source: '/home-redesign', destination: '/home' },     // an earlier homepage draft
        // NOT /contacts: its page sends ?email= to /briefings (the activation flow) and drops every other param. A
        // config redirect forwarded the whole query to /app?panel=contacts, breaking activation links (Codex on #3048).
      ].map((r) => ({ ...r, permanent: true })),

      // The standalone $397 Recompete Tracker is DISCONTINUED (Eric, 2026-07-16) —
      // recompete is a Pro feature now. Its page was still live and ungated, serving
      // `public/contracts-data.js`: a Jun-22 snapshot, 9,450 grouped records, NO UEI —
      // while `recompete_opportunities` holds 129,249 real per-contract rows with ~100%
      // UEI (issue #303). Legacy buyers with a bookmark or a `recompete:{email}` KV
      // grant now land on the live in-app panel instead of 4-week-old data.
      //
      // 308 (permanent) — the product isn't coming back. Redirects run BEFORE the
      // filesystem in Next's routing order, so this wins over the static public/ file.
      //
      // ⚠️ Do NOT delete public/contracts-data.js — public/prime-lookup.html still
      // <script src>'s it and is live (that's why #302 left it in place).
      // /prime-lookup had no route (404) while the purchase-success page and older emails linked to it;
      // the tool is the static public/prime-lookup.html. 308: the clean URL never existed as a page.
      {
        source: '/prime-lookup',
        destination: '/prime-lookup.html',
        permanent: true,
      },
      {
        source: '/recompete.html',
        destination: '/app?panel=recompetes',
        permanent: true,
      },
      // YouTube funnel entry — put getmindy.ai/youtube in every video description.
      // Redirects to the landing page with YouTube UTM baked in so AttributionTracker
      // captures the source into gca_attr (read at signup for source attribution).
      // Optional ?c=<video-slug> becomes utm_campaign so per-video conversion is
      // measurable. 307 (temporary) so we can evolve the params without SEO baggage.
      {
        source: '/youtube',
        has: [{ type: 'host', value: 'getmindy.ai' }],
        destination:
          '/?utm_source=youtube&utm_medium=video&utm_campaign=channel',
        permanent: false,
      },
      // Lead-magnet CTA: /youtube/first-contract-guide lands on the email-capture
      // page (pre-opening the guide's modal) so the video CTA actually BUILDS THE
      // LIST — not the homepage. Must precede the /youtube/:slug catch-all below.
      {
        source: '/youtube/first-contract-guide',
        has: [{ type: 'host', value: 'getmindy.ai' }],
        destination:
          '/free-resources?resource=first-contract-guide&utm_source=youtube&utm_medium=video&utm_campaign=first-contract-guide',
        permanent: false,
      },
      {
        source: '/youtube/:slug',
        has: [{ type: 'host', value: 'getmindy.ai' }],
        destination:
          '/?utm_source=youtube&utm_medium=video&utm_campaign=:slug',
        permanent: false,
      },
      // /free-course — the convenience URL for "the free course" that the home page
      // and marketing links use. The real page is /course (src/app/course). Without
      // this redirect /free-course 404s (a blank page). 307 (temporary) so the
      // destination can change when the course launches (COURSE_LIVE flips to true).
      {
        source: '/free-course',
        has: [{ type: 'host', value: 'getmindy.ai' }],
        destination: '/course',
        permanent: false,
      },
      // Team tracking links (weekly meeting, 2026-11-30): one short, ad-free link per team member to
      // the homepage and one to pricing, e.g. getmindy.ai/go/usama and getmindy.ai/go/usama/pricing.
      // utm_content = the person, so sign-ups and trials are attributable per person in gca_attr.
      // 307 so the params can change later. Replaces free Bitly links, which show an ad first.
      // The /pricing rule must precede the bare /go/:person rule.
      {
        source: '/go/:person/pricing',
        has: [{ type: 'host', value: 'getmindy.ai' }],
        destination: '/pricing?utm_source=team&utm_medium=social&utm_campaign=team-posts&utm_content=:person',
        permanent: false,
      },
      {
        source: '/go/:person',
        has: [{ type: 'host', value: 'getmindy.ai' }],
        destination: '/?utm_source=team&utm_medium=social&utm_campaign=team-posts&utm_content=:person',
        permanent: false,
      },
      // Legacy onboarding pages RETIRED — the real onboarding is /app/onboarding.
      // Nothing in the app linked to these; only old bookmarks/emails could hit them.
      // 301 (permanent) so any stale link lands on the real flow, no dead form, no lost
      // work. The page.tsx files were deleted alongside this.
      // tasks/smart-profile-dead-table-findings.md.
      // /today (Today's Intel) retired as a destination 2026-11-06 — every visit goes to the homepage.
      // Temporary (307) so it can be brought back; MAPS_HOME_PATH in src/lib/mindy/maps-home.ts is '/'.
      {
        source: '/today',
        destination: '/',
        permanent: false,
      },
      {
        source: '/profile/setup',
        destination: '/app/onboarding',
        permanent: true,
      },
      {
        source: '/profile/complete',
        destination: '/app/onboarding',
        permanent: true,
      },
      {
        source: '/:path*',
        has: [
          {
            type: 'host',
            value: 'www.getmindy.ai',
          },
        ],
        destination: 'https://getmindy.ai/:path*',
        permanent: true,
      },
      {
        source: '/:path*',
        has: [
          {
            type: 'host',
            value: 'govcongiants.org',
          },
        ],
        destination: 'https://www.govcongiants.com/:path*',
        permanent: true,
      },
      {
        source: '/:path*',
        has: [
          {
            type: 'host',
            value: 'www.govcongiants.org',
          },
        ],
        destination: 'https://www.govcongiants.com/:path*',
        permanent: true,
      },
      {
        source: '/opportunity-scout.html',
        destination: '/opportunity-hunter',
        permanent: true,
      },
      {
        source: '/opportunity-scout',
        destination: '/opportunity-hunter',
        permanent: true,
      },
      // Content Reaper product page route
      {
        source: '/content-reaper',
        destination: '/content-generator-product',
        permanent: false,
      },
      // Redirect old /content-generator routes to new location (without trailing path)
      {
        source: '/library',
        destination: '/content-generator/library.html',
        permanent: false,
      },
      {
        source: '/calendar',
        destination: '/content-generator/calendar.html',
        permanent: false,
      },
      // Redirect store to production shop site
      {
        source: '/store',
        destination: 'https://shop.govcongiants.com',
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
