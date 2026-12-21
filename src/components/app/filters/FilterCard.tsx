'use client';

/**
 * ONE filter look for the Opportunities tabs (SAM Dashboard, Upcoming buys, Expiring contracts).
 *
 * The three tabs filter different data but must read as one product (Eric, 2026-12-03: "they look
 * like different products — make them all look like Upcoming buys"). Every class here was lifted
 * verbatim from the Upcoming buys ("Explore Upcoming Buys") card, so that tab stays pixel-same and
 * the other two now share its card, title, labelled 3-column grid, inputs, orange Search button,
 * text-action row, profile chips and green "Use Saved Profile" button.
 *
 * PRESENTATION ONLY: nothing here fetches, debounces or owns filter state. Each panel keeps its
 * own state, queries and API calls and only renders them through these building blocks.
 *
 * Theming: the classes are the app's theme tokens (bg-ground / bg-surface / border-hairline /
 * text-faint …) and palette utilities, which mi-light.css re-colours for the light /app look, so
 * the same markup is correct in both the dark and the light theme.
 */
import { useId, useState } from 'react';
import type {
  ButtonHTMLAttributes,
  FormEvent,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
} from 'react';

// ── Shared class strings (exported so a panel with a bespoke input, e.g. the NAICS
//    autocomplete, can give it exactly the same look). ─────────────────────────────

export const FILTER_CARD_CLASS = 'bg-ground border border-surface rounded-xl p-5';
export const FILTER_TITLE_CLASS = 'text-sm font-semibold text-muted uppercase tracking-wider mb-4';
export const FILTER_GRID_CLASS = 'grid grid-cols-1 md:grid-cols-3 gap-4 mb-4';
export const FILTER_LABEL_CLASS = 'block text-xs text-faint mb-1';
export const FILTER_INPUT_CLASS =
  'w-full px-3 py-2 bg-surface border border-hairline rounded-lg text-white text-sm placeholder-faint focus:border-amber-500 focus:outline-none';
export const FILTER_SELECT_CLASS =
  'w-full px-3 py-2 bg-surface border border-hairline rounded-lg text-white text-sm focus:border-amber-500 focus:outline-none';
export const FILTER_PRIMARY_BUTTON_CLASS =
  'flex-1 px-4 py-2 bg-amber-600 hover:bg-amber-500 disabled:bg-input disabled:cursor-not-allowed text-white font-medium rounded-lg transition-colors';
export const FILTER_ACTIONS_CLASS = 'flex flex-wrap items-center gap-3 pt-3 border-t border-surface';
export const FILTER_CLEAR_CLASS = 'text-sm text-muted hover:text-white';
export const FILTER_LINK_CLASS = 'text-sm text-amber-400 hover:text-amber-300';
export const FILTER_NOTE_CLASS = 'text-xs text-faint';
export const FILTER_CHIP_ROW_CLASS = 'mt-3 flex flex-wrap items-center gap-2 text-xs';
export const FILTER_CHIP_CLASS = 'px-2 py-1 rounded bg-surface text-ink-soft';
export const FILTER_PROFILE_CHIP_ON_CLASS = 'px-2 py-1 rounded bg-emerald-500/15 text-emerald-300';
export const FILTER_PROFILE_CHIP_OFF_CLASS = 'px-2 py-1 rounded bg-surface text-muted';
export const FILTER_PROFILE_BUTTON_CLASS =
  'px-4 py-2 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-sm rounded-lg transition-colors';

const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(' ');

// ── The card ─────────────────────────────────────────────────────────────────

export interface FilterCardProps {
  /** Rendered uppercase + letter-spaced, e.g. "Explore Upcoming Buys". */
  title: string;
  children: ReactNode;
  /** Product-tour hook (data-tip) the panel already used for its filter area. */
  dataTip?: string;
  /** Which tab this card belongs to (data-filter-card) — tests and tours select on it. */
  name: string;
  /** When given the card is a <form>, so Enter in any field submits (SAM Dashboard). */
  onSubmit?: (e: FormEvent<HTMLFormElement>) => void;
  className?: string;
}

export function FilterCard({ title, children, dataTip, name, onSubmit, className }: FilterCardProps) {
  const body = (
    <>
      <h3 className={FILTER_TITLE_CLASS}>{title}</h3>
      {children}
    </>
  );
  const common = {
    className: cx(FILTER_CARD_CLASS, className),
    'data-filter-card': name,
    'data-testid': 'filter-card',
    'data-tip': dataTip,
  };
  if (onSubmit) return <form {...common} onSubmit={onSubmit}>{body}</form>;
  return <div {...common}>{body}</div>;
}

/** The labelled field grid: one column on a phone, three from md up. */
export function FilterGrid({ children, className, dataTip }: { children: ReactNode; className?: string; dataTip?: string }) {
  return <div className={cx(FILTER_GRID_CLASS, className)} data-tip={dataTip}>{children}</div>;
}

/** A small grey label above its control. */
export function FilterField({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <label className={FILTER_LABEL_CLASS} htmlFor={htmlFor}>{label}</label>
      {children}
    </div>
  );
}

export function FilterInput({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input type="text" {...props} className={cx(FILTER_INPUT_CLASS, className)} />;
}

export function FilterSelect({ className, children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={cx(FILTER_SELECT_CLASS, className)}>{children}</select>;
}

/**
 * Hick's law (UI batch 2): the less-used filters sit behind "More filters". They stay MOUNTED (only
 * `hidden`), so their values keep working and still submit with the form. If any of them is set,
 * the section starts open, and the button names how many are active, so a filter is never applied
 * out of sight.
 */
export function FilterMore({
  activeCount,
  children,
  label = 'More filters',
}: {
  /** How many filters inside are set to something other than their default. */
  activeCount: number;
  children: ReactNode;
  label?: string;
}) {
  const [open, setOpen] = useState(activeCount > 0);
  // A filter set from elsewhere (a saved search, Ask Mindy, a deep link) opens the section too.
  // Adjusted during render (React's pattern for state derived from a changed prop), not in an effect.
  const [seenCount, setSeenCount] = useState(activeCount);
  if (activeCount !== seenCount) {
    setSeenCount(activeCount);
    if (activeCount > 0 && !open) setOpen(true);
  }
  const regionId = useId();
  return (
    <div className="mb-4" data-testid="filter-more">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={regionId}
        data-testid="filter-more-toggle"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1 text-sm text-amber-400 hover:text-amber-300 py-1 max-sm:py-2"
      >
        <span aria-hidden="true">{open ? '−' : '+'}</span>
        {open ? `Fewer filters` : label}
        {activeCount > 0 && (
          <span className="ml-1 rounded-full bg-amber-500/15 px-1.5 text-xs text-amber-300">{activeCount} on</span>
        )}
      </button>
      <div id={regionId} hidden={!open} className={cx(FILTER_GRID_CLASS, 'mt-3 mb-0')}>
        {children}
      </div>
    </div>
  );
}

/** The orange primary button, filling its grid cell (bottom-aligned with the fields). */
export function FilterSubmit({ children, className, type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <div className="flex items-end gap-2">
      <button type={type} {...props} className={cx(FILTER_PRIMARY_BUTTON_CLASS, className)}>{children}</button>
    </div>
  );
}

// ── The text-action row under the grid ───────────────────────────────────────

export function FilterActions({ children }: { children: ReactNode }) {
  return <div className={FILTER_ACTIONS_CLASS} data-testid="filter-actions">{children}</div>;
}

/** Grey "Clear Filters". */
export function FilterClearButton({ children = 'Clear Filters', type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type={type} {...props} className={FILTER_CLEAR_CLASS}>{children}</button>;
}

/** Orange text link, e.g. "View All Forecasts →". */
export function FilterLinkButton({ children, type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type={type} {...props} className={FILTER_LINK_CLASS}>{children}</button>;
}

/** Grey status note, e.g. "Using saved profile NAICS". */
export function FilterNote({ children }: { children: ReactNode }) {
  return <span className={FILTER_NOTE_CLASS}>{children}</span>;
}

// ── Secondary controls inside the card (quick chips, segmented views, checkboxes) ─

/** A row of quick toggles above the grid, with an optional grey lead-in label. */
export function FilterQuickRow({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 mb-4">
      {label && <span className="text-xs text-faint mr-0.5">{label}</span>}
      {children}
    </div>
  );
}

/** A pill toggle in the same palette: orange tint when on, the field surface when off. */
export function FilterChipToggle({ active, children, className, type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { active: boolean }) {
  return (
    <button
      type={type}
      aria-pressed={active}
      {...props}
      className={cx(
        // max-sm: a finger-sized target on phones (Fitts's law); desktop size unchanged.
        'rounded-full px-2.5 py-1 max-sm:px-3 max-sm:py-2 text-xs font-medium border transition-[color,background-color,border-color,transform] active:scale-95',
        active
          ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
          : 'bg-surface text-ink-soft border-hairline hover:text-white',
        className,
      )}
    >
      {children}
    </button>
  );
}

export interface SegmentOption<T extends string> {
  value: T;
  label: ReactNode;
  title?: string;
  /** 'profile' paints the selected segment in the saved-profile green (the "Using saved
   *  profile" chip colour); everything else uses the orange tint. */
  tone?: 'profile' | 'default';
}

/** A segmented control in the filter palette (a view switch, not a filter value). */
export function FilterSegmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  size = 'sm',
  className,
}: {
  value: T;
  options: ReadonlyArray<SegmentOption<T>>;
  onChange: (value: T) => void;
  ariaLabel: string;
  /** 'sm' inside the card (text-xs); 'md' beside the page title (text-sm, button height). */
  size?: 'sm' | 'md';
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      data-testid="filter-segmented"
      className={cx('inline-flex flex-wrap rounded-lg bg-surface border border-hairline p-0.5', size === 'md' ? 'text-sm' : 'text-xs', className)}
    >
      {options.map((o) => {
        const on = o.value === value;
        const onClass = o.tone === 'profile' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300';
        return (
          <button
            key={o.value}
            type="button"
            title={o.title}
            aria-pressed={on}
            onClick={() => onChange(o.value)}
            className={cx('px-3 py-1.5 max-sm:py-2.5 rounded-md font-medium transition-[color,background-color,transform] active:scale-95', on ? onClass : 'text-muted hover:text-white')}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** A checkbox filter row under the grid ("My states only"). */
export function FilterCheckbox({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  hint?: ReactNode;
}) {
  return (
    <label className="mb-3 flex items-start gap-2 text-sm text-ink-soft cursor-pointer select-none">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 rounded border-hairline bg-surface accent-amber-600"
      />
      <span>
        <span className="font-medium">{label}</span>
        {hint && <span className="ml-2 text-xs text-faint">{hint}</span>}
      </span>
    </label>
  );
}

// ── Above the card: saved-profile chips + the green button ───────────────────

export interface ProfileChipsProps {
  /** True while the list reflects the saved profile. */
  usingProfile: boolean;
  /** Text for the status chip; defaults to "Using saved profile" / "Custom search". */
  onLabel?: string;
  offLabel?: string;
  naicsCodes?: string[];
  agencyCount?: number;
  states?: string[];
  /** Extra chips (e.g. the SAM Dashboard's active filters), same chip style. */
  extra?: ReactNode;
}

export function ProfileChips({
  usingProfile,
  onLabel = 'Using saved profile',
  offLabel = 'Custom search',
  naicsCodes = [],
  agencyCount = 0,
  states = [],
  extra,
}: ProfileChipsProps) {
  return (
    <div className={FILTER_CHIP_ROW_CLASS} data-testid="profile-chips">
      <span className={usingProfile ? FILTER_PROFILE_CHIP_ON_CLASS : FILTER_PROFILE_CHIP_OFF_CLASS}>
        {usingProfile ? onLabel : offLabel}
      </span>
      {naicsCodes.length > 0 && (
        <span className={FILTER_CHIP_CLASS}>
          NAICS {naicsCodes.slice(0, 4).join(', ')}
          {naicsCodes.length > 4 ? ` +${naicsCodes.length - 4}` : ''}
        </span>
      )}
      {agencyCount > 0 && <span className={FILTER_CHIP_CLASS}>{agencyCount} target agencies</span>}
      {states.length > 0 && (
        <span className={FILTER_CHIP_CLASS}>
          {states.slice(0, 6).join(', ')}
          {states.length > 6 ? ` +${states.length - 6}` : ''}
        </span>
      )}
      {extra}
    </div>
  );
}

/** One extra chip in the profile-chip style. */
export function FilterChip({ children }: { children: ReactNode }) {
  return <span className={FILTER_CHIP_CLASS}>{children}</span>;
}

/** The green "Use Saved Profile" button. */
export function UseSavedProfileButton({ children = 'Use Saved Profile', type = 'button', className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type={type} {...props} className={cx(FILTER_PROFILE_BUTTON_CLASS, 'disabled:opacity-50', className)}>
      {children}
    </button>
  );
}
