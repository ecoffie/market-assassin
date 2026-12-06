import { describe, it, expect } from 'vitest';
import { readStreamTimed } from './chat-client';

function chunked(parts: string[]): Response {
  const enc = new TextEncoder();
  return new Response(new ReadableStream({ start(c) { for (const p of parts) c.enqueue(enc.encode(p)); c.close(); } }));
}

describe('readStreamTimed', () => {
  it('times the first token frame even when it is split across chunks, and keeps the whole body', async () => {
    let t = 0;
    const now = () => (t += 100); // each read advances the clock
    const r = await readStreamTimed(chunked(['data: {"type":"session"}\n\ndata: {"type":"to', 'ken","content":"Hi"}\n\n', 'data: {"type":"token","content":"!"}\n\n']), 0, now);
    expect(r.ttft_ms).toBe(100);
    expect(r.raw).toContain('"content":"Hi"');
    expect(r.raw).toContain('"content":"!"');
  });
  it('null TTFT when no token frame arrives (an error-only stream)', async () => {
    const r = await readStreamTimed(chunked(['data: {"type":"error","message":"x"}\n\n']), 0, () => 5);
    expect(r.ttft_ms).toBeNull();
  });
});
