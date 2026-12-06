#!/usr/bin/env node

/**
 * Queue podcast episodes for Groq Whisper transcription.
 *
 * By default queues episodes at least 15 minutes long without a feed
 * transcript. Use --min-seconds and --include-tagged to widen that set.
 *
 * Inserts one job per qualifying episode and refreshes existing metadata.
 * Use --dry-run to project the writes from the same eligibility rules.
 *
 * Run before scripts/transcribe-govcon-podcast.js.
 */

const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');

const envPath = path.join(__dirname, '..', '.env.local');
const envVars = {};
fs.readFileSync(envPath, 'utf8').split('\n').forEach(line => {
  if (!line || line.startsWith('#')) return;
  const [k, ...rest] = line.split('=');
  if (!k || !rest.length) return;
  let v = rest.join('=').trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
  envVars[k.trim()] = v;
});
const supabase = createClient(envVars.NEXT_PUBLIC_SUPABASE_URL, envVars.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

const RSS_URL = 'https://feeds.libsyn.com/govcongiants';
// --min-seconds=N overrides the 15-minute floor (2026-12-06: 0 queues the
// short daily episodes too, so every episode gets timed segments).
// --include-tagged also queues episodes that carry a Libsyn <podcast:transcript>.
const cliArgs = process.argv.slice(2);
const minArg = (cliArgs.find(a => a.startsWith('--min-seconds=')) || '').split('=')[1];
const MIN_SECONDS = minArg !== undefined && minArg !== '' ? parseInt(minArg, 10) : 15 * 60;
const INCLUDE_TAGGED = cliArgs.includes('--include-tagged');
const DRY = cliArgs.includes('--dry-run');

function extractTag(xml, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = xml.match(re);
  if (!m) return null;
  let v = m[1].trim();
  const cdata = v.match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
  if (cdata) v = cdata[1];
  return v;
}
function extractAttr(xml, tag, attr) {
  const re = new RegExp(`<${tag}[^>]*\\s${attr}=["']([^"']+)["'][^>]*\\/?>`, 'i');
  const m = xml.match(re);
  return m ? m[1] : null;
}
function parseDuration(d) {
  const p = (d || '0:00').split(':').map(Number);
  if (p.length === 3) return p[0] * 3600 + p[1] * 60 + p[2];
  if (p.length === 2) return p[0] * 60 + p[1];
  return p[0] || 0;
}

async function main() {
  console.log(`[queue] Fetching RSS: ${RSS_URL}`);
  const res = await fetch(RSS_URL);
  if (!res.ok) throw new Error(`Libsyn RSS fetch failed (HTTP ${res.status})`);
  const xml = await res.text();
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(xml))) items.push(m[1]);
  if (!items.length) throw new Error('Libsyn RSS returned no episode items');
  console.log(`[queue] Feed items: ${items.length}`);

  let tagged = 0, skippedShort = 0, skippedTagged = 0;
  let inserted = 0, refreshed = 0, dated = 0, unchanged = 0, changedDuringRun = 0;
  const candidates = new Set();
  for (const item of items) {
    const title = extractTag(item, 'title') || '';
    const link = extractTag(item, 'link') || '';
    const audioUrl = extractAttr(item, 'enclosure', 'url');
    const audioBytes = parseInt(extractAttr(item, 'enclosure', 'length') || '0', 10);
    const durationStr = extractTag(item, 'itunes:duration');
    const seconds = parseDuration(durationStr);
    const hasTranscript = /<podcast:transcript(?=[\s/>])/i.test(item);
    const pub = extractTag(item, 'pubDate');
    const publishedAt = pub && !isNaN(Date.parse(pub)) ? new Date(pub).toISOString() : null;

    if (hasTranscript) tagged++;
    if (!audioUrl || !link) continue;
    if (seconds < MIN_SECONDS) { skippedShort++; continue; }
    if (hasTranscript && !INCLUDE_TAGGED) { skippedTagged++; continue; }

    const sourcePath = link.replace(/^https?:\/\//, 'libsyn:');
    if (candidates.has(sourcePath)) continue;
    candidates.add(sourcePath);
    const metadata = {
      episode_title: title.replace(/^<!\[CDATA\[|\]\]>$/g, ''),
      episode_url: link,
      audio_url: audioUrl,
      audio_bytes: audioBytes,
      duration_seconds: seconds,
    };

    const { data: matches, error: lookupError } = await supabase
      .from('podcast_transcription_jobs')
      .select('id, status, episode_published_at')
      .eq('source_path', sourcePath)
      .limit(1);
    if (lookupError) throw new Error(`job lookup (${title.slice(0, 60)}): ${lookupError.message}`);
    const [existing] = matches;

    if (!existing) {
      if (!DRY) {
        const { count, error } = await supabase.from('podcast_transcription_jobs').insert({
          ...metadata, episode_published_at: publishedAt, source_path: sourcePath, status: 'pending',
        }, { count: 'exact' });
        if (error) throw new Error(`job insert (${title.slice(0, 60)}): ${error.message}`);
        if (count !== 1) throw new Error(`job insert (${title.slice(0, 60)}): expected one affected row, received ${count}`);
      }
      inserted++;
      continue;
    }

    const refresh = existing.status !== 'completed' && existing.status !== 'in_progress';
    const changeDate = publishedAt && Date.parse(publishedAt) !== Date.parse(existing.episode_published_at);
    if (!refresh && !changeDate) { unchanged++; continue; }

    if (!DRY) {
      const patch = refresh ? { ...metadata, updated_at: new Date().toISOString() } : {};
      if (changeDate) patch.episode_published_at = publishedAt;
      let query = supabase.from('podcast_transcription_jobs').update(patch, { count: 'exact' })
        .eq('id', existing.id).eq('status', existing.status);
      if (changeDate) {
        query = existing.episode_published_at === null
          ? query.is('episode_published_at', null)
          : query.eq('episode_published_at', existing.episode_published_at);
      }
      const { count, error } = await query;
      if (error) throw new Error(`job update (${title.slice(0, 60)}): ${error.message}`);
      if (count === 0) { changedDuringRun++; continue; }
      if (count !== 1) throw new Error(`job update (${title.slice(0, 60)}): expected one affected row, received ${count}`);
    }
    if (refresh) refreshed++;
    else dated++;
  }

  console.log(`\n[queue] ✅ Done${DRY ? ' (DRY RUN: nothing written)' : ''} · min seconds ${MIN_SECONDS} · include tagged ${INCLUDE_TAGGED}`);
  console.log(`  Feed items with a transcript tag: ${tagged} of ${items.length}`);
  console.log(`  Candidates (unique sources): ${candidates.size}`);
  console.log(`  Skipped — too short: ${skippedShort}`);
  console.log(`  Skipped — transcript tag: ${skippedTagged}`);
  const label = DRY ? 'Projected ' : '';
  console.log(`  ${label}new pending jobs: ${inserted}`);
  console.log(`  ${label}metadata refreshes: ${refreshed}`);
  console.log(`  ${label}publication-date-only updates: ${dated}`);
  console.log(`  Already up to date: ${unchanged}`);
  if (!DRY) console.log(`  Skipped after a concurrent row change: ${changedDuringRun}`);
}

main().catch(e => { console.error(e); process.exit(1); });
