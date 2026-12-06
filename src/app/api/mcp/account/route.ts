/**
 * /api/mcp/account — everything the getmindy.ai/mcp dashboard needs in one read.
 *
 * GET (requireUserAuth) →
 *   { balance, personalBalance, payer, teamPool, tools[] (name+credits), recentCalls[] (last 50), usage }
 * `balance` is what the person can SPEND (credit-account.ts): the Team pool for a pooled
 * member, their personal balance otherwise. A pooled member's calls never touch the personal
 * balance, so showing it alone read "0 credits" for a funded team.
 * where `usage` is a 30-day rollup for the Overview charts:
 *   { windowDays, totalCredits, totalCalls, byTool[], byDay[], capped }.
 * Keys themselves come from /api/mcp/keys; this is balance + usage.
 *
 * `shadow_*` rows (the extraction-guard audit trail) are an internal artifact — they
 * pair with a real call's row — so they're excluded from every count/chart/log here.
 */
import { NextRequest, NextResponse } from 'next/server';
import { resolveMcpEmail } from '@/lib/mcp/session-identity';
import { creditAccountFor } from '@/lib/mcp/credit-account';
import { listPublicMcpTools } from '@/lib/mcp/public-catalog';
import { getWriteClient } from '@/lib/supabase/server-clients';
import { MCP_CHANNEL_OR_FILTER } from '@/lib/mcp/channel-filter';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const WINDOW_DAYS = 30;
const ROW_CAP = 2000; // bound the read for a heavy power user; usage totals note when hit.

interface CallRow { tool_name: string; status: string; credits_charged: number | null; created_at: string }

export async function GET(request: NextRequest) {
  const email = await resolveMcpEmail(request);
  if (!email) {
    return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  }

  const sinceIso = new Date(Date.now() - WINDOW_DAYS * 86_400_000).toISOString();
  const [account, callsRes] = await Promise.all([
    creditAccountFor(email),
    getWriteClient()
      .from('mcp_call_log')
      .select('tool_name, status, credits_charged, created_at')
      .eq('user_email', email)
      // MCP usage only: Ask Mindy (channel 'app_chat') calls are not MCP activity.
      .or(MCP_CHANNEL_OR_FILTER)
      .gte('created_at', sinceIso)
      .order('created_at', { ascending: false })
      .limit(ROW_CAP),
  ]);

  // A balance read error is surfaced as 503, never rendered as a 0-credit balance (#1975).
  // A pooled member's spendable balance is the pool's; an unreadable pool is already null below.
  if (account.personalBalance === null && account.payer !== 'pool') {
    return NextResponse.json(
      { success: false, error: 'Your credit balance is temporarily unavailable. Please refresh in a moment.' },
      { status: 503 },
    );
  }

  const allRows = (callsRes.data ?? []) as CallRow[];
  // Drop the guard's shadow audit rows — they're not user-facing calls.
  const rows = allRows.filter((r) => !String(r.status).startsWith('shadow_'));

  // 30-day rollups: spend per tool + spend per day.
  const byToolMap = new Map<string, { calls: number; credits: number }>();
  const byDayMap = new Map<string, { calls: number; credits: number }>();
  let totalCredits = 0;
  for (const r of rows) {
    const cr = r.credits_charged || 0;
    totalCredits += cr;
    const t = byToolMap.get(r.tool_name) ?? { calls: 0, credits: 0 };
    t.calls += 1; t.credits += cr;
    byToolMap.set(r.tool_name, t);
    const day = r.created_at.slice(0, 10); // YYYY-MM-DD (UTC)
    const d = byDayMap.get(day) ?? { calls: 0, credits: 0 };
    d.calls += 1; d.credits += cr;
    byDayMap.set(day, d);
  }

  const byTool = [...byToolMap.entries()]
    .map(([tool, v]) => ({ tool, calls: v.calls, credits: v.credits }))
    .sort((a, b) => b.credits - a.credits || b.calls - a.calls);
  const byDay = [...byDayMap.entries()]
    .map(([date, v]) => ({ date, calls: v.calls, credits: v.credits }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));

  // PUBLIC catalog only. Usage rows above still include any hidden tool a user called
  // before it was hidden — history is never rewritten.
  const tools = listPublicMcpTools().map((t) => {
    const fn = t.function as { name: string; description?: string };
    return { name: fn.name, description: fn.description ?? '', credits: (t._credits as number) ?? 0 };
  });

  return NextResponse.json({
    success: true,
    // Spendable balance. An unreadable POOL is null (unknown, never 0); an unresolved payer
    // keeps the personal balance (the status quo before pools).
    balance: account.spendable ?? (account.payer === 'pool' ? null : account.personalBalance),
    personalBalance: account.personalBalance,
    payer: account.payer,
    teamPool: account.pool
      ? { orgName: account.pool.orgName, balance: account.pool.balance, monthlyCredits: account.pool.monthlyCredits, seatLimit: account.pool.seatLimit }
      : null,
    tools,
    recentCalls: rows.slice(0, 50),
    usage: {
      windowDays: WINDOW_DAYS,
      totalCredits,
      totalCalls: rows.length,
      byTool,
      byDay,
      capped: allRows.length >= ROW_CAP,
    },
  });
}
