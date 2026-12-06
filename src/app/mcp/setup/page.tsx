/**
 * getmindy.ai/mcp/setup — the picture-by-picture connect guide.
 *
 * Lives INSIDE the MCP environment (McpPublicNav, the /mcp public design system) rather than as a
 * static file at the site root, so it reads as a native sibling of Connect / Overview /
 * Pricing and inherits the same header, theme and navigation.
 *
 * WHY IT EXISTS: /mcp's Connect card gives three terse steps — enough for a developer,
 * not enough for a contractor. This is every click, with a screenshot for each one, for
 * BOTH Claude and ChatGPT. ChatGPT is the harder flow (developer mode must be enabled
 * before the plugin option appears at all) and had no coverage anywhere else.
 *
 * Screenshots are real files in /public/mcp-setup (extracted from the source guide) rather
 * than base64 — smaller HTML, and the browser can cache them.
 */
import Link from 'next/link';
import FirstQuestions from './FirstQuestions';
import CopyAddressButton from './CopyAddressButton';
import {
  ANY_ASSISTANT_LINE,
  BEFORE_YOU_START,
  OTHER_ASSISTANTS,
  CLAUDE_COMPUTER_NOTE,
  CLAUDE_FIRST_ASK,
  AI_CHOOSER,
  AI_SECTIONS_CLASS,
  AI_CHOOSER_CSS,
  stepBodyParts,
} from './setup-copy';
import Image from 'next/image';
import type { Metadata } from 'next';
import { siteShareImages } from '@/lib/seo/share-image';

const SETUP_SHARE_TITLE = 'Add Mindy to Claude or ChatGPT';
const SETUP_SHARE_DESCRIPTION = 'One-time setup, no coding. Real federal contracting data inside the AI you already use.';

export const metadata: Metadata = {
  title: 'Add Mindy to Claude or ChatGPT — setup guide | Mindy MCP',
  description:
    'Every click, with screenshots: connect Mindy to Claude or ChatGPT and pull real federal contracting data into your chat. One-time setup, no coding, 14-day free trial.',
  alternates: { canonical: 'https://getmindy.ai/mcp/setup' },
  // Own og:image (a page-level openGraph replaces the root one, dropping its image) and own X card
  // (else the root layout's "Meet Mindy." title shows).
  openGraph: {
    title: SETUP_SHARE_TITLE,
    description: SETUP_SHARE_DESCRIPTION,
    url: 'https://getmindy.ai/mcp/setup',
    type: 'article',
    images: siteShareImages(),
  },
  twitter: {
    card: 'summary_large_image',
    title: SETUP_SHARE_TITLE,
    description: SETUP_SHARE_DESCRIPTION,
    images: siteShareImages(),
  },
};

const MCP_URL = 'https://mcp.getmindy.ai/mcp';

/** `address`: show the connector address with a Copy button inside the step (where it is pasted). */
interface Step { n: number; title: string; body: string; img?: string; address?: boolean }

/**
 * Bold the UI targets inside step copy. A setup guide is scanned, not read — the reader
 * is hunting for the thing to click, so "Settings" and "⌘ + ," must pop out of the
 * sentence. Wrap them in *asterisks* in the copy above and they render bold here.
 * An address the reader must visit is written [label](href) and renders as a real link.
 */
function emphasize(body: string) {
  return stepBodyParts(body).map((part, i) =>
    part.kind === 'bold'
      ? <strong key={i} className="font-semibold text-(--mp-ink)">{part.text}</strong>
      : part.kind === 'link'
        ? <Link key={i} href={part.href} className="text-(--mp-navy) underline underline-offset-2 hover:text-(--mp-navy-hover)">{part.text}</Link>
        : <span key={i}>{part.text}</span>,
  );
}

const CLAUDE: Step[] = [
  { n: 1, title: 'Open Settings', body: 'Click your name in the bottom-left corner, then *Settings* (or press *⌘ + ,*).', img: 'step-01.jpg' },
  // Steps 2-4 follow the path seen on a live setup call (Nov 2026). Claude's menus vary by
  // version, so step 2 keeps a fallback. The step-02..04 screenshots predate this path.
  { n: 2, title: 'Open Plugins, then Connectors', body: 'In Settings, open *Plugins*, then click the *Connectors* tab. If you don\'t see Connectors, open *Plugins → Connectors*, or search Settings for "connector".', img: 'step-02.jpg' },
  { n: 3, title: 'Click "Browse plugins"', body: 'On the Connectors tab, click *Browse plugins*.', img: 'step-03.jpg' },
  { n: 4, title: 'Find Mindy and click "Add"', body: 'Search *Mindy*, then click *Add* on the Mindy result.', img: 'step-04.jpg' },
  { n: 5, title: 'Sign in to Mindy', body: 'A Mindy window opens. Sign in with Google, Microsoft, or email. New to Mindy? Start a 14-day free trial of Pro or Team first at [getmindy.ai/pricing](/pricing) (no charge for 14 days).', img: 'step-05.jpg' },
  { n: 6, title: 'Allow the connection', body: 'Mindy asks to connect to your account. Click *Allow*.', img: 'step-06.jpg' },
  { n: 7, title: 'Connected', body: 'Back in Claude you will see Mindy marked *Connected* with a green check.', img: 'step-07.jpg' },
  { n: 8, title: 'Set Mindy to "Always allow" (recommended)', body: 'By default Claude asks permission on every Mindy call. On the Mindy connector page, open the *Read-only tools* dropdown and choose *Always allow* so Mindy just works.', img: 'step-08.jpg' },
];

const CHATGPT: Step[] = [
  { n: 1, title: 'First, turn on Developer mode', body: 'You must do this before you can add Mindy. *Settings → Security and login → Developer mode*, and switch it on. You will see an "elevated risk" warning — that is ChatGPT’s standard notice for any custom tool. Mindy is safe; continue.', img: 'step-09.jpg' },
  { n: 2, title: 'Open Plugins and add Mindy', body: 'With Developer mode on, the custom-plugin option now works. Open *Plugins*, then click the *+* at the top right. Name it *Mindy*, paste this address into *Connection → Server URL*, set *Authentication* to *OAuth*, agree to continue, and click *Create*.', img: 'step-10.jpg', address: true },
  { n: 3, title: 'Click "Sign in with Mindy"', body: 'This is the step that connects the plugin to your account.', img: 'step-11.jpg' },
  { n: 4, title: 'Sign in to Mindy', body: 'A Mindy window opens. Sign in to your account. New to Mindy? Start a 14-day free trial of Pro or Team first at [getmindy.ai/pricing](/pricing) (no charge for 14 days). When you finish, it connects back to ChatGPT automatically.', img: 'step-12.jpg' },
  { n: 5, title: 'Allow permissions', body: 'Choose what Mindy is allowed to do. Pick *Allow low-risk actions* (the default) — Mindy can pull federal data without nagging you, and still asks before anything sensitive.', img: 'step-13.jpg' },
  { n: 6, title: 'Done — Mindy is connected', body: 'You will see Mindy connected, with its permissions set. Turn it on in a chat and ask away — same as Claude.', img: 'step-14.jpg' },
];

function StepList({ steps }: { steps: Step[] }) {
  return (
    <ol className="mt-6 space-y-8">
      {steps.map((s) => (
        <li key={s.n}>
          <div className="flex items-start gap-3">
            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-(--mp-navy) text-[13px] font-bold text-white">{s.n}</span>
            <div className="min-w-0">
              <h3 className="text-[15px] font-semibold text-(--mp-ink)">{s.title}</h3>
              <p className="mt-1 text-[14px] leading-relaxed text-(--mp-muted)">{emphasize(s.body)}</p>
              {s.address && (
                <div data-testid="step-address" className="mt-2 flex flex-col items-start gap-2 rounded-none border border-(--mp-line) bg-(--mp-surface) px-3 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                  <code className="block max-w-full truncate font-(family-name:--mp-font-mono) text-[14px] text-(--mp-navy)">{MCP_URL}</code>
                  <CopyAddressButton text={MCP_URL} />
                </div>
              )}
            </div>
          </div>
          {s.img && (
            <div className="mt-3 max-w-[460px] overflow-hidden rounded-none border border-(--mp-line) bg-white sm:ml-10">
              <Image
                src={`/mcp-setup/${s.img}`}
                alt={s.title}
                width={1400}
                height={900}
                className="h-auto w-full max-h-[340px] object-cover object-top"
                unoptimized
              />
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}

export default function McpSetupPage() {
  return (
    <main className="bg-(--mp-paper) text-(--mp-ink)">
      <div className="mx-auto max-w-3xl px-5 py-8 sm:px-6">
        <div className="mt-10">
          <p className="text-[11px] font-medium uppercase tracking-[0.12em] text-(--mp-navy)">Setup guide</p>
          <h1 className="mt-2 text-[30px] font-bold leading-tight text-(--mp-ink) sm:text-[36px] font-(family-name:--mp-font-serif)">Put Mindy inside your AI assistant</h1>
          <p className="mt-3 text-[16px] leading-relaxed text-(--mp-muted)">
            Ask Mindy for real federal-contracting data right inside Claude or ChatGPT. One-time setup. No coding.
          </p>
          <p className="mt-2 text-[14px] leading-relaxed text-(--mp-muted)">
            {ANY_ASSISTANT_LINE} <a href="#other" className="text-(--mp-navy) underline underline-offset-2">Other assistants</a>
          </p>
        </div>

        <div data-testid="setup-before-you-start" className="mt-6 rounded-none border border-(--mp-line) bg-(--mp-surface) px-4 py-3">
          <p className="text-[14px] leading-relaxed text-(--mp-body)">
            <span className="font-semibold text-(--mp-ink)">{BEFORE_YOU_START.heading}:</span> {emphasize(BEFORE_YOU_START.body)}
          </p>
        </div>

        {/* The address, once, up top */}
        <div data-testid="setup-address-box" className="mt-6 flex flex-col items-start gap-2 rounded-none border border-(--mp-line) bg-(--mp-surface) px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
          <div className="min-w-0 max-w-full">
            <p className="text-[11px] uppercase tracking-wide text-(--mp-muted)">The address you&rsquo;ll paste</p>
            <code className="mt-1 block truncate font-(family-name:--mp-font-mono) text-[14px] text-(--mp-navy)">{MCP_URL}</code>
          </div>
          <CopyAddressButton text={MCP_URL} />
        </div>

        {/* Which AI do you use? Each option jumps to its section and AI_CHOOSER_CSS hides the
            other assistants' sections. Without JS or :has() every section stays visible. */}
        <style>{AI_CHOOSER_CSS}</style>
        <nav id={AI_CHOOSER.id} aria-labelledby="which-ai-heading" className="mt-6 scroll-mt-6">
          <h2 id="which-ai-heading" className="text-[15px] font-semibold text-(--mp-ink)">{AI_CHOOSER.heading}</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            {AI_CHOOSER.options.map((o, i) => (
              <a
                key={o.id}
                href={`#${o.id}`}
                className={i === 0
                  ? 'rounded-none border border-(--mp-navy) bg-(--mp-navy-wash) px-4 py-3 transition hover:bg-(--mp-surface)'
                  : 'rounded-none border border-(--mp-line) bg-(--mp-surface) px-4 py-3 transition hover:bg-(--mp-wash)'}
              >
                <p className={`text-[11px] font-semibold uppercase tracking-wide ${i === 0 ? 'text-(--mp-navy)' : 'text-(--mp-muted)'}`}>{o.tag}</p>
                <p className="mt-1 text-[15px] font-semibold text-(--mp-ink)">{o.label}</p>
                <p className="mt-0.5 text-[13px] text-(--mp-muted)">{o.hint}</p>
              </a>
            ))}
          </div>
          <p className="mt-3 text-[13px]">
            <a href={`#${AI_CHOOSER.id}`} className="text-(--mp-navy) underline underline-offset-2">{AI_CHOOSER.showAll}</a>
          </p>
        </nav>

        <div className={AI_SECTIONS_CLASS}>
        <section id="claude" data-ai="claude" className="mt-14 scroll-mt-6">
          <h2 className="text-[22px] font-bold text-(--mp-ink) font-(family-name:--mp-font-serif)">Claude — connect Mindy</h2>
          <p className="mt-1 text-[14px] text-(--mp-muted)">In the Claude desktop or web app. This is the easy one.</p>
          <p className="mt-2 text-[14px] text-(--mp-body)">{CLAUDE_COMPUTER_NOTE}</p>
          <StepList steps={CLAUDE} />
          <div className="mt-6 rounded-none border border-(--mp-ok-line) bg-(--mp-ok-bg) px-4 py-3">
            <p className="text-[14px] text-(--mp-body)">
              <span className="font-semibold text-(--mp-ok)">That&rsquo;s it for Claude.</span> Ask:{' '}
              <span className="text-(--mp-ink)">&ldquo;{CLAUDE_FIRST_ASK}&rdquo;</span>
            </p>
          </div>
          <p className="mt-3 text-[13px] text-(--mp-muted)">
            Don&rsquo;t see Mindy in the directory? In the Add menu choose <span className="text-(--mp-body)">Add custom connector</span> and paste{' '}
            <code className="font-(family-name:--mp-font-mono) text-(--mp-navy)">{MCP_URL}</code>.
          </p>
        </section>

        <section id="chatgpt" data-ai="chatgpt" className="mt-16 scroll-mt-6">
          <h2 className="text-[22px] font-bold text-(--mp-ink) font-(family-name:--mp-font-serif)">ChatGPT — connect Mindy</h2>
          <p className="mt-1 text-[14px] text-(--mp-muted)">On the web (chatgpt.com). More steps than Claude — do them once, in order.</p>
          <StepList steps={CHATGPT} />
          <div className="mt-6 rounded-none border border-(--mp-ok-line) bg-(--mp-ok-bg) px-4 py-3">
            <p className="text-[14px] font-semibold text-(--mp-ok)">That&rsquo;s it for ChatGPT.</p>
          </div>
        </section>

        <section id="other" data-ai="other" className="mt-16 scroll-mt-6">
          <h2 className="text-[22px] font-bold text-(--mp-ink) font-(family-name:--mp-font-serif)">{OTHER_ASSISTANTS.heading}</h2>
          <p className="mt-1 text-[14px] text-(--mp-muted)">{OTHER_ASSISTANTS.intro}</p>
          <ol className="mt-4 list-decimal space-y-2 pl-5 text-[14px] leading-relaxed text-(--mp-muted)">
            {OTHER_ASSISTANTS.steps.map((step) => <li key={step}>{step}</li>)}
          </ol>
          <p className="mt-4 rounded-none border border-(--mp-line) bg-(--mp-surface) px-4 py-3 text-[14px] text-(--mp-body)">{OTHER_ASSISTANTS.adminNote}</p>
        </section>
        </div>

        {/* The question every single demo attendee asked: "do I have to say Mindy?"
            No. There is no magic word, and users cannot self-diagnose this — a chat that
            answers from model knowledge instead of calling Mindy looks like it worked. */}
        <section id="ask" className="mt-16 scroll-mt-6">
          <h2 className="text-[22px] font-bold text-(--mp-ink) font-(family-name:--mp-font-serif)">Ask Mindy your first question</h2>
          <p className="mt-2 max-w-[52ch] text-[15px] leading-relaxed text-(--mp-muted)">
            You don&rsquo;t need special wording, and you don&rsquo;t have to say
            &ldquo;Mindy.&rdquo; Ask the way you&rsquo;d ask a person. When the question needs
            real federal contracting data, your assistant reaches for Mindy on its own.
          </p>

          <FirstQuestions />

          <p className="mt-5 max-w-[52ch] text-[14px] leading-relaxed text-(--mp-muted)">
            You also don&rsquo;t need to write a biography first. Give Mindy your company name,
            what you sell, your capabilities, any certifications and where you work &mdash;
            that&rsquo;s enough to start. Add past performance and the rest as you go.
          </p>
        </section>

        <div className="mt-14 flex flex-wrap items-center gap-3 border-t border-(--mp-line) pt-6 text-[13px] text-(--mp-muted)">
          <Link href="/mcp" className="text-(--mp-navy) underline underline-offset-2 hover:text-(--mp-navy-hover)">Back to Connect</Link>
          <span>·</span>
          {/* The trial steps above send a new person to getmindy.ai/pricing (Pro or Team trial).
              This link goes there too, not to /mcp/pricing (credit-only plans). */}
          <Link href="/pricing?src=mcp_setup" className="text-(--mp-muted) underline underline-offset-2 hover:text-(--mp-body)">See pricing</Link>
          <span>·</span>
          <span>Questions? admin@getmindy.ai</span>
        </div>
      </div>
    </main>
  );
}
