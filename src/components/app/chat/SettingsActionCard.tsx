'use client';

/**
 * The one-line confirm under an Ask Mindy answer that changes the customer's own email settings (Phase B:
 * settings.set_alerts / set_briefings / stop_emails). Nothing changes until the customer clicks the button.
 *
 * - On show: reads current settings so the line says what will change ("Alerts: daily → weekly").
 * - On click: reads them AGAIN and plans against that fresh read, so a change made elsewhere in the meantime is never
 *   overwritten with stale values. Then POSTs only the touched fields (src/lib/app/settings-writes.ts).
 * - After: "Done" with Undo, which puts back only those fields, and the Settings page is told to re-read.
 * - Own account only at launch: in a client workspace (Coach Mode) the card refuses and changes nothing.
 */
import { useCallback, useEffect, useState } from 'react';
import { Check, Loader2, Mail } from 'lucide-react';
import { authedFetch } from '../authHeaders';
import { activeWorkspaceFor } from '../activeWorkspace';
import {
  announceSettingsSaved,
  confirmLine,
  planSettingsWrite,
  postEmailSettings,
  readEmailSettings,
  SETTINGS_BUTTON,
  type SettingsAction,
  type SettingsPatch,
} from '@/lib/app/settings-writes';

type Phase =
  | { k: 'loading' }
  | { k: 'coach' }
  | { k: 'unreadable' }
  | { k: 'ready'; line: string; noop: boolean }
  | { k: 'working' }
  | { k: 'already'; line: string }
  | { k: 'done'; line: string; undo: SettingsPatch | null }
  | { k: 'undoing'; line: string }
  | { k: 'undone' }
  | { k: 'dismissed' }
  | { k: 'failed'; message: string };

export function SettingsActionCard({ action, email, onOpenSettings }: {
  action: SettingsAction;
  email: string;
  onOpenSettings?: () => void;
}) {
  const [phase, setPhase] = useState<Phase>({ k: 'loading' });
  const button = SETTINGS_BUTTON[action.name];

  useEffect(() => {
    let live = true;
    if (activeWorkspaceFor(email)) { setPhase({ k: 'coach' }); return; }
    void readEmailSettings(authedFetch, email).then((cur) => {
      if (!live) return;
      if (!cur) { setPhase({ k: 'unreadable' }); return; }
      const plan = planSettingsWrite(action, cur);
      setPhase({ k: 'ready', line: confirmLine(plan.lines), noop: plan.noop });
    });
    return () => { live = false; };
  }, [action, email]);

  const run = useCallback(async () => {
    // The workspace can change while the card is on screen: check again at click time.
    if (activeWorkspaceFor(email)) { setPhase({ k: 'coach' }); return; }
    setPhase({ k: 'working' });
    const cur = await readEmailSettings(authedFetch, email);
    if (!cur) { setPhase({ k: 'failed', message: 'Your current settings could not be read, so nothing was changed. Please try again.' }); return; }
    const plan = planSettingsWrite(action, cur);
    const line = confirmLine(plan.lines);
    if (plan.noop) { setPhase({ k: 'already', line }); return; }
    const ok = await postEmailSettings(authedFetch, email, plan.patch);
    if (!ok) { setPhase({ k: 'failed', message: 'That change was not saved. Please try again, or change it in Settings.' }); return; }
    announceSettingsSaved();
    setPhase({ k: 'done', line, undo: plan.undo });
  }, [action, email]);

  const undo = useCallback(async () => {
    if (phase.k !== 'done' || !phase.undo) return;
    // The restore values belong to the account that applied the change. If a coach has since switched into a
    // client workspace (another tab), `authedFetch` would send the client's workspace header and the restore
    // would overwrite the CLIENT's alert row with the coach's values: check at click time, like `run`.
    if (activeWorkspaceFor(email)) { setPhase({ k: 'coach' }); return; }
    const line = phase.line;
    setPhase({ k: 'undoing', line });
    const ok = await postEmailSettings(authedFetch, email, phase.undo);
    if (!ok) { setPhase({ k: 'failed', message: 'Undo was not saved. Change it back in Settings.' }); return; }
    announceSettingsSaved();
    setPhase({ k: 'undone' });
  }, [phase, email]);

  const box = 'mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-hairline bg-surface/60 px-3 py-2 text-[12.5px] text-ink-soft';
  const settingsLink = onOpenSettings
    ? <button type="button" className="underline hover:text-white" onClick={onOpenSettings} data-testid="settings-action-open-settings">Open Settings</button>
    : null;

  if (phase.k === 'loading') {
    return <div className={box} data-testid="settings-action" data-state="loading"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking your current email settings…</div>;
  }
  if (phase.k === 'coach') {
    return <div className={box} data-testid="settings-action" data-state="coach">Email settings can be changed here only for your own account. Switch back to your account first. {settingsLink}</div>;
  }
  if (phase.k === 'unreadable') {
    return <div className={box} data-testid="settings-action" data-state="unreadable">Your email settings could not be read, so this can&apos;t be changed here right now. {settingsLink}</div>;
  }
  if (phase.k === 'already') {
    return <div className={box} data-testid="settings-action" data-state="already"><Check className="h-3.5 w-3.5" /> Already set: {phase.line}. Nothing changed.</div>;
  }
  if (phase.k === 'failed') {
    return <div className={box} data-testid="settings-action" data-state="failed">{phase.message} {settingsLink}</div>;
  }
  if (phase.k === 'dismissed') {
    return <div className={box} data-testid="settings-action" data-state="dismissed">Not changed. Your settings stay as they are.</div>;
  }
  if (phase.k === 'undone') {
    return <div className={box} data-testid="settings-action" data-state="undone"><Check className="h-3.5 w-3.5" /> Undone. Your settings are back as they were.</div>;
  }
  if (phase.k === 'done' || phase.k === 'undoing') {
    return (
      <div className={box} data-testid="settings-action" data-state={phase.k}>
        <Check className="h-3.5 w-3.5 text-emerald-300" /> Done: {phase.line}.
        {phase.k === 'done' && phase.undo && (
          <button type="button" className="underline hover:text-white" onClick={() => void undo()} data-testid="settings-action-undo">Undo</button>
        )}
        {phase.k === 'undoing' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
      </div>
    );
  }
  if (phase.k === 'ready' && phase.noop) {
    return <div className={box} data-testid="settings-action" data-state="already"><Check className="h-3.5 w-3.5" /> Already set: {phase.line}.</div>;
  }
  const line = phase.k === 'ready' ? phase.line : '';
  return (
    <div className={box} data-testid="settings-action" data-state={phase.k} data-action={action.name}>
      <Mail className="h-3.5 w-3.5" strokeWidth={2} />
      <span data-testid="settings-action-line">{line}</span>
      {action.name === 'settings.stop_emails' && <span className="text-faint">Your paid plan is not changed.</span>}
      <button
        type="button"
        disabled={phase.k === 'working'}
        onClick={() => void run()}
        className="rounded-md border border-purple-500/40 bg-purple-500/10 px-2.5 py-1 font-medium text-purple-200 hover:bg-purple-500/20 disabled:opacity-60"
        data-testid="settings-action-confirm"
      >
        {phase.k === 'working' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : button}
      </button>
      {phase.k === 'ready' && (
        <button type="button" className="text-faint underline hover:text-white" onClick={() => setPhase({ k: 'dismissed' })} data-testid="settings-action-dismiss">
          Not now
        </button>
      )}
    </div>
  );
}
