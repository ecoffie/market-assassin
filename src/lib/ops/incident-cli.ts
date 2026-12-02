/**
 * scripts/ops/incident.ts logic: acknowledge an incident or link its fix PR (the "close the loop" step).
 * Dry run by default (prints the row that would change); writes only with --go. One row, by exact key. There is no
 * version precondition: the update bumps `version`, and a concurrent raiseAlert whose compare-and-set loses re-reads
 * and retries once (src/lib/ops/alert-incidents.ts), so it is not dropped. Never resolves an incident by hand:
 * recovery is the CHECK passing.
 */
export const FIX_PR = /^https:\/\/github\.com\/ecoffie\/market-assassin\/pull\/\d+$/;

export type IncidentCommand =
  | { cmd: 'list' }
  | { cmd: 'ack'; key: string; go: boolean }
  | { cmd: 'fix'; key: string; pr: string; go: boolean };

export function parseIncidentArgs(argv: string[]): IncidentCommand {
  const go = argv.includes('--go');
  const [cmd, key, pr] = argv.filter((a) => a !== '--go');
  if (!cmd || cmd === 'list') return { cmd: 'list' };
  if (!key || !/^[a-z0-9_:-][\w:./@-]{2,300}$/i.test(key)) throw new Error('usage: incident.ts list | ack <incident_key> [--go] | fix <incident_key> <pr-url> [--go]');
  if (cmd === 'ack') return { cmd: 'ack', key, go };
  if (cmd === 'fix') {
    if (!pr || !FIX_PR.test(pr)) throw new Error('fix needs a PR URL: https://github.com/ecoffie/market-assassin/pull/<n>');
    return { cmd: 'fix', key, pr, go };
  }
  throw new Error(`unknown command ${JSON.stringify(cmd)} — list | ack | fix`);
}

/**
 * The single UPDATE each command runs ($1 = key). ack applies to ops-alert incidents only: the cron watchdog treats
 * any non-'open' status as closed and would re-open it. fix may be linked on any source.
 */
export function incidentUpdate(c: Exclude<IncidentCommand, { cmd: 'list' }>): { sql: string; values: string[] } {
  if (c.cmd === 'ack') {
    return {
      sql: `UPDATE ops_incidents SET status = 'acknowledged', acknowledged_at = now(), version = version + 1, updated_at = now()
            WHERE incident_key = $1 AND source = 'ops-alert' AND status = 'open'`,
      values: [c.key],
    };
  }
  return {
    sql: `UPDATE ops_incidents SET fix_pr = $2, version = version + 1, updated_at = now() WHERE incident_key = $1`,
    values: [c.key, c.pr],
  };
}

export const LIST_SQL = `SELECT incident_key, source, status, severity, owner_workstream, last_detail, opened_at, observations, fix_pr,
  jsonb_array_length(coalesce(fired_at, '[]'::jsonb)) AS openings
  FROM ops_incidents WHERE status <> 'resolved' OR resolved_at > now() - interval '7 days' ORDER BY status, opened_at`;

/** Dry run: the row the command would change (or none). */
export const PREVIEW_SQL = `SELECT incident_key, source, status, severity, owner_workstream, last_detail, fix_pr, version
  FROM ops_incidents WHERE incident_key = $1`;
