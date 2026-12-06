import { kv } from '@vercel/kv';
import { sendOpsAlert } from '@/lib/ops-alert';

const ALERT_AFTER_RUNS = 3;
const ALERT_LEASE_MS = 5 * 60_000;

interface Streak {
  version: number;
  observedAt: number;
  since: number;
  runs: number;
  claimedAt: number;
  claimedFor: number;
  sent: boolean;
}

interface StreakStore {
  read(key: string): Promise<Streak | null>;
  compareAndSet(key: string, expected: number, next: Streak): Promise<boolean>;
}

const store: StreakStore = {
  read: (key) => kv.get<Streak>(key),
  async compareAndSet(key, expected, next) {
    const changed = await kv.eval<[number, string], number>(`
      local raw = redis.call('GET', KEYS[1])
      local version = raw and cjson.decode(raw).version or 0
      if version ~= tonumber(ARGV[1]) then return 0 end
      redis.call('SET', KEYS[1], ARGV[2])
      return 1
    `, [key], [expected, JSON.stringify(next)]);
    return changed === 1;
  },
};

const keyFor = (name: string) => `health-check:critical-unknown:${name}`;

async function updateStreak(
  state: StreakStore,
  key: string,
  update: (previous: Streak | null) => Omit<Streak, 'version'> | null,
): Promise<Streak | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const previous = await state.read(key);
    const next = update(previous);
    if (!next) return null;
    const version = previous?.version ?? 0;
    const record = { ...next, version: version + 1 };
    if (await state.compareAndSet(key, version, record)) return record;
  }
  throw new Error('Could not update critical health check streak');
}

/** Count scheduled observations once, and let a judged result close the streak. */
export async function recordCriticalUnknown(
  result: { name: string; unknown?: boolean },
  observedAt: number,
  deps = { store, send: sendOpsAlert, now: Date.now },
): Promise<void> {
  const key = keyFor(result.name);
  const now = deps.now();
  const streak = await updateStreak(deps.store, key, (previous) => {
    if (previous && previous.observedAt >= observedAt) return null;
    if (!result.unknown) return { observedAt, since: 0, runs: 0, claimedAt: 0, claimedFor: 0, sent: false };

    const runs = (previous?.runs ?? 0) + 1;
    const since = previous?.since || observedAt;
    const sent = previous?.sent ?? false;
    const claimedAt = previous?.claimedAt ?? 0;
    const claim = runs >= ALERT_AFTER_RUNS && !sent && (!claimedAt || now - claimedAt >= ALERT_LEASE_MS);
    return { observedAt, since, runs, sent, claimedAt: claim ? now : claimedAt, claimedFor: claim ? observedAt : previous?.claimedFor ?? 0 };
  });

  if (!streak || streak.claimedFor !== observedAt) return;

  let delivered = false;
  try {
    const receipt = await deps.send({
      subject: 'Critical health check repeatedly unreadable',
      html: `<p>Critical check ${result.name} has been unreadable for ${streak.runs} consecutive runs since ${new Date(streak.since).toISOString()}.</p>`,
      alertKey: 'health-check:critical-unknown',
    });
    delivered = receipt.ok;
    if (!receipt.ok) console.error('[Health Check] Unknown-streak alert delivery failed:', receipt.error);
  } finally {
    await updateStreak(deps.store, key, (current) => {
      if (current?.since !== streak.since || current.claimedFor !== observedAt) return null;
      return { ...current, sent: delivered, claimedAt: 0, claimedFor: 0 };
    });
  }
}
