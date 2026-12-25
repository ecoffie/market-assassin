'use client';

/**
 * MindyChatPanel — RAG-backed Q&A surface (#117 v1).
 *
 * Consumes the SSE stream from POST /api/app/chat. Single-session
 * UX: each visit starts fresh (DB still records exchanges for v1.1
 * resumable history).
 *
 * Layout: thin header → scrolling message list (auto-scroll on new) →
 * sticky input row. Empty state is blank (no starter prompt ideas).
 *
 * Streaming render: tokens flush into the in-progress assistant
 * bubble as they arrive. After the stream emits `citations`, those
 * render as a small footer under that bubble.
 */

import { takeChatDraft } from '@/lib/onboarding/signup-landing';
import { canBrowseKnowledgeBase } from '@/lib/knowledge-base/access';
import { customerErrorMessage, CUSTOMER_ERROR_MESSAGES } from '@/lib/chat/customer-errors';
import { useState, useEffect, useRef, useCallback } from 'react';
import { Menu, MessageCircle, BookOpen, Lock, FileText, X, Pin, PinOff, ChevronDown, ChevronRight } from 'lucide-react';
import type { AppTier, AppPanel } from '../UnifiedSidebar';
import { authedFetch } from '../authHeaders';
import { ChatAttachments } from '../chat/ChatAttachments';
import { MyDocumentsPicker, type PickedVaultDoc } from '../chat/MyDocumentsPicker';
import { ConnectedFiles, type ConnectedFile } from '../chat/ConnectedFiles';
import type { GeneratedDownloadFile } from '../chat/GeneratedDownloadChips';
import { NavActionCard } from '../chat/NavActionCard';
import { NAV_DESTINATIONS, parseNavAction, type NavAction } from '@/lib/app/nav-destinations';
import { SettingsActionCard } from '../chat/SettingsActionCard';
import { parseSettingsAction, type SettingsAction } from '@/lib/app/settings-writes';
import { RecordActionCard } from '../chat/RecordActionCard';
import { parseRecordAction, type RecordAction } from '@/lib/app/record-writes';
import { ChatReportPreview, validReportId, type ChatInlineReport, type ChatSavedReport } from '../chat/ChatReportPreview';
import { useVaultCapabilities } from '../chat/useVaultCapabilities';
import { useChatCapabilities } from '../chat/useChatCapabilities';
import { ChatScreenshots } from '../chat/ChatScreenshots';
import {
  prepareScreenshot, imageFilesFrom, screenshotsField, screenshotMarker,
  SCREENSHOT_MAX_COUNT, SCREENSHOT_MESSAGES, SCREENSHOT_DEFAULT_PROMPT, screenshotRefusalNote, screenshotsFit, type PreparedScreenshot,
} from '@/lib/chat/screenshot-client';
import { ResearchProgressView } from '../chat/ResearchProgressView';
import { researchTagFromEvent, cleanResearchLabel } from '@/lib/chat/research-mode-tag';
import { addProgress, startProgress, type ResearchProgress } from '@/lib/chat/research-progress';
import { pollForRecoveredAnswer } from '@/lib/chat/research-recovery';
import { UpgradeModal } from '../UpgradeModal';
import { renderSafeMarkdown } from '@/lib/chat/safe-markdown';
import { startProposalFromNotice } from '@/lib/chat/start-proposal';
import {
  CHAT_HANDOFF_KEY,
  LAST_CHAT_SESSION_KEY,
  MAP_SELECTED_OPP_KEY,
  parseChatHandoff,
  parseLastChatSessionId,
  parseMapSelectedOpp,
  serializeMapSelectedOpp,
  opportunityContextField,
  type AttachedOpportunity,
} from '@/lib/chat/chat-handoff';
import { customerText } from '@/lib/chat/view-preamble';

interface MindyChatPanelProps {
  email: string | null;
  tier: AppTier;
  onPanelChange?: (panel: AppPanel, context?: Record<string, unknown>) => void;
}

interface CitedSource {
  title: string;
  url: string | null;
  doc_type: string;
  source_path: string | null;
  // Set for internal docs (course_material etc) — opens the doc in
  // the inline drawer instead of navigating to an external URL.
  document_id: string | null;
}

/** Pin results kept in the screen-reader log (#3025 P1-2). */
const HISTORY_ANNOUNCE_KEEP = 5;

/**
 * Where a citation chip goes. A Knowledge Base doc opens the KB; a SAM.gov notice (doc_type 'sam_notice') is
 * NEVER a KB doc, even when an older saved answer carries its notice id in document_id: it opens its SAM.gov
 * link (review on #2106: the chip opened the Knowledge Base on a non-KB id).
 */
export function citationTarget(c: Pick<CitedSource, 'doc_type' | 'url' | 'document_id'>): 'kb' | 'url' | 'none' {
  if (c.document_id && c.doc_type !== 'sam_notice') return 'kb';
  if (c.url) return 'url';
  return 'none';
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations?: CitedSource[];
  isStreaming?: boolean;
  errored?: boolean;
  excludeFromHistory?: boolean;
  followups?: string[]; // contextual "what next?" chips, fetched after the answer completes
  notices?: string[];   // server notices: data tools unavailable, a lookup failed, answer cut off
  /** P3: the compact source ledger returned with this answer; re-sent with history so "#12" resolves. */
  ledger?: unknown;
  /** W2: create_document files saved this turn — in-chat download chips mint signed URLs on click. */
  deliverables?: GeneratedDownloadFile[];
  deliverablePdfNote?: string | null;
  /** Ask Mindy "take me to…": navigation cards proposed this turn (app.navigate, at most 3). Never auto-run. */
  navActions?: NavAction[];
  /** Phase B: a confirm card for the customer's own email settings (one per answer; nothing changes until clicked). */
  settingsAction?: SettingsAction;
  /** Phase C: confirm cards for the customer's records (add/remove/move a pursuit, save an opportunity). At most 3. */
  recordActions?: RecordAction[];
  /** Packaged generate_market_report: the rendered report HTML, read in the chat (not persisted in History). */
  report?: ChatInlineReport;
  /** A packaged market report in a reopened conversation: History keeps its id and title; the pane reloads it. */
  savedReport?: ChatSavedReport;
  /** "Research · Beta": set by the turn's mode event, or by History for a saved research answer. */
  modeLabel?: string;
  /** Live research steps for this turn ('progress' events). Not persisted; the answer is what History keeps. */
  progress?: ResearchProgress;
  /** When the answer started arriving: the research summary's elapsed time stops here. */
  progressDoneAt?: number;
}

type SavedSessionMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  cited_sources?: CitedSource[];
  deliverables?: { files?: GeneratedDownloadFile[]; pdf_note?: string };
  market_report?: { report_id?: unknown; title?: unknown };
  research_mode?: { label?: unknown };
};

function mapSavedSessionMessage(m: SavedSessionMessage): ChatMessage {
  const files = Array.isArray(m.deliverables?.files)
    ? m.deliverables!.files!.filter((f) => f && typeof f.document_id === 'string' && typeof f.format === 'string')
    : undefined;
  return {
    id: m.id,
    role: m.role,
    content: m.content,
    citations: Array.isArray(m.cited_sources) ? m.cited_sources : undefined,
    ...(files?.length ? { deliverables: files } : {}),
    ...(typeof m.deliverables?.pdf_note === 'string' ? { deliverablePdfNote: m.deliverables.pdf_note } : {}),
    ...(m.role === 'assistant' && validReportId(m.market_report?.report_id)
      ? { savedReport: { id: m.market_report!.report_id as string, title: typeof m.market_report?.title === 'string' && m.market_report.title ? m.market_report.title.slice(0, 160) : 'Market report' } }
      : {}),
    ...(m.role === 'assistant' && m.research_mode ? { modeLabel: cleanResearchLabel(m.research_mode.label) } : {}),
  };
}


// Strip [→ X] markers from the message body — the server stopped
// emitting them as of v2 (May 31), but old messages persisted to
// mindy_chat_messages still have them. Cleaning at render keeps the
// chat history readable without a backfill migration. Also collapses
// any trailing space or double-space the strip leaves behind.
export function renderMessageContent(content: string, asMarkdown = false) {
  // Export lives in the open report pane — never show vault download paths as chat bullets.
  const cleaned = content
    .replace(/\s*\[→\s*[^\]]+\]\s*/g, ' ')
    .replace(/^\s*[-*•]\s*(?:\[[^\]]*\]\()?\/?api\/app\/vault\/documents\/download[^\n)]*\)?\s*$/gim, '')
    .replace(/(?:https?:\/\/[^\s)]+)?\/api\/app\/vault\/documents\/download\?[^\s)]+/gi, '')
    .replace(/ {2,}/g, ' ')
    .replace(/ ([.,;:!?])/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!asMarkdown) return <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{cleaned}</span>;
  // Assistant answers: the shared SAFE renderer (src/lib/chat/safe-markdown.ts) HTML-escapes the model text
  // first and only then writes its own markup for a small markdown subset (http(s) links only), so this
  // innerHTML never contains unescaped model text. Before 2026-11-15 the raw **, ###, - and [text](url)
  // showed literally.
  return (
    <div
      className={MD_CLASSES}
      dangerouslySetInnerHTML={{ __html: renderSafeMarkdown(cleaned) }}
    />
  );
}

// At or above this width the history list sits beside the chat; below it, it starts closed and overlays.
const PHONE_SIDEBAR_QUERY = '(min-width: 768px)';
// History sidebar: which sections (Pinned / Recents) are collapsed, kept per browser.
const HISTORY_SECTIONS_KEY = 'mindy_chat_history_sections_v1';
// Recents shows this many conversations, then "Show more (N)".
const RECENTS_VISIBLE = 10;
type HistorySection = 'pinned' | 'recents';
type HistorySession = { id: string; title: string | null; message_count: number; updated_at: string; pinned_at?: string | null };
function readCollapsedSections(): Record<HistorySection, boolean> {
  try {
    const v = JSON.parse(localStorage.getItem(HISTORY_SECTIONS_KEY) || '{}');
    return { pinned: v?.pinned === true, recents: v?.recents === true };
  } catch { return { pinned: false, recents: false }; }
}

const MD_CLASSES = [
  'mindy-md [overflow-wrap:anywhere] break-words',
  '[&_p]:my-0 [&_p+p]:mt-2.5 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_li]:my-0.5 [&_li>ul]:my-1',
  '[&_strong]:font-semibold [&_strong]:text-slate-50 [&_em]:italic',
  '[&_.md-h]:font-semibold [&_.md-h]:text-slate-50 [&_.md-h]:mt-3 [&_.md-h]:mb-1 [&_.md-h:first-child]:mt-0 [&_.md-h1]:text-[16px] [&_.md-h2]:text-[15px] [&_.md-h3]:text-[14.5px]',
  '[&_a]:text-purple-300 [&_a]:underline [&_a]:underline-offset-2 hover:[&_a]:text-purple-200 [&_a]:break-words',
  '[&_code]:font-mono [&_code]:text-[13px] [&_code]:bg-white/5 [&_code]:rounded [&_code]:px-1',
  // GFM tables (e.g. Coming back recompetes): scroll sideways on narrow screens instead of overflowing.
  '[&_.md-table]:my-3 [&_.md-table]:overflow-x-auto [&_table]:w-full [&_table]:border-collapse [&_table]:text-[13px]',
  '[&_th]:text-left [&_th]:font-semibold [&_th]:text-slate-100 [&_th]:border-b [&_th]:border-white/15 [&_th]:px-2 [&_th]:py-1.5 [&_th]:whitespace-nowrap',
  '[&_td]:border-b [&_td]:border-white/5 [&_td]:px-2 [&_td]:py-1.5 [&_td]:align-top',
  // Narrow panel: cells and the links in them wrap at word boundaries only (the container's
  // overflow-wrap:anywhere broke holder names mid-word); the value column stays on one line; every
  // column stays visible at panel width. 2026-11-16.
  '[&_td]:[overflow-wrap:normal] [&_td]:[word-break:normal] [&_td_a]:![overflow-wrap:normal] [&_td_a]:![word-break:normal] [&_td:first-child]:min-w-[8rem] [&_td:nth-child(2)]:whitespace-nowrap',
].join(' ');

export default function MindyChatPanel({ email, tier, onPanelChange }: MindyChatPanelProps) {
  // "Saved to My Documents" under a document Mindy made: in-app jump to Vault → Documents.
  const openMyDocuments = onPanelChange ? () => onPanelChange('vault', { section: 'documents' }) : undefined;
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  // Pro gate (Eric, Jun 2026): Mindy Chat retrieves from the proprietary KB,
  // so it's Pro-only. The /api/app/chat route enforces this server-side (403
  // pro_required); the modal is the friendly client-side surface. We open it
  // pre-emptively for known-free users and as a fallback if the API 403s
  // (covers stale tier props after a downgrade).
  const [showUpgrade, setShowUpgrade] = useState(false);
  const isFree = tier === 'free';
  // Attach button: on only when the SERVER says this account may upload (global flag or allowlist).
  const vaultCaps = useVaultCapabilities(email);
  // Pasted screenshots: on only when the SERVER says it will read them for this account. They live here until
  // Send, go with exactly one turn, and are never put in history, retries, storage or the Vault.
  const chatCaps = useChatCapabilities(email);
  const canPasteShots = chatCaps.screenshots && !isFree;
  const [shots, setShots] = useState<PreparedScreenshot[]>([]);
  const [shotNote, setShotNote] = useState<string | null>(null);
  const shotsRef = useRef<PreparedScreenshot[]>([]);
  shotsRef.current = shots;
  useEffect(() => () => { shotsRef.current.forEach((x) => URL.revokeObjectURL(x.previewUrl)); }, []);
  const addScreenshots = useCallback(async (dt: DataTransfer | null): Promise<boolean> => {
    const { files, rejectedType } = imageFilesFrom(dt);
    if (!files.length) {
      if (rejectedType) setShotNote(SCREENSHOT_MESSAGES.type);
      return false;
    }
    setShotNote(rejectedType ? SCREENSHOT_MESSAGES.type : null);
    const room = SCREENSHOT_MAX_COUNT - shotsRef.current.length;
    if (room <= 0) { setShotNote(SCREENSHOT_MESSAGES.count); return true; }
    if (files.length > room) setShotNote(SCREENSHOT_MESSAGES.count);
    for (const f of files.slice(0, room)) {
      const r = await prepareScreenshot(f);
      if (!r.ok) { setShotNote(SCREENSHOT_MESSAGES[r.reason]); continue; }
      setShots((prev) => {
        if (prev.length >= SCREENSHOT_MAX_COUNT) { URL.revokeObjectURL(r.shot.previewUrl); return prev; }
        return [...prev, r.shot];
      });
    }
    return true;
  }, []);
  const removeScreenshot = useCallback((id: string) => {
    setShots((prev) => {
      const gone = prev.find((x) => x.id === id);
      if (gone) URL.revokeObjectURL(gone.previewUrl);
      return prev.filter((x) => x.id !== id);
    });
    setShotNote(null);
  }, []);
  const [sessionId, setSessionId] = useState<string | null>(null);
  // Attaching a file before the first question needs a conversation id: mint one here; the upload route
  // creates the conversation row only when the file is actually saved.
  const ensureSessionId = useCallback((): string => {
    if (sessionId) return sessionId;
    const sid = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now().toString(16).padStart(8, '0').slice(0, 8)}-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, '0')}`;
    setSessionId(sid);
    return sid;
  }, [sessionId]);
  // The opportunity this conversation is about (from the Map drawer's "Open in full workspace"). Shown as a
  // removable chip; only its id is sent.
  const [attachedOpp, setAttachedOpp] = useState<AttachedOpportunity | null>(null);
  // Files picked from a connected Drive / OneDrive (CONNECTED_APPS): signed handles sent with each question.
  const [connectedFiles, setConnectedFiles] = useState<ConnectedFile[]>([]);
  // "Use a file from My Documents": Vault documents picked for this conversation (ids sent with each question).
  const [pickedDocs, setPickedDocs] = useState<PickedVaultDoc[]>([]);
  const [proposalState, setProposalState] = useState<'idle' | 'working' | 'failed'>('idle');
  // Set when the Map hands off into this workspace — shows "Back to Map" without dropping the session.
  const [fromMap, setFromMap] = useState(false);
  // Conversation history sidebar.
  const [sessions, setSessions] = useState<HistorySession[]>([]);
  // Pinned / Recents sections: collapse state (persisted), Recents "Show more", and pin errors.
  const [collapsedSections, setCollapsedSections] = useState<Record<HistorySection, boolean>>({ pinned: false, recents: false });
  useEffect(() => { setCollapsedSections(readCollapsedSections()); }, []);
  const [showAllRecents, setShowAllRecents] = useState(false);
  // History search: filters the loaded conversations by title (the list the route returns, newest 120).
  const [historyQuery, setHistoryQuery] = useState('');
  // A failed pin/unpin: which row, and what to say (the server's message for pin_limit, else a generic one).
  const [pinError, setPinError] = useState<{ id: string; message: string } | null>(null);
  // Rows whose PATCH is in flight: their pin control is inert until it settles (no pin -> unpin race).
  const [pinPending, setPinPending] = useState<ReadonlySet<string>>(() => new Set());
  const pinPendingRef = useRef<Set<string>>(new Set());
  // Pin values the client knows better than a list GET that was already in flight. Every pin change
  // (start, confirm, rollback) bumps pinEpochRef and stamps its row; a GET applies an override when the
  // row is still pending or was changed after that GET started, so a stale list can't move a row back.
  const pinEpochRef = useRef(0);
  // List GETs: an increasing id per request, and the newest id whose response has been applied.
  const listReqSeqRef = useRef(0);
  const listAppliedRef = useRef(0);
  const pinOverridesRef = useRef<Map<string, { pinned_at: string | null; epoch: number; pending: boolean }>>(new Map());
  const notePinChange = useCallback((sid: string, pinnedAt: string | null, pending: boolean) => {
    pinEpochRef.current += 1;
    pinOverridesRef.current.set(sid, { pinned_at: pinnedAt, epoch: pinEpochRef.current, pending });
  }, []);
  // Conversations deleted on the server, keyed to the newest list-GET id issued before the delete. A GET that
  // started before the delete still carries the row, so it is filtered out; a GET issued after it no longer
  // has the row, and once one is applied the marker is dropped.
  const deletedSessionsRef = useRef<Map<string, number>>(new Map());
  // Keyboard focus follows a row that pin/unpin moves to the other section (its control remounts there).
  // Holds the row id while a move is in progress; the effect below re-focuses after the render.
  const focusFollowRef = useRef<string | null>(null);
  const historyAsideRef = useRef<HTMLElement | null>(null);
  // Pin results for screen readers. Lives outside the rows, so it is announced even when the row's section is
  // collapsed or the row moved; the inline per-row message is visual only (no second announcement), so this region
  // is the ONLY spoken channel. #3025 P1-2: it is an append-only log (role="log", aria-relevant="additions"), one
  // entry per result. Replacing a single text could drop a result the screen reader had not spoken yet (B's
  // failure overwritten by A's late success). A new entry is a DOM addition, so a repeated identical message is
  // still announced. The last HISTORY_ANNOUNCE_KEEP entries are kept; removing older ones is not announced.
  const [historyAnnouncements, setHistoryAnnouncements] = useState<Array<{ id: number; text: string }>>([]);
  const historyAnnounceSeq = useRef(0);
  const announceHistory = useCallback((text: string) => {
    historyAnnounceSeq.current += 1;
    const id = historyAnnounceSeq.current;
    setHistoryAnnouncements(prev => [...prev, { id, text }].slice(-HISTORY_ANNOUNCE_KEEP));
  }, []);
  const [loadingSession, setLoadingSession] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  // History delete is permanent, so the row asks first (same step as the Map's Ask Mindy history).
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteErrorId, setDeleteErrorId] = useState<string | null>(null);
  // Phones: the 240px history list starts closed and, when opened, overlays the chat instead of squeezing it
  // (open by default it left an 80–150px chat column and widened the page past the screen).
  const isPhoneWidth = useCallback(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && !window.matchMedia(PHONE_SIDEBAR_QUERY).matches, []);
  useEffect(() => { if (isPhoneWidth()) setSidebarOpen(false); }, [isPhoneWidth]);
  // Document drawer state: when set, opens RagDocDrawer with the
  // requested mindy_rag_documents.id loaded from /api/app/rag-doc.
  const [drawerDocId, setDrawerDocId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const recoveryAbortRef = useRef<AbortController | null>(null);
  const userStoppedRef = useRef(false);
  const turnSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const hasErroredMsgRef = useRef(false);
  hasErroredMsgRef.current = messages.some(m => m.errored);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      recoveryAbortRef.current?.abort();
      recoveryAbortRef.current = null;
    };
  }, []);

  // Auto-scroll on every render where messages or in-flight streaming changes
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  // Focus input on mount
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Track whether we've already consumed a voice-pivot seed for this
  // mount so React StrictMode's double-invoke can't fire it twice.
  const seedHandledRef = useRef(false);

  const sendMessage = useCallback(async (rawText: string, opts?: { withScreenshots?: boolean }) => {
    // Only the composer's own Send attaches screenshots; a follow-up chip or a seeded question never does.
    const turnShots = opts?.withScreenshots && canPasteShots ? shots : [];
    const typed = rawText.trim();
    const text = typed || (turnShots.length ? SCREENSHOT_DEFAULT_PROMPT : '');
    if (!text || isStreaming || !email) return;

    // Pro gate: don't even send for free users — show the upgrade modal.
    if (isFree) {
      setShowUpgrade(true);
      return;
    }

    // The route caps the images' base64 in total (Vercel body limit): refuse plainly before sending, keep everything.
    if (turnShots.length && !screenshotsFit(turnShots)) { setShotNote(SCREENSHOT_MESSAGES.total); return; }

    // Build the history payload from existing messages BEFORE we mutate state
    const historyForServer = messages
      .filter(m => !m.errored && !m.excludeFromHistory)
      .slice(-6)
      .map(m => ({ role: m.role, content: m.content, ...(m.role === 'assistant' && m.ledger ? { sources: m.ledger } : {}) }));
    const priorAssistantCount = messages.filter(m => m.role === 'assistant' && !m.errored).length;
    const turnToken = ++turnSeqRef.current;
    userStoppedRef.current = false;
    recoveryAbortRef.current?.abort();
    recoveryAbortRef.current = null;

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: 'user',
      // The transcript carries a marker, never the image (the server stores the same marker).
      content: turnShots.length ? `${text}\n\n${screenshotMarker(turnShots.length)}` : text,
    };
    const assistantMsg: ChatMessage = {
      id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: 'assistant',
      content: '',
      isStreaming: true,
    };

    setMessages(prev => [...prev, userMsg, assistantMsg]);
    setInput('');
    setIsStreaming(true);
    // Hand the screenshots to this turn: off the composer now; restored only if the server refuses them.
    let shotsRestored = false;
    if (turnShots.length) { setShots([]); setShotNote(null); }

    const controller = new AbortController();
    abortRef.current = controller;
    let activeSessionId: string | null = sessionId || null;
    let isResearchMode = false;
    let finalContent = ''; // full answer text — used to fetch contextual follow-ups
    // Follow-ups only after a real outcome: a downloadable/report, or a finished
    // Q&A answer. Never invent "what next?" chips while the turn is still gathering.
    let sawOutcome = false;
    let sawDone = false;
    let turnErrored = false;

    const requestFollowups = (answerText: string) => {
      authedFetch('/api/app/chat/suggestions', email, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // The customer's earlier messages, so a next step never asks for something already said (2026-11-22).
        body: JSON.stringify({ email, message: text, answer: answerText, earlier: historyForServer.filter((h) => h.role === 'user').slice(-6).map((h) => customerText(String(h.content || ''))) }),
      })
        .then(r => r.json())
        .then(d => {
          const s = Array.isArray(d?.suggestions) ? d.suggestions.filter((x: unknown): x is string => typeof x === 'string') : [];
          if (s.length) setMessages(prev => prev.map(m => m.id === assistantMsg.id ? { ...m, followups: s } : m));
        })
        .catch(() => { /* no chips on failure */ });
    };

    try {
      const res = await authedFetch('/api/app/chat', email, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email,
          message: text,
          sessionId: sessionId || undefined,
          // Which surface is asking, so the server offers only /app actions (app-actions/propose.ts).
          surface: 'app',
          history: historyForServer,
          ...opportunityContextField(attachedOpp),
          ...(connectedFiles.length ? { connectedFiles: connectedFiles.map((f) => f.handle) } : {}),
          ...(pickedDocs.length ? { vaultDocuments: pickedDocs.map((d) => d.id) } : {}),
          ...screenshotsField(turnShots),
        }),
        signal: controller.signal,
      });

      if (turnShots.length && (res.status === 400 || res.status === 413 || res.status === 415 || res.status === 422)) {
        // The server would not read the screenshot(s). Nothing was answered: drop the optimistic bubbles and give
        // the customer back exactly what they typed and attached, with a plain note.
        setMessages(prev => prev.filter(m => m.id !== userMsg.id && m.id !== assistantMsg.id));
        setInput(rawText);
        setShots(turnShots);
        shotsRestored = true;
        setShotNote(screenshotRefusalNote(await res.json().catch(() => null)));
        return;
      }

      if (res.status === 403) {
        // Server says Pro-required (e.g. tier prop stale after a downgrade).
        // Drop the optimistic bubbles and surface the upgrade modal instead
        // of a cryptic error.
        setMessages(prev => prev.filter(m => m.id !== userMsg.id && m.id !== assistantMsg.id));
        setShowUpgrade(true);
        return;
      }
      if (!res.ok || !res.body) {
        // B2: the response body is never shown (it can carry server or provider detail).
        console.error('[MindyChat] chat request failed', res.status);
        setMessages(prev => prev.map(m =>
          m.id === assistantMsg.id
            ? { ...m, content: customerErrorMessage('service_unavailable'), errored: true, isStreaming: false }
            : m
        ));
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let leftover = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = leftover + decoder.decode(value, { stream: true });
        const lines = text.split('\n');
        leftover = lines.pop() || '';
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload) continue;
          try {
            const evt = JSON.parse(payload);
            if (evt.type === 'mode') {
              const label = researchTagFromEvent(evt);
              if (evt.mode === 'research' || label) isResearchMode = true;
              if (label) setMessages(prev => prev.map(m => m.id === assistantMsg.id ? { ...m, modeLabel: label } : m));
            } else if (evt.type === 'session' && evt.sessionId) {
              activeSessionId = evt.sessionId;
              setSessionId(evt.sessionId);
            } else if (evt.type === 'token' && typeof evt.content === 'string') {
              finalContent += evt.content;
              setMessages(prev => prev.map(m =>
                m.id === assistantMsg.id
                  ? { ...m, content: m.content + evt.content, ...(m.progress && !m.progressDoneAt ? { progressDoneAt: Date.now() } : {}) }
                  : m
              ));
            } else if (evt.type === 'action') {
              // Only an app.navigate to a known destination, or a settings write the client re-validates, becomes a
              // card; anything else renders nothing.
              const settingsAct = parseSettingsAction(evt);
              if (settingsAct) {
                setMessages(prev => prev.map(m => (m.id === assistantMsg.id && !m.settingsAction ? { ...m, settingsAction: settingsAct } : m)));
              }
              const recordAct = settingsAct ? null : parseRecordAction(evt);
              if (recordAct) {
                setMessages(prev => prev.map(m =>
                  m.id === assistantMsg.id && !(m.recordActions || []).some((a) => a.id === recordAct.id) && (m.recordActions || []).length < 3
                    ? { ...m, recordActions: [...(m.recordActions || []), recordAct] }
                    : m
                ));
              }
              const nav = settingsAct || recordAct ? null : parseNavAction(evt);
              if (nav) {
                setMessages(prev => prev.map(m =>
                  m.id === assistantMsg.id && !(m.navActions || []).some((a) => a.id === nav.id) && (m.navActions || []).length < 3
                    ? { ...m, navActions: [...(m.navActions || []), nav] }
                    : m
                ));
              }
            } else if (evt.type === 'deliverables' && Array.isArray(evt.files)) {
              const files = (evt.files as GeneratedDownloadFile[]).filter(
                (f) => f && typeof f.document_id === 'string' && typeof f.format === 'string',
              );
              if (files.length) {
                sawOutcome = true;
                setMessages(prev => prev.map(m =>
                  m.id === assistantMsg.id
                    ? {
                        ...m,
                        deliverables: files,
                        ...(typeof evt.pdf_note === 'string' ? { deliverablePdfNote: evt.pdf_note } : {}),
                      }
                    : m
                ));
              }
            } else if (evt.type === 'market_report' && typeof evt.html === 'string' && evt.html) {
              sawOutcome = true;
              const report: ChatInlineReport = {
                html: evt.html,
                title: typeof evt.title === 'string' && evt.title ? evt.title : 'Market report',
                url: typeof evt.url === 'string' ? evt.url : null,
                reportId: validReportId(evt.report_id) ? evt.report_id : null,
              };
              setMessages(prev => prev.map(m => m.id === assistantMsg.id ? { ...m, report } : m));
            } else if (evt.type === 'sources' && evt.ledger && typeof evt.ledger === 'object') {
              setMessages(prev => prev.map(m =>
                m.id === assistantMsg.id ? { ...m, ledger: evt.ledger } : m
              ));
            } else if (evt.type === 'citations' && Array.isArray(evt.sources)) {
              if (evt.sources.length) sawOutcome = true;
              setMessages(prev => prev.map(m =>
                m.id === assistantMsg.id ? { ...m, citations: evt.sources } : m
              ));
            } else if (evt.type === 'progress' && typeof evt.message === 'string') {
              // A research step, not a warning: it goes in the progress panel (timer, current step, Show steps).
              const at = Date.now();
              setMessages(prev => prev.map(m =>
                m.id === assistantMsg.id ? { ...m, progress: addProgress(m.progress ?? startProgress(at), evt, at) } : m
              ));
            } else if (evt.type === 'notice' && typeof evt.message === 'string') {
              if (evt.code === 'private_docs_marker_unpersisted') {
                // #3111: if both DB and KV failed to lock this private-docs conversation, keep the answer visible
                // with the warning notice, but stop forwarding prior history and start a fresh session next turn.
                setSessionId(null);
                setMessages(prev => prev.map(m => ({
                  ...m,
                  excludeFromHistory: true,
                  ...(m.id === assistantMsg.id ? { notices: [...(m.notices || []), evt.message] } : {}),
                })));
              } else {
                setMessages(prev => prev.map(m =>
                  m.id === assistantMsg.id ? { ...m, notices: [...(m.notices || []), evt.message] } : m
                ));
              }
            } else if (evt.type === 'error') {
              turnErrored = true;
              setMessages(prev => prev.map(m =>
                m.id === assistantMsg.id
                  // B2: only messages from the fixed customer-safe table are displayed verbatim.
                  ? {
                      ...m,
                      content: m.content || (CUSTOMER_ERROR_MESSAGES.includes(evt.message) ? evt.message : customerErrorMessage('answer_unavailable')),
                      errored: true,
                      isStreaming: false,
                      ...(m.progress && !m.progressDoneAt ? { progressDoneAt: Date.now() } : {}),
                    }
                  : m
              ));
            } else if (evt.type === 'done') {
              sawDone = true;
              setMessages(prev => prev.map(m =>
                m.id === assistantMsg.id ? { ...m, isStreaming: false } : m
              ));
            }
          } catch {
            // Ignore unparseable lines — usually SSE keep-alive comments
          }
        }
      }

      // If the proxy/browser closed the stream before emitting done/error/content, treat it as a stream drop
      // so research-mode turns can recover the persisted answer from chat-sessions.
      if (!sawDone && !turnErrored && !finalContent && !sawOutcome) {
        throw new Error('stream_closed_without_done');
      }
      if (!sawDone && !turnErrored) {
        setMessages(prev => prev.map(m =>
          m.id === assistantMsg.id ? { ...m, isStreaming: false } : m
        ));
      }

      // Contextual "what next?" chips — only after an outcome lands (files, report,
      // citations, or a finished Q&A answer). Never while the turn failed or is empty.
      const answerOutcome = !turnErrored && finalContent.trim().length >= 80;
      if (sawOutcome || answerOutcome) {
        requestFollowups(finalContent);
      }
    } catch (err) {
      console.error('[MindyChat] stream failed', err);
      // Research turns keep running on the server via Next.js after() and save to mindy_chat_sessions
      // even if Safari/iPadOS or a proxy drops the open stream. Poll briefly to recover the saved answer
      // before surfacing a connection error.
      if (!userStoppedRef.current && !finalContent && isResearchMode && activeSessionId && mountedRef.current && turnSeqRef.current === turnToken) {
        const checkAt = Date.now();
        setMessages(prev => prev.map(m =>
          m.id === assistantMsg.id && m.progress
            ? { ...m, progress: addProgress(m.progress, { message: 'Connection interrupted — checking for your finished answer.', phase: 'checking' }, checkAt) }
            : m
        ));
        const recoveryAbort = new AbortController();
        recoveryAbortRef.current = recoveryAbort;
        const sidToRecover = activeSessionId;
        const recovered = await pollForRecoveredAnswer<SavedSessionMessage>({
          priorAssistantCount,
          signal: recoveryAbort.signal,
          shouldStop: () => userStoppedRef.current || !mountedRef.current || turnSeqRef.current !== turnToken,
          fetchMessages: async () => {
            const r = await authedFetch(
              `/api/app/chat-sessions?email=${encodeURIComponent(email)}&sessionId=${encodeURIComponent(sidToRecover)}`,
              email,
              { signal: recoveryAbort.signal },
            );
            const data = await r.json().catch(() => null);
            return data?.success && Array.isArray(data.messages) ? (data.messages as SavedSessionMessage[]) : null;
          },
        });
        if (recoveryAbortRef.current === recoveryAbort) recoveryAbortRef.current = null;
        if (recovered && mountedRef.current && turnSeqRef.current === turnToken) {
          const mapped = mapSavedSessionMessage(recovered);
          setMessages(prev => prev.map(m =>
            m.id === assistantMsg.id
              ? {
                  ...m,
                  content: mapped.content,
                  citations: mapped.citations,
                  ...(mapped.deliverables ? { deliverables: mapped.deliverables } : {}),
                  ...(mapped.deliverablePdfNote !== undefined ? { deliverablePdfNote: mapped.deliverablePdfNote } : {}),
                  ...(mapped.savedReport ? { savedReport: mapped.savedReport } : {}),
                  ...(mapped.modeLabel ? { modeLabel: mapped.modeLabel } : {}),
                  ...(m.progress && !m.progressDoneAt ? { progressDoneAt: Date.now() } : {}),
                  errored: false,
                  isStreaming: false,
                }
              : m
          ));
          if (mapped.content.trim().length >= 80 || mapped.deliverables?.length || mapped.savedReport || mapped.citations?.length) {
            requestFollowups(mapped.content);
          }
          return;
        }
      }
      if (!mountedRef.current || turnSeqRef.current !== turnToken) return;
      setMessages(prev => prev.map(m =>
        m.id === assistantMsg.id
          ? {
              ...m,
              content: m.content || customerErrorMessage('connection_failed'),
              errored: true,
              isStreaming: false,
              ...(m.progress && !m.progressDoneAt ? { progressDoneAt: Date.now() } : {}),
            }
          : m
      ));
    } finally {
      if (!shotsRestored) turnShots.forEach((x) => URL.revokeObjectURL(x.previewUrl));
      setIsStreaming(false);
      abortRef.current = null;
      inputRef.current?.focus();
    }
  }, [email, isStreaming, messages, sessionId, isFree, attachedOpp, connectedFiles, pickedDocs, canPasteShots, shots]);

  // --- Conversation history ----------------------------------------
  // `beforeApply` runs right before the list is applied, so a caller can capture keyboard focus when the row
  // actually moves (the refresh after an unconfirmed pin), not when the request was issued.
  const loadSessions = useCallback(async (opts?: { beforeApply?: () => void }): Promise<HistorySession[] | null> => {
    if (!email) return null;
    const reqId = ++listReqSeqRef.current;
    const startEpoch = pinEpochRef.current;
    try {
      const res = await authedFetch(`/api/app/chat-sessions?email=${encodeURIComponent(email)}`, email);
      const data = await res.json().catch(() => null);
      // Latest request wins: a response older than one already applied is stale, whatever order they land in.
      if (data?.success && reqId > listAppliedRef.current) {
        listAppliedRef.current = reqId;
        const overrides = pinOverridesRef.current;
        const deleted = deletedSessionsRef.current;
        const listed: HistorySession[] = (data.sessions || []).filter((row: HistorySession) => !deleted.has(row.id)).map((row: HistorySession) => {
          const o = overrides.get(row.id);
          return o && (o.pending || o.epoch > startEpoch) ? { ...row, pinned_at: o.pinned_at } : row;
        });
        // A settled change older than this GET is already reflected in it: forget it.
        for (const [id, o] of overrides) if (!o.pending && o.epoch <= startEpoch) overrides.delete(id);
        // This GET was issued after these deletes, so the server no longer lists them: forget the markers.
        for (const [id, seq] of deleted) if (reqId > seq) deleted.delete(id);
        opts?.beforeApply?.();
        setSessions(listed);
        return listed;
      }
    } catch { /* non-fatal */ }
    return null;
  }, [email]);

  // Load the session list on mount.
  useEffect(() => { loadSessions(); }, [loadSessions]);

  // Refresh the list when a stream finishes (a new session may have been
  // created, or an existing one's title/updated_at changed).
  useEffect(() => {
    if (!isStreaming) loadSessions();
  }, [isStreaming, loadSessions]);

  // Open a past conversation: load its messages into the view.
  // Allow re-opening the active session when a turn errored so clicking the saved row in Recents
  // loads an answer that finished on the server after the stream dropped.
  const openSession = useCallback(async (sid: string) => {
    if (!email || loadingSession || (sid === sessionId && !hasErroredMsgRef.current)) return;
    turnSeqRef.current += 1;
    recoveryAbortRef.current?.abort();
    recoveryAbortRef.current = null;
    setLoadingSession(true);
    try {
      const res = await authedFetch(`/api/app/chat-sessions?email=${encodeURIComponent(email)}&sessionId=${encodeURIComponent(sid)}`, email);
      const data = await res.json().catch(() => null);
      if (data?.success) {
        setMessages((data.messages || []).map((m: SavedSessionMessage) => mapSavedSessionMessage(m)));
        setSessionId(sid);
        if (isPhoneWidth()) setSidebarOpen(false);
      }
    } catch { /* non-fatal */ } finally {
      setLoadingSession(false);
    }
  }, [email, loadingSession, sessionId, isPhoneWidth]);

  // Drop a Map selection the customer explicitly dismissed (chip X / New chat) so remount does not re-attach it.
  const clearMapSelectedOpp = useCallback(() => {
    try { sessionStorage.setItem(MAP_SELECTED_OPP_KEY, serializeMapSelectedOpp(null)); } catch { /* unavailable */ }
  }, []);

  // Start a fresh conversation.
  const startNewChat = useCallback(() => {
    turnSeqRef.current += 1;
    recoveryAbortRef.current?.abort();
    recoveryAbortRef.current = null;
    setMessages([]);
    setSessionId(null);
    setAttachedOpp(null);
    setConnectedFiles([]);
    setPickedDocs([]);
    try { sessionStorage.removeItem(LAST_CHAT_SESSION_KEY); } catch { /* unavailable */ }
    clearMapSelectedOpp();
    if (isPhoneWidth()) setSidebarOpen(false);
    inputRef.current?.focus();
  }, [clearMapSelectedOpp, isPhoneWidth]);

  // Delete a conversation from history. Called only from the row's confirm step. The row is removed only once
  // the server says the delete worked: a non-2xx (or a network error) keeps it and says so, so a conversation
  // never looks deleted when it was not.
  const deleteSession = useCallback(async (sid: string) => {
    if (!email) return;
    setDeletingId(sid);
    setDeleteErrorId(null);
    let ok = false;
    try {
      const res = await authedFetch('/api/app/chat-sessions', email, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, sessionId: sid }),
      });
      ok = res.ok;
    } catch { ok = false; }
    setDeletingId(null);
    if (!ok) { setDeleteErrorId(sid); return; }
    setConfirmDeleteId(null);
    deletedSessionsRef.current.set(sid, listReqSeqRef.current);
    setSessions(prev => prev.filter(s => s.id !== sid));
    if (sid === sessionId) startNewChat();
  }, [email, sessionId, startNewChat]);

  const toggleSection = useCallback((section: HistorySection) => {
    setCollapsedSections(prev => {
      const next = { ...prev, [section]: !prev[section] };
      try { localStorage.setItem(HISTORY_SECTIONS_KEY, JSON.stringify(next)); } catch { /* unavailable */ }
      return next;
    });
  }, []);

  // Arm focus-follow when keyboard focus is inside the row that is about to move.
  const followFocus = useCallback((sid: string) => {
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    const rowEl = active instanceof HTMLElement ? active.closest('[data-testid="chat-history-row"]') : null;
    if (rowEl?.getAttribute('data-session-id') === sid) focusFollowRef.current = sid;
  }, []);

  // Pin / unpin a conversation. Optimistic: the row moves at once; a failed PATCH puts it back and says so.
  // When the outcome is UNKNOWN (network error, a gateway 502/504 or other non-2xx our route did not answer, or a
  // 2xx we could not read) the SAME PATCH is sent once more while the row stays pending. Setting a pin state is
  // idempotent, so the retry is safe whether the first request failed, committed, or is still in flight, and it
  // answers for this one row (a list re-read cannot: it can be overtaken, read before a slow write lands, or not
  // contain the row). One result is published per attempt; no click can overlap it.
  const togglePin = useCallback(async (sid: string) => {
    if (!email) return;
    const current = sessions.find(s => s.id === sid);
    if (!current) return;
    if (pinPendingRef.current.has(sid)) return;
    const before = current.pinned_at ?? null;
    const pinned = !before;
    const label = current.title || 'Untitled';
    const failMessage = pinned ? "Couldn't pin. Try again." : "Couldn't unpin. Try again.";
    pinPendingRef.current.add(sid);
    setPinPending(new Set(pinPendingRef.current));
    setPinError(null);
    const optimistic = pinned ? new Date().toISOString() : null;
    notePinChange(sid, optimistic, true);
    followFocus(sid);
    setSessions(prev => prev.map(s => (s.id === sid ? { ...s, pinned_at: optimistic } : s)));

    const sendPin = async (): Promise<{ saved: HistorySession | null; serverMessage: string | null; ambiguous: boolean }> => {
      try {
        const res = await authedFetch('/api/app/chat-sessions', email, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, sessionId: sid, pinned }),
        });
        const data = await res.json().catch(() => null);
        if (res.ok) {
          const saved = data?.session && typeof data.session.id === 'string' ? (data.session as HistorySession) : null;
          return { saved, serverMessage: null, ambiguous: !saved };
        }
        // Our route always answers a refusal with JSON { error }. A 502/504, or a non-2xx without that body,
        // came from something in front of it (gateway, timeout): the write may still have committed.
        if (typeof data?.error !== 'string' || res.status === 502 || res.status === 504) return { saved: null, serverMessage: null, ambiguous: true };
        return { saved: null, serverMessage: data.error === 'pin_limit' && typeof data.message === 'string' ? data.message : null, ambiguous: false };
      } catch {
        return { saved: null, serverMessage: null, ambiguous: true };
      }
    };
    let out = await sendPin();
    // Once the first attempt is ambiguous it may have committed, so a later definite refusal (e.g. a JSON 500 on
    // the retry) does not prove the change failed: only a success settles it; anything else is "unconfirmed".
    const firstAmbiguous = out.ambiguous;
    if (out.ambiguous) out = await sendPin();
    const unconfirmed = !out.saved && firstAmbiguous;

    // Focus is captured here, right before the row moves, wherever the user put it while the request ran.
    const settle = (pinnedAt: string | null) => {
      notePinChange(sid, pinnedAt, false);
      followFocus(sid);
      setSessions(prev => prev.map(s => (s.id === sid ? { ...s, pinned_at: pinnedAt } : s)));
      pinPendingRef.current.delete(sid);
      setPinPending(new Set(pinPendingRef.current));
    };
    if (out.saved) {
      const serverPinnedAt = out.saved.pinned_at ?? null;
      settle(serverPinnedAt);
      announceHistory(serverPinnedAt ? `Pinned ${label}.` : `Unpinned ${label}.`);
      return;
    }
    settle(before);
    const message = unconfirmed ? "Couldn't confirm. Try again." : (out.serverMessage || failMessage);
    setPinError({ id: sid, message });
    // Spoken message names the conversation, so overlapping failures on different rows never collapse into one
    // unchanged string. Still unknown after the retry: say so, and refresh the list to show what the server holds.
    if (unconfirmed) {
      announceHistory(`Couldn't confirm the change to ${label}. Try again.`);
      // When the refresh shows the requested state did land, drop the stale "couldn't confirm" so it does not
      // invite a click that undoes the change, and say what actually happened.
      void loadSessions({ beforeApply: () => followFocus(sid) }).then((fresh) => {
        // A newer attempt on this row owns it now (its optimistic value masks the server's in `fresh`): stay quiet.
        if (pinPendingRef.current.has(sid)) return;
        const row = fresh?.find(s => s.id === sid);
        if (row && !!row.pinned_at === pinned) {
          setPinError(prev => (prev?.id === sid ? null : prev));
          announceHistory(pinned ? `Pinned ${label}.` : `Unpinned ${label}.`);
        }
      });
    } else {
      announceHistory(out.serverMessage ? `${out.serverMessage} (${label})` : `${pinned ? "Couldn't pin" : "Couldn't unpin"} ${label}. Try again.`);
    }
  }, [email, sessions, notePinChange, followFocus, loadSessions, announceHistory]);

  // After a pin/unpin render: put focus back on the moved row's pin control, or — when the row is not rendered
  // (its section is collapsed, or it sits past "Show more") — on its section header, never on <body>.
  useEffect(() => {
    const sid = focusFollowRef.current;
    if (!sid) return;
    focusFollowRef.current = null;
    const aside = historyAsideRef.current;
    if (!aside) return;
    // Match the attribute directly instead of building a selector from the id (no escaping concerns).
    const rowEl = Array.from(aside.querySelectorAll<HTMLElement>('[data-testid="chat-history-row"]')).find(r => r.getAttribute('data-session-id') === sid);
    const control = rowEl?.querySelector<HTMLElement>('[data-pin-control]');
    if (control) { control.focus(); return; }
    const row = sessions.find(s => s.id === sid);
    const section: HistorySection = row?.pinned_at ? 'pinned' : 'recents';
    aside.querySelector<HTMLElement>(`[data-testid="chat-history-section-${section}"]`)?.focus();
  }, [sessions, collapsedSections]);

  // Voice-pivot handoff: when the voice modal classifies the user's
  // recording as a question (not a pursuit), it stashes the transcript
  // in sessionStorage and switches the panel to 'chat'. We pick it up
  // here on mount and auto-send so the user sees Mindy answering
  // without having to retype.
  useEffect(() => {
    if (seedHandledRef.current || !email) return;
    let seed: string | null = null;
    try {
      seed = sessionStorage.getItem('mindy_chat_seed');
      if (seed) sessionStorage.removeItem('mindy_chat_seed');
    } catch {
      // sessionStorage unavailable (e.g. iOS private browsing) — skip
    }
    if (seed && seed.trim()) {
      seedHandledRef.current = true;
      // Defer so React commits the state for `messages` before we
      // start streaming. Without this, sendMessage's history snapshot
      // sees a stale empty list — fine here, but the defer keeps
      // behavior predictable if we later add greeting state.
      setTimeout(() => sendMessage(seed!.trim()), 50);
    }
  }, [email, sendMessage]);

  // A finished signup lands here with one question left in the box (signup-landing.ts). It fills the composer
  // once and is never sent for the customer: they choose to ask. Read-once, so a reload never refills it.
  useEffect(() => {
    // Deferred like the voice seed above: the draft is read (and removed) inside the callback, so a cancelled
    // first mount never consumes it, and the composer state is set outside the effect body.
    const id = setTimeout(() => {
      let store: Storage | null = null;
      try { store = window.sessionStorage; } catch { /* unavailable */ }
      const draft = takeChatDraft(store);
      if (draft) setInput((cur) => (cur.trim() ? cur : draft));
    }, 0);
    return () => clearTimeout(id);
  }, []);

  // Persist the active session so Map ↔ Chat remounts do not wipe an in-progress conversation.
  // Never clear on the initial null mount — that would erase the key before the boot restore runs.
  useEffect(() => {
    if (!sessionId) return;
    try { sessionStorage.setItem(LAST_CHAT_SESSION_KEY, sessionId); } catch { /* unavailable */ }
  }, [sessionId]);

  // Boot once: drawer handoff (consume) → else last session + Map selection (peek). Never auto-sends.
  // Map selection uses the same context.notice_id path the server already loads authoritatively.
  const handoffHandledRef = useRef(false);
  useEffect(() => {
    if (handoffHandledRef.current || !email) return;
    handoffHandledRef.current = true;
    let handoffRaw: string | null = null;
    let mapRaw: string | null = null;
    let lastRaw: string | null = null;
    let fromMapFlag = false;
    try {
      handoffRaw = sessionStorage.getItem(CHAT_HANDOFF_KEY);
      if (handoffRaw) sessionStorage.removeItem(CHAT_HANDOFF_KEY);
      mapRaw = sessionStorage.getItem(MAP_SELECTED_OPP_KEY);
      lastRaw = sessionStorage.getItem(LAST_CHAT_SESSION_KEY);
      fromMapFlag = sessionStorage.getItem('mindy_chat_from_map') === '1';
      if (fromMapFlag) sessionStorage.removeItem('mindy_chat_from_map');
    } catch { /* sessionStorage unavailable */ }
    const h = parseChatHandoff(handoffRaw);
    const mapOpp = parseMapSelectedOpp(mapRaw);
    const lastSid = parseLastChatSessionId(lastRaw);
    if (fromMapFlag || h || mapOpp) setFromMap(true);
    if (h?.opportunity) setAttachedOpp(h.opportunity);
    else if (mapOpp) setAttachedOpp(mapOpp);
    if (h?.sessionId) openSession(h.sessionId);
    else if (lastSid) openSession(lastSid);
    if (h || mapOpp || lastSid) inputRef.current?.focus();
  }, [email, openSession]);

  // "Start a proposal" (user click only): track the attached notice, make sure its documents are fetched,
  // and open Proposals on that pursuit. See src/lib/chat/start-proposal.ts.
  const startProposal = useCallback(async () => {
    if (!email || !attachedOpp || proposalState === 'working') return;
    setProposalState('working');
    const r = await startProposalFromNotice(
      (url, init) => authedFetch(url, email, init),
      email,
      { notice_id: attachedOpp.notice_id, title: attachedOpp.title, deadline: attachedOpp.deadline },
    );
    if (!r.ok) { setProposalState('failed'); return; }
    setProposalState('idle');
    if (onPanelChange) onPanelChange('proposals', { pursuit_id: r.pursuitId });
    else window.location.href = r.href;
  }, [email, attachedOpp, proposalState, onPanelChange]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends; Shift+Enter inserts a newline (Claude-style). Cmd/Ctrl+Enter still sends.
    // Ignore Enter while an IME composition is in progress (e.g. Japanese/Chinese input).
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    if (e.shiftKey) return;
    e.preventDefault();
    if (!isStreaming) sendMessage(input, { withScreenshots: true });
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!canPasteShots || isStreaming) return;
    const hasFile = Array.from(e.clipboardData?.items || []).some((i) => i.kind === 'file');
    if (!hasFile) return; // ordinary text paste
    e.preventDefault();
    void addScreenshots(e.clipboardData);
  };
  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (!canPasteShots || isStreaming || !e.dataTransfer?.files?.length) return;
    e.preventDefault();
    void addScreenshots(e.dataTransfer);
  };
  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (canPasteShots && Array.from(e.dataTransfer?.types || []).includes('Files')) e.preventDefault();
  };

  const handleStop = () => {
    userStoppedRef.current = true;
    abortRef.current?.abort();
    abortRef.current = null;
    recoveryAbortRef.current?.abort();
    recoveryAbortRef.current = null;
  };

  if (!email) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-muted text-sm">Sign in to chat with Mindy.</div>
      </div>
    );
  }

  return (
    // dvh tracks the visible area under mobile browser toolbars (100vh is taller than what is on screen).
    <div className="relative flex h-[calc(100dvh-73px)] bg-ground-deep text-white">
      {/* Conversation history sidebar */}
      {sidebarOpen && (
        <aside ref={historyAsideRef} className="absolute inset-y-0 left-0 z-20 w-60 max-w-[85%] shadow-xl bg-ground-deep md:static md:max-w-none md:shadow-none md:bg-ground/40 shrink-0 border-r border-surface flex flex-col">
          <div className="p-3 shrink-0">
            <button
              onClick={startNewChat}
              className="w-full flex items-center justify-center gap-2 rounded-lg bg-purple-600 hover:bg-purple-500 px-3 py-2 text-sm font-medium text-white transition-colors"
            >
              + New chat
            </button>
          </div>
          <div role="log" aria-live="polite" aria-relevant="additions" data-testid="chat-history-status" className="sr-only">
            {historyAnnouncements.map(a => <p key={a.id} data-testid="chat-history-status-item">{a.text}</p>)}
          </div>
          <div className="flex-1 overflow-y-auto px-2 pb-3 space-y-0.5">
            {sessions.length === 0 ? (
              <>
                <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-faint">History</div>
                <div className="px-2 py-2 text-xs text-faint">No saved conversations yet.</div>
              </>
            ) : (() => {
              const needle = historyQuery.trim().toLowerCase();
              const searching = needle.length > 0;
              const shown = searching ? sessions.filter(s => (s.title || 'Untitled').toLowerCase().includes(needle)) : sessions;
              const pinnedList = shown.filter(s => !!s.pinned_at)
                .sort((a, b) => String(b.pinned_at).localeCompare(String(a.pinned_at)));
              const recentList = shown.filter(s => !s.pinned_at)
                .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
              // A search shows every match: no "Show more" cap and no collapsed section hides one.
              const visibleRecents = showAllRecents || searching ? recentList : recentList.slice(0, RECENTS_VISIBLE);
              const hiddenRecents = recentList.length - visibleRecents.length;
              const renderRow = (s: HistorySession) => {
                const isPinned = !!s.pinned_at;
                return (
                <div key={s.id} data-testid="chat-history-row" data-session-id={s.id}>
                <div
                  className={`group flex items-center gap-1 rounded-md px-2 py-1.5 text-sm cursor-pointer transition-colors ${
                    s.id === sessionId ? 'bg-surface text-white' : 'text-ink-soft hover:bg-surface/60'
                  }`}
                  onClick={() => openSession(s.id)}
                >
                  {/* A real button, so Tab reaches the conversation itself, not only its Pin/Delete controls. */}
                  <button
                    type="button"
                    data-testid="chat-history-open"
                    aria-current={s.id === sessionId ? 'true' : undefined}
                    onClick={(e) => { e.stopPropagation(); void openSession(s.id); }}
                    className="min-w-0 flex-1 truncate text-left rounded-sm focus:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                    title={s.title || 'Untitled'}
                  >
                    <span>{s.title || 'Untitled'}</span>
                  </button>
                  {confirmDeleteId !== s.id && (
                    <button
                      type="button"
                      data-pin-control=""
                      aria-disabled={pinPending.has(s.id) ? 'true' : undefined}
                      data-pending={pinPending.has(s.id) ? 'true' : undefined}
                      onClick={(e) => { e.stopPropagation(); if (pinPending.has(s.id)) return; void togglePin(s.id); }}
                      className={`shrink-0 opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100 text-faint px-1 ${pinPending.has(s.id) ? 'cursor-wait' : 'hover:text-white'}`}
                      title={isPinned ? 'Unpin conversation' : 'Pin conversation'}
                      aria-label={isPinned ? 'Unpin conversation' : 'Pin conversation'}
                    >
                      {isPinned
                        ? <PinOff className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                        : <Pin className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />}
                    </button>
                  )}
                  {confirmDeleteId !== s.id && (
                    <button
                      onClick={(e) => { e.stopPropagation(); setDeleteErrorId(null); setConfirmDeleteId(s.id); }}
                      className="shrink-0 opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100 text-faint hover:text-red-400 text-xs px-1"
                      title="Delete conversation"
                      aria-label="Delete conversation"
                    >
                      ×
                    </button>
                  )}
                </div>
                {pinError?.id === s.id && (
                  <div data-testid="chat-history-pin-error" className="px-2 pb-1 text-xs text-red-400">
                    {pinError.message}
                  </div>
                )}
                {confirmDeleteId === s.id && (
                  <div role="group" aria-label="Confirm delete" data-testid="chat-history-confirm" className="flex flex-wrap items-center gap-2 px-2 pb-2 text-xs text-ink-soft">
                    <span>Delete this conversation?</span>
                    <button
                      type="button"
                      data-testid="chat-history-delete-yes"
                      disabled={deletingId === s.id}
                      onClick={() => { void deleteSession(s.id); }}
                      className="rounded bg-red-700 hover:bg-red-600 disabled:opacity-60 px-2 py-0.5 font-semibold text-white"
                    >
                      Delete
                    </button>
                    <button
                      type="button"
                      data-testid="chat-history-delete-no"
                      autoFocus
                      onClick={() => { setConfirmDeleteId(null); setDeleteErrorId(null); }}
                      className="rounded border border-surface px-2 py-0.5 font-semibold text-ink-soft hover:bg-surface/60"
                    >
                      Cancel
                    </button>
                    {deleteErrorId === s.id && (
                      <span role="alert" className="basis-full text-red-400">Couldn&apos;t delete. Try again.</span>
                    )}
                  </div>
                )}
                </div>
                );
              };
              const sectionHeader = (section: HistorySection, label: string) => {
                const collapsed = !searching && collapsedSections[section];
                const Chevron = collapsed ? ChevronRight : ChevronDown;
                return (
                  <button
                    type="button"
                    data-testid={`chat-history-section-${section}`}
                    aria-expanded={!collapsed}
                    aria-controls={`chat-history-${section}-list`}
                    onClick={() => toggleSection(section)}
                    className="w-full flex items-center gap-1 rounded px-2 py-1 text-[10px] uppercase tracking-wider text-faint hover:text-ink-soft focus:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                  >
                    <span>{label}</span>
                    <Chevron className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
                  </button>
                );
              };
              return (
                <>
                  <input
                    type="search"
                    value={historyQuery}
                    onChange={(e) => setHistoryQuery(e.target.value)}
                    placeholder="Search chats"
                    aria-label="Search chats"
                    data-testid="chat-history-search"
                    className="mb-2 w-full rounded-md border border-surface bg-ground-deep px-2 py-1.5 text-xs text-white placeholder:text-faint focus:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                  />
                  {searching && shown.length === 0 && (
                    <div data-testid="chat-history-no-match" className="px-2 py-2 text-xs text-faint">No chats match</div>
                  )}
                  {pinnedList.length > 0 && (
                    <div data-testid="chat-history-pinned">
                      {sectionHeader('pinned', 'Pinned')}
                      {(searching || !collapsedSections.pinned) && (
                        <div id="chat-history-pinned-list" className="space-y-0.5">{pinnedList.map(renderRow)}</div>
                      )}
                    </div>
                  )}
                  {recentList.length > 0 && (
                    <div data-testid="chat-history-recents" className={pinnedList.length > 0 ? 'pt-2' : undefined}>
                      {sectionHeader('recents', 'Recents')}
                      {(searching || !collapsedSections.recents) && (
                        <div id="chat-history-recents-list" className="space-y-0.5">
                          {visibleRecents.map(renderRow)}
                          {hiddenRecents > 0 && (
                            <button
                              type="button"
                              data-testid="chat-history-show-more"
                              onClick={() => setShowAllRecents(true)}
                              className="w-full text-left rounded-md px-2 py-1.5 text-xs text-muted hover:text-white hover:bg-surface/60"
                            >
                              Show more ({hiddenRecents})
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        </aside>
      )}

      {/* Main chat column */}
      <div className="flex flex-col flex-1 min-w-0">
      {/* Header */}
      <header className="px-4 md:px-6 py-3 [@media(max-height:500px)]:py-1.5 border-b border-surface bg-ground-deep/95 backdrop-blur shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setSidebarOpen(o => !o)}
              className="inline-flex items-center text-muted hover:text-white p-1 rounded hover:bg-surface transition-colors"
              title={sidebarOpen ? 'Hide history' : 'Show history'}
              aria-label="Toggle conversation history"
            >
              <Menu className="h-5 w-5" strokeWidth={2} />
            </button>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="inline-flex items-center gap-1.5 text-lg font-semibold"><MessageCircle className="h-5 w-5 shrink-0 text-accent" strokeWidth={2} /> Mindy Chat</h1>
                <span className="text-[10px] font-semibold tracking-wider px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-300 border border-purple-500/30">BETA</span>
              </div>
              <p className="text-xs text-faint mt-0.5 [@media(max-height:500px)]:hidden">
                Ask anything about federal contracting. Mindy cites her sources from live federal data.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {fromMap && onPanelChange && (
              <button
                type="button"
                data-testid="back-to-map"
                onClick={() => onPanelChange('map')}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-200 hover:text-white px-3 py-1.5 rounded border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/15 transition-colors"
                title="Return to the Opportunity Map — this conversation stays in History"
              >
                ← Back to Map
              </button>
            )}
            {/* KB entry point (Eric: KB lives off the sidebar; reached from chat
                where its citations come from). */}
            {onPanelChange && canBrowseKnowledgeBase(email) && (
              <button
                onClick={() => onPanelChange('knowledge-base')}
                className="inline-flex items-center gap-1.5 text-xs text-muted hover:text-slate-200 px-3 py-1.5 rounded border border-hairline hover:border-slate-600 transition-colors"
                title="Browse the documents Mindy cites"
              >
                <BookOpen className="h-3.5 w-3.5 shrink-0" strokeWidth={2} /> Browse sources
              </button>
            )}
            {messages.length > 0 && !isStreaming && (
              <button
                onClick={startNewChat}
                className="text-xs text-muted hover:text-slate-200 px-3 py-1.5 rounded border border-hairline hover:border-slate-600 transition-colors"
              >
                New chat
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Message list */}
      <div ref={scrollRef} data-testid="chat-scroll" className="flex-1 min-h-[7rem] overflow-y-auto px-4 md:px-6 py-6 [@media(max-height:500px)]:py-3">
        {isFree && messages.length === 0 ? (
          // Pro-locked empty state — Mindy Chat retrieves from the proprietary
          // knowledge base, so it's a Pro feature. Show the value + a CTA.
          <div className="max-w-2xl mx-auto pt-12">
            <div className="text-center mb-8">
              <div className="relative inline-flex mb-3">
                <MessageCircle className="h-10 w-10 text-faint" strokeWidth={1.5} />
                <Lock className="absolute -bottom-1 -right-1 h-5 w-5 text-accent" strokeWidth={2} />
              </div>
              <h2 className="text-xl font-semibold text-white mb-1">Mindy Chat is a Pro feature</h2>
              <p className="text-sm text-muted max-w-lg mx-auto">
                Ask Mindy anything about federal contracting and get a straight answer,
                grounded in live federal data (open opportunities, award history, recompetes
                and forecasts), with her sources cited.
              </p>
            </div>
            <div className="text-center">
              <button
                onClick={() => setShowUpgrade(true)}
                className="inline-flex items-center gap-2 rounded-lg bg-purple-600 hover:bg-purple-500 px-5 py-2.5 text-sm font-semibold text-white transition-colors"
              >
                Upgrade to Pro to chat
              </button>
            </div>
          </div>
        ) : messages.length === 0 ? (
          // Blank start — no starter chips, no how-to, no prompt ideas. The input is the product.
          <div className="flex-1" data-testid="ask-mindy-blank" aria-hidden />
        ) : (
          <div className="max-w-3xl mx-auto space-y-6">
            {messages.map(msg => (
              <div key={msg.id} className={msg.role === 'user' ? 'flex justify-end' : 'flex justify-start'}>
                <div className={msg.role === 'user'
                  ? 'max-w-[80%] rounded-2xl rounded-tr-md bg-surface border border-hairline px-4 py-3'
                  : (msg.report || msg.deliverables?.length) ? 'w-full' : 'max-w-[85%]'
                }>
                  {msg.role === 'assistant' && (
                    <div className="flex items-center gap-2 mb-1.5">
                      <span className="text-xs font-semibold text-purple-300">Mindy</span>
                      {msg.modeLabel && (
                        <span data-testid="research-beta-tag" className="rounded-full border border-purple-400/40 bg-purple-500/10 px-2 py-0.5 text-[10.5px] font-medium text-purple-200">
                          {msg.modeLabel}
                        </span>
                      )}
                      {msg.isStreaming && (
                        <span className="inline-block w-1.5 h-1.5 rounded-full bg-purple-400 animate-pulse" />
                      )}
                    </div>
                  )}
                  {/* Report first; Export lives in the open pane header (Claude/ChatGPT), not under the answer. */}
                  {msg.role === 'assistant' && msg.progress && (
                    <ResearchProgressView progress={msg.progress} running={!!msg.isStreaming && !msg.content && !msg.errored} finishedAt={msg.progressDoneAt} tag={msg.modeLabel} />
                  )}
                  {msg.role === 'assistant' && !msg.isStreaming && !msg.errored && email && msg.report && (
                    <ChatReportPreview email={email} inline={msg.report} files={msg.deliverables} pdfNote={msg.deliverablePdfNote} onOpenDocuments={openMyDocuments} />
                  )}
                  {msg.role === 'assistant' && !msg.isStreaming && !msg.errored && email && !msg.report && msg.savedReport && (
                    <ChatReportPreview email={email} savedReport={msg.savedReport} files={msg.deliverables} pdfNote={msg.deliverablePdfNote} onOpenDocuments={openMyDocuments} />
                  )}
                  {msg.role === 'assistant' && !msg.isStreaming && !msg.errored && email && !msg.report && !msg.savedReport && !!msg.deliverables?.length && (
                    <ChatReportPreview email={email} files={msg.deliverables} pdfNote={msg.deliverablePdfNote} onOpenDocuments={openMyDocuments} />
                  )}
                  <div className={`text-[14.5px] leading-relaxed ${msg.errored ? 'text-red-300' : msg.role === 'user' ? 'text-slate-100' : 'text-slate-200'}`}>
                    {msg.content
                      // A Map conversation's user turn carries the Map view preamble for the model; the
                      // bubble shows only what the customer typed (history still sends msg.content as stored).
                      ? renderMessageContent(msg.role === 'user' ? customerText(msg.content) : msg.content, msg.role === 'assistant' && !msg.errored)
                      : msg.isStreaming && !msg.progress
                        ? <span className="text-faint italic">Thinking…</span>
                        : null}
                  </div>
                  {msg.role === 'assistant' && !msg.isStreaming && !msg.errored && !!msg.navActions?.length && (
                    <div className="flex flex-wrap gap-2" data-testid="nav-actions">
                      {msg.navActions.map((a) => <NavActionCard key={a.id} action={a} tier={tier} onPanelChange={onPanelChange} />)}
                    </div>
                  )}
                  {msg.role === 'assistant' && !msg.isStreaming && !msg.errored && email && msg.settingsAction && (
                    <SettingsActionCard
                      action={msg.settingsAction}
                      email={email}
                      onOpenSettings={onPanelChange ? () => onPanelChange(NAV_DESTINATIONS.alert_settings.panel, { ...NAV_DESTINATIONS.alert_settings.context }) : undefined}
                    />
                  )}
                  {msg.role === 'assistant' && !msg.isStreaming && !msg.errored && email && !!msg.recordActions?.length && (
                    <div data-testid="record-actions">
                      {msg.recordActions.map((a) => <RecordActionCard key={a.id} action={a} email={email} />)}
                    </div>
                  )}
                  {msg.role === 'assistant' && !!msg.citations?.length && !msg.isStreaming && (
                    <div className="mt-3 pt-3 border-t border-surface/50">
                      <div className="text-[10px] font-semibold tracking-wider text-faint mb-1.5">SOURCES</div>
                      <div className="flex flex-wrap gap-1.5">
                        {msg.citations.slice(0, 6).map((c, i) => {
                          const label = c.title.slice(0, 50) + (c.title.length > 50 ? '…' : '');
                          // Source doc → deep-link into the Knowledge Base page
                          // (the browsable repository), so "show me the source"
                          // lands on the real, searchable doc — not a dead end.
                          // Falls back to the inline drawer if navigation isn't
                          // wired.
                          const target = citationTarget(c);
                          if (target === 'kb' && c.document_id && !canBrowseKnowledgeBase(email)) {
                            // Customers cannot open corpus documents: the source shows as a plain label.
                            return (
                              <span key={i} className="inline-flex items-center gap-1 text-[11px] px-2 py-1 rounded bg-surface/60 border border-hairline/60 text-ink-soft">
                                <FileText className="h-3 w-3 shrink-0" strokeWidth={2} /> {label}
                              </span>
                            );
                          }
                          if (target === 'kb' && c.document_id) {
                            return (
                              <button
                                key={i}
                                onClick={() => onPanelChange
                                  ? onPanelChange('knowledge-base', { doc: c.document_id })
                                  : setDrawerDocId(c.document_id)}
                                className="inline-flex items-center gap-1 text-[11px] px-2 py-1 rounded bg-surface/60 border border-hairline/60 text-ink-soft hover:border-purple-500/40 hover:text-purple-200 transition-colors cursor-pointer text-left"
                                title={`Open in Knowledge Base · ${c.doc_type || ''}`}
                              >
                                <FileText className="h-3 w-3 shrink-0" strokeWidth={2} /> {label}
                              </button>
                            );
                          }
                          // External URL (podcast libsyn) — open in new tab
                          if (target === 'url' && c.url) {
                            return (
                              <a
                                key={i}
                                href={c.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-[11px] px-2 py-1 rounded bg-surface/60 border border-hairline/60 text-ink-soft hover:border-purple-500/40 hover:text-purple-200 transition-colors"
                              >
                                {label}
                              </a>
                            );
                          }
                          // No URL, no document_id — render plain so it
                          // doesn't look interactive when nothing happens.
                          return (
                            <span
                              key={i}
                              className="text-[11px] px-2 py-1 rounded bg-surface/60 border border-hairline/60 text-muted"
                              title={c.doc_type}
                            >
                              {label}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  {msg.role === 'assistant' && !!msg.notices?.length && (
                    <div className="mt-2 space-y-1" role="status">
                      {msg.notices.map((n, i) => (
                        <div key={i} className="text-[12px] text-amber-300/90 bg-amber-500/10 border border-amber-500/20 rounded px-2 py-1">{n}</div>
                      ))}
                    </div>
                  )}
                  {/* Contextual follow-up chips — "what next?" after an answer.
                      Clicking sends the suggestion straight back to Mindy. */}
                  {msg.role === 'assistant' && !!msg.followups?.length && !msg.isStreaming && (
                    <div className="mt-3 pt-3 border-t border-surface/50">
                      <div className="text-[10px] font-semibold tracking-wider text-faint mb-1.5">SUGGESTED NEXT STEPS</div>
                      <div className="flex flex-wrap gap-1.5">
                        {msg.followups.slice(0, 3).map((f, i) => (
                          <button
                            key={i}
                            onClick={() => sendMessage(f)}
                            disabled={isStreaming}
                            className="inline-flex items-center gap-1 text-[11.5px] px-2.5 py-1 rounded-full bg-purple-500/10 border border-purple-500/30 text-purple-200 hover:bg-purple-500/20 hover:border-purple-400/50 disabled:opacity-50 disabled:cursor-default transition-colors text-left"
                          >
                            {f}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Input */}
      <div className="px-4 md:px-6 py-4 [@media(max-height:500px)]:py-2 border-t border-surface bg-ground-deep shrink-0">
        <div className="max-w-3xl mx-auto">
          {attachedOpp && (
            <div data-testid="attached-opp" className="mb-2 flex items-center gap-2 rounded-lg border border-purple-500/30 bg-purple-500/10 px-3 py-1.5 text-[12.5px] text-purple-100">
              <span className="text-faint shrink-0">Asking about</span>
              <span className="font-medium truncate" title={attachedOpp.title}>{attachedOpp.title || 'this opportunity'}</span>
              {attachedOpp.deadline && <span className="text-faint shrink-0">· due {attachedOpp.deadline.slice(0, 10)}</span>}
              <button
                type="button"
                onClick={startProposal}
                disabled={proposalState === 'working'}
                title="Saves this opportunity to My Pursuits, then opens Proposals"
                className="ml-auto shrink-0 rounded-md border border-purple-400/40 px-2 py-0.5 text-[11.5px] font-medium text-purple-100 hover:bg-purple-500/20 disabled:opacity-60"
              >
                {proposalState === 'working' ? 'Starting…' : proposalState === 'failed' ? 'Try again' : 'Start a proposal'}
                <span className="block text-[10px] font-normal text-faint">Saves to My Pursuits</span>
              </button>
              <button
                type="button"
                onClick={() => { setAttachedOpp(null); setProposalState('idle'); clearMapSelectedOpp(); }}
                aria-label="Remove this opportunity from the question"
                className="shrink-0 rounded p-0.5 text-faint hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          {vaultCaps.uploads && email && !isFree && (
            <ChatAttachments email={email} sessionId={sessionId} ensureSessionId={ensureSessionId} disabled={isStreaming} />
          )}
          {vaultCaps.uploads && email && !isFree && (
            <MyDocumentsPicker email={email} picked={pickedDocs} onChange={setPickedDocs} disabled={isStreaming} />
          )}
          {email && !isFree && (
            <ConnectedFiles email={email} files={connectedFiles} onChange={setConnectedFiles} disabled={isStreaming} />
          )}
          {canPasteShots && (
            <ChatScreenshots shots={shots} note={shotNote} onRemove={removeScreenshot} disabled={isStreaming} />
          )}
          <div className="relative" onDrop={handleDrop} onDragOver={handleDragOver}>
            <textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder={isStreaming ? 'Mindy is thinking…' : canPasteShots ? 'Ask Mindy anything — type a company or person, or paste a screenshot…' : 'Ask Mindy anything about federal contracting…'}
              disabled={isStreaming}
              rows={2}
              maxLength={2000}
              className="w-full resize-none rounded-xl border border-hairline bg-ground px-4 py-3 pr-24 text-sm text-white placeholder-faint focus:border-purple-500 focus:ring-1 focus:ring-purple-500 outline-none disabled:opacity-60"
            />
            <div className="absolute right-2 bottom-2 flex items-center gap-2">
              {isStreaming ? (
                <button
                  onClick={handleStop}
                  className="px-3 py-1.5 text-xs rounded-md bg-input hover:bg-slate-600 text-white"
                >
                  Stop
                </button>
              ) : (
                <button
                  onClick={() => sendMessage(input, { withScreenshots: true })}
                  disabled={!input.trim() && !(canPasteShots && shots.length)}
                  className="px-3 py-1.5 text-xs rounded-md bg-purple-600 hover:bg-purple-500 disabled:bg-surface disabled:text-slate-600 text-white font-medium transition-colors"
                >
                  Send <span className="text-[10px] text-purple-200">↵</span>
                </button>
              )}
            </div>
          </div>
          <div className="mt-2 flex items-center justify-between text-[11px] text-faint [@media(max-height:500px)]:hidden">
            <span>Press <span className="text-muted font-mono">Enter</span> to send, <span className="text-muted font-mono">Shift + Enter</span> for a new line</span>
            <span>{input.length} / 2000</span>
          </div>
        </div>
      </div>
      </div>{/* end main chat column */}

      {/* Inline doc drawer — opens when a citation chip targets an
          internal mindy_rag_documents row (course material etc) */}
      {drawerDocId && email && (
        <RagDocDrawer
          docId={drawerDocId}
          email={email}
          onClose={() => setDrawerDocId(null)}
        />
      )}

      {/* Pro-gate upsell — shown when a free user tries to chat */}
      {showUpgrade && (
        <UpgradeModal featureId="chat" onClose={() => setShowUpgrade(false)} />
      )}
    </div>
  );
}

interface RagDocDrawerProps {
  docId: string;
  email: string;
  onClose: () => void;
}

interface RagDoc {
  id: string;
  title: string;
  doc_type: string | null;
  folder: string | null;
  source_path: string | null;
  full_text: string;
  word_count: number | null;
}

/**
 * Right-anchored drawer that fetches and displays a single
 * mindy_rag_documents row. Lazy load: only fires the API call when
 * docId changes. ESC to close, click backdrop to close.
 */
function RagDocDrawer({ docId, email, onClose }: RagDocDrawerProps) {
  const [doc, setDoc] = useState<RagDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDoc(null);
    // Must send the MI auth headers — /api/app/rag-doc is gated by
    // verifyUserOwnsEmail. Without them the fetch 401'd and clicking a
    // citation chip "went nowhere".
    authedFetch(`/api/app/rag-doc?email=${encodeURIComponent(email)}&id=${encodeURIComponent(docId)}`, email)
      .then(async res => {
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.error || `Load failed (${res.status})`);
        }
        return res.json();
      })
      .then((data: RagDoc) => { if (!cancelled) { setDoc(data); setLoading(false); } })
      .catch((e: Error) => { if (!cancelled) { setError(e.message); setLoading(false); } });
    return () => { cancelled = true; };
  }, [docId, email]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex">
      {/* Backdrop */}
      <div
        className="flex-1 bg-black/60 backdrop-blur-sm"
        onClick={onClose}
        aria-label="Close drawer"
      />
      {/* Drawer */}
      <div className="w-full max-w-xl bg-ground border-l border-surface flex flex-col shadow-2xl">
        <div className="px-5 py-3 border-b border-surface flex items-center justify-between shrink-0">
          <div className="min-w-0 pr-3">
            <div className="text-[10px] uppercase tracking-wider text-faint">
              {doc?.folder || doc?.doc_type || 'Document'}
            </div>
            <div className="text-sm font-semibold text-white truncate">
              {doc?.title || (loading ? 'Loading…' : 'Document')}
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-faint hover:text-white text-xl leading-none px-2"
            aria-label="Close"
          >
            ×
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5">
          {loading && (
            <div className="text-sm text-muted">Loading document…</div>
          )}
          {error && (
            <div className="rounded border border-red-900/60 bg-red-950/30 text-red-200 text-sm p-3">
              {error}
            </div>
          )}
          {doc && !loading && (
            <>
              {doc.word_count && (
                <div className="text-[11px] text-faint mb-3">
                  {doc.word_count.toLocaleString()} words
                </div>
              )}
              <div className="text-[14.5px] text-slate-200 whitespace-pre-wrap leading-relaxed">
                {doc.full_text}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
