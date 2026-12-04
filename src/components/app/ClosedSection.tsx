'use client';

/**
 * A collapsed "Closed or past due (N)" list under a panel's main list (owner, 2026-12-03).
 *
 * The main list shows only what is still ahead; rows that are closed or whose date has passed
 * (see src/lib/app/split-by-due.ts) render here, collapsed by default. Nothing is dropped:
 * one click expands them. Renders nothing at all when `count` is 0.
 */
import { useId, useState, type ReactNode } from 'react';

interface ClosedSectionProps {
  /** How many rows are inside. 0 hides the section entirely. */
  count: number;
  /** Rendered only while expanded. */
  children: ReactNode;
  /** Header text before the count. */
  label?: string;
  /** Optional qualifier after the count, e.g. "on this page" for a server-paginated list. */
  scopeNote?: string;
  /** Start expanded (tests / callers that remember state). Default false. */
  defaultOpen?: boolean;
  /** Extra classes on the wrapper, to sit in the panel's own spacing. */
  className?: string;
  /** Classes for the expanded body (e.g. the same `space-y-2` / grid the main list uses). */
  bodyClassName?: string;
}

export default function ClosedSection({
  count,
  children,
  label = 'Closed or past due',
  scopeNote,
  defaultOpen = false,
  className = '',
  bodyClassName = 'mt-2 space-y-2',
}: ClosedSectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  if (!count || count <= 0) return null;
  return (
    <section className={`mt-4 ${className}`} data-testid="closed-section">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 rounded-lg border border-hairline px-3 py-2 text-left text-sm font-medium text-muted hover:text-ink-soft"
      >
        <svg
          aria-hidden="true"
          className={`h-4 w-4 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
        </svg>
        <span>
          {label} ({count.toLocaleString()}){scopeNote ? ` ${scopeNote}` : ''}
        </span>
      </button>
      {open && (
        <div id={bodyId} className={`${bodyClassName} opacity-80`} data-testid="closed-section-body">
          {children}
        </div>
      )}
    </section>
  );
}
