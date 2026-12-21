/**
 * Recovering a research-mode answer after the SSE stream drops mid-turn.
 *
 * The server registers Next.js `after()` so a research turn keeps running and saves its answer
 * to `mindy_chat_sessions` even if Safari/iPadOS or a proxy closes the open HTTP stream. When
 * the client loses the stream before any answer arrives, polling `/api/app/chat-sessions` lets
 * the customer receive the finished answer instead of a false "Couldn't reach Mindy" error.
 */

export const RESEARCH_RECOVERY_ATTEMPTS = 10;
export const RESEARCH_RECOVERY_INTERVAL_MS = 3_000;

/**
 * Find the newly persisted assistant message for a dropped turn, given how many non-errored
 * assistant messages already existed in the session before this turn started.
 */
export function findRecoveredAssistantMessage<T extends { role: string; content: string }>(
  savedMessages: ReadonlyArray<T>,
  priorAssistantCount: number,
): T | null {
  const assistants = savedMessages.filter((m) => m.role === 'assistant' && m.content.trim().length > 0);
  if (assistants.length <= priorAssistantCount) return null;
  return assistants[assistants.length - 1] ?? null;
}

/** Sleep for `ms`, waking early without throwing if `signal` aborts. */
export function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Poll `fetchMessages` up to `attempts` times (first check immediately, then every `intervalMs`)
 * until a newly persisted assistant answer appears, or `shouldStop()` / `signal` cancels it.
 */
export async function pollForRecoveredAnswer<T extends { role: string; content: string }>(opts: {
  fetchMessages: () => Promise<ReadonlyArray<T> | null>;
  priorAssistantCount: number;
  shouldStop?: () => boolean;
  signal?: AbortSignal;
  attempts?: number;
  intervalMs?: number;
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
}): Promise<T | null> {
  const attempts = Math.max(1, opts.attempts ?? RESEARCH_RECOVERY_ATTEMPTS);
  const intervalMs = Math.max(0, opts.intervalMs ?? RESEARCH_RECOVERY_INTERVAL_MS);
  const wait = opts.wait ?? sleepWithSignal;
  const stopped = () => Boolean(opts.signal?.aborted || opts.shouldStop?.());

  for (let i = 0; i < attempts; i++) {
    if (stopped()) return null;
    try {
      const saved = await opts.fetchMessages();
      if (stopped()) return null;
      if (saved) {
        const recovered = findRecoveredAssistantMessage(saved, opts.priorAssistantCount);
        if (recovered) return recovered;
      }
    } catch {
      // Transient fetch error while reconnecting — try the next poll.
    }
    if (i + 1 < attempts && !stopped()) {
      await wait(intervalMs, opts.signal);
    }
  }
  return null;
}
