/**
 * G5 spend ceiling. null = use the computed default, 2x the median daily AI spend of the trailing 7 days
 * (Eric 2026-12-05 via Release Bay). The replay (scripts/replay-spend-cron-alarms.ts) prints that number so Eric
 * can set a fixed override here, in a reviewed commit, instead of a production env var.
 */
export const SPEND_DAILY_USD_OVERRIDE: number | null = null;

/** The daily digest posts on the first run at or after this UTC hour. */
export const DIGEST_HOUR_UTC = 13;
export const BREACH_ALERT_KEY = 'spend_cron_watch:breach';
export const DIGEST_ALERT_KEY = 'spend_cron_watch:digest';
