#!/usr/bin/env node

/**
 * Transcribe queued podcast episodes and save searchable timed segments.
 *
 * Pipeline per episode:
 *   1. Resolve Libsyn 302 redirect → CDN URL
 *   2. Download the audio and downsample large files with ffmpeg.
 *   3. Upload the file to the selected transcription provider for timed JSON.
 *   4. Atomically save the timed segments and complete the job.
 *
 * Resumable: processes pending jobs, optionally retries failed jobs,
 * and reclaims jobs whose workers have held them for 30 minutes.
 *
 * Usage:
 *   node scripts/transcribe-govcon-podcast.js                 # process all pending
 *   node scripts/transcribe-govcon-podcast.js --limit=5       # first 5
 *   node scripts/transcribe-govcon-podcast.js --retry-failed  # also retry failed (under attempt cap)
 *   node scripts/transcribe-govcon-podcast.js --dry-run       # don't call Groq
 *   node scripts/transcribe-govcon-podcast.js --segments-only --canary
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { createClient } = require('@supabase/supabase-js');

// ---- env --------------------------------------------------------
const envPath = path.join(__dirname, '..', '.env.local');
const envVars = {};
// Handle both plain KEY=value lines AND Vercel CLI's quoted-with-\n
// suffix format ("value\n") that's appended when secrets are stored
// with a trailing newline in the dashboard. Strip the artifact so the
// JWT / URL parses cleanly.
fs.readFileSync(envPath, 'utf8').split('\n').forEach(line => {
  if (!line || line.startsWith('#')) return;
  const eq = line.indexOf('=');
  if (eq < 0) return;
  const k = line.slice(0, eq).trim();
  let v = line.slice(eq + 1).trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
  v = v.replace(/\\n$/, '').replace(/\\n/g, '');
  envVars[k] = v;
});

const supabase = createClient(envVars.NEXT_PUBLIC_SUPABASE_URL, envVars.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

// Provider switch: PROVIDER=openai uses OpenAI Whisper (default after
// 2026-05-27 when Groq Dev Tier became unavailable). PROVIDER=groq
// keeps the old behaviour for if/when Dev Tier reopens.
const PROVIDER = (process.env.PROVIDER || 'openai').toLowerCase();
const OPENAI_API_KEY = envVars.OPENAI_API_KEY;
const GROQ_API_KEY = envVars.GROQ_API_KEY;
if (PROVIDER === 'openai' && !OPENAI_API_KEY) { console.error('OPENAI_API_KEY missing from .env.local'); process.exit(1); }
if (PROVIDER === 'groq' && !GROQ_API_KEY) { console.error('GROQ_API_KEY missing from .env.local'); process.exit(1); }

const args = process.argv.slice(2);
const isDryRun = args.includes('--dry-run');
const retryFailed = args.includes('--retry-failed');
// --segments-only: add timed segments to jobs that are already 'completed'
// (May 2026 run stored text only). Does NOT touch transcript_text or the
// Mindy RAG chunks; only writes podcast_transcript_segments + segment_* columns.
const segmentsOnly = args.includes('--segments-only');
const isCanary = args.includes('--canary');
const limitArg = args.find(a => a.startsWith('--limit='));
const LIMIT = isCanary ? 1 : limitArg ? Number(limitArg.slice('--limit='.length)) : Infinity;

const MAX_ATTEMPTS = 3;
const CLAIM_TIMEOUT_MS = 30 * 60 * 1000;
const JOB_BUDGET_MS = 25 * 60 * 1000;
const FAILURE_UPDATE_TIMEOUT_MS = 30_000;
const MAX_TIMESTAMP_SECONDS = 9_999_999.99; // NUMERIC(9, 2) in Postgres
const statusColumn = segmentsOnly ? 'segment_status' : 'status';
const attemptsColumn = segmentsOnly ? 'segment_attempts' : 'attempts';
// Both providers cap at 25MB file size. Both lack reliable URL-fetch
// behind redirects. So we ALWAYS download + (if needed) downsample
// before uploading. Threshold below which we skip the downsample
// (raw download works directly).
const SIZE_THRESHOLD = 20 * 1024 * 1024;

// Provider-specific endpoint config
const PROVIDER_CFG = {
  openai: {
    endpoint: 'https://api.openai.com/v1/audio/transcriptions',
    model: 'whisper-1',
    label: 'whisper-1',
    apiKey: OPENAI_API_KEY,
    costPerHour: 0.36,       // $0.006/min = $0.36/hr
    providerTag: 'openai_whisper_1',
  },
  groq: {
    endpoint: 'https://api.groq.com/openai/v1/audio/transcriptions',
    model: 'whisper-large-v3-turbo',
    label: 'whisper-large-v3-turbo',
    apiKey: GROQ_API_KEY,
    costPerHour: 0.04,
    providerTag: 'groq_whisper_v3_turbo',
  },
}[PROVIDER];

const COST_PER_HOUR = PROVIDER_CFG.costPerHour;

// ---- redirect resolver -----------------------------------------

async function resolveRedirect(url, signal) {
  // Single HEAD request to chase one 302 hop (Libsyn pattern)
  const res = await fetch(url, { method: 'HEAD', redirect: 'manual', signal });
  if (res.status === 200) return url;
  if (res.status === 301 || res.status === 302 || res.status === 303 || res.status === 307 || res.status === 308) {
    const loc = res.headers.get('location');
    if (loc) return loc;
  }
  return url; // fall back to original
}

// ---- big-file downsample ---------------------------------------

function downsampleToTemp(inputPath, outputPath, signal, aggressive = false) {
  return new Promise((resolve, reject) => {
    // aggressive=false: mono 16kHz 32kbps (~14MB/hr)
    // aggressive=true:  mono 8kHz 16kbps  (~7MB/hr) — for 100+ min episodes
    const args = aggressive
      ? ['-ac', '1', '-ar', '8000',  '-b:a', '16k']
      : ['-ac', '1', '-ar', '16000', '-b:a', '32k'];
    const ff = spawn('ffmpeg', [
      '-y', '-i', inputPath,
      ...args,
      '-loglevel', 'error',
      outputPath,
    ], { signal, killSignal: 'SIGKILL' });
    let stderr = '';
    ff.stderr.on('data', d => { stderr += d.toString(); });
    ff.on('exit', code => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exit ${code}: ${stderr.slice(0, 500)}`));
    });
    ff.on('error', reject);
  });
}

async function downloadToTemp(url, tmp, signal) {
  // Use curl for large-file downloads — Node fetch+arrayBuffer buffers the
  // entire response and breaks on 150MB+ files with mid-stream connection
  // drops. curl streams to disk, follows redirects, and retries.
  await new Promise((resolve, reject) => {
    const cu = spawn('curl', [
      '-sSL',                  // silent, show errors, follow redirects
      '--max-time', '600',     // 10-min hard cap per download
      '--retry', '3',
      '--retry-delay', '5',
      '--retry-all-errors',
      '-o', tmp,
      url,
    ], { signal, killSignal: 'SIGKILL' });
    let stderr = '';
    cu.stderr.on('data', d => { stderr += d.toString(); });
    cu.on('exit', code => {
      if (code === 0) resolve();
      else reject(new Error(`curl exit ${code}: ${stderr.slice(0, 500)}`));
    });
    cu.on('error', reject);
  });
}

// ---- Groq transcription ----------------------------------------

// Both providers throw 429 with a "Please try again in N seconds" hint
// when rate-limited. Parse that hint, sleep, retry. 429 retries DON'T
// count against the job's attempts cap because they're recoverable.
function parseRetryAfterSeconds(errText) {
  const m = errText.match(/try again in (\d+(?:\.\d+)?)m(\d+(?:\.\d+)?)?s/i)
        || errText.match(/try again in (\d+(?:\.\d+)?)s/i);
  if (!m) return 30;
  if (m[2]) return Math.ceil(parseFloat(m[1]) * 60 + parseFloat(m[2]));
  return Math.ceil(parseFloat(m[1]));
}

async function callProvider(fd, label, signal) {
  // Single POST + 429-aware wait+retry loop (max 5 waits = ~10 min).
  // Also retries on network-level failures ("fetch failed") which we
  // see on large multipart uploads — undici gives up silently with no
  // status code if the connection stalls.
  let netRetries = 0;
  const MAX_NET_RETRIES = 4;
  for (let attempt = 0; attempt < 10; attempt++) {
    signal.throwIfAborted();
    const attemptSignal = AbortSignal.any([signal, AbortSignal.timeout(12 * 60 * 1000)]);
    let res;
    let text;
    try {
      res = await fetch(PROVIDER_CFG.endpoint, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${PROVIDER_CFG.apiKey}` },
        body: fd,
        signal: attemptSignal,
      });
      text = await res.text();
    } catch (e) {
      signal.throwIfAborted();
      const msg = String(e?.message || e);
      if (netRetries++ < MAX_NET_RETRIES) {
        const backoff = 10 + netRetries * 15;
        console.log(`  [net-retry ${netRetries}/${MAX_NET_RETRIES}] ${msg} — sleeping ${backoff}s`);
        await delay(backoff * 1000, undefined, { signal });
        continue;
      }
      throw new Error(`${PROVIDER} ${label} network: ${msg}`);
    }
    signal.throwIfAborted();
    if (res.ok) return text.trim();
    if (res.status === 429) {
      const waitSec = Math.min(parseRetryAfterSeconds(text) + 2, 300);
      console.log(`  [rate-limit] sleeping ${waitSec}s before retry...`);
      await delay(waitSec * 1000, undefined, { signal });
      continue;
    }
    throw new Error(`${PROVIDER} ${label} ${res.status}: ${text.slice(0, 300)}`);
  }
  throw new Error(`${PROVIDER} ${label}: retries exhausted`);
}

// OpenAI doesn't accept URLs — always upload. So this helper builds
// the multipart upload regardless of provider, and the main loop now
// always downloads then uploads (no URL-fetch path).
async function transcribeFile(filePath, signal) {
  const fd = new FormData();
  const buf = fs.readFileSync(filePath);
  const blob = new Blob([buf], { type: 'audio/mpeg' });
  fd.append('file', blob, path.basename(filePath));
  fd.append('model', PROVIDER_CFG.model);
  fd.append('response_format', 'verbose_json');
  const raw = await callProvider(fd, 'file transcribe', signal);
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw new Error(`verbose_json parse failed: ${String(raw).slice(0, 200)}`); }
  return validateTimedTranscript(parsed);
}

function validateTimedTranscript(parsed) {
  const text = typeof parsed?.text === 'string' ? parsed.text.trim() : '';
  if (!text) throw new Error('verbose_json returned an empty transcript');
  if (!Array.isArray(parsed.segments)) throw new Error('verbose_json returned no segments');

  const segments = [];
  for (const [index, segment] of parsed.segments.entries()) {
    const { start, end, text: segmentText } = segment ?? {};
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || end > MAX_TIMESTAMP_SECONDS) {
      throw new Error(`verbose_json returned invalid timestamps for segment ${index}`);
    }
    if (typeof segmentText === 'string' && segmentText.trim()) {
      segments.push({ start, end, text: segmentText.trim() });
    }
  }
  if (!segments.length) throw new Error('verbose_json returned no nonempty segments');
  return { text, segments };
}

async function saveSegments(job, segments, transcript, costUsd, signal) {
  const params = {
    p_job_id: job.id,
    p_expected_attempts: job[attemptsColumn],
    p_segments: segments,
    p_provider: PROVIDER_CFG.providerTag,
  };
  if (!segmentsOnly) {
    Object.assign(params, {
      p_transcript_text: transcript,
      p_provider_cost_usd: costUsd.toFixed(5),
    });
  }
  const { data, error } = await supabase.rpc('replace_podcast_segments', params).abortSignal(signal).single();
  if (error?.code === 'PPC01') {
    throw new Error('Claims lost: 1. Stopping after a lost segment save. Check RPC-owner RLS access and claim ownership before resuming.');
  }
  if (error) throw new Error(`transcript save: ${error.message}`);
  if (data?.segment_count !== segments.length) throw new Error('transcript save: missing or incorrect segment count');
  return data;
}

// ---- main loop -------------------------------------------------

function eligibleJobs(query, staleBefore) {
  const ready = [segmentsOnly ? 'segment_status.is.null' : 'status.eq.pending'];
  if (retryFailed) ready.push(`${statusColumn}.eq.failed`);
  const stale = `or(claim_started_at.lt.${staleBefore},and(claim_started_at.is.null,updated_at.lt.${staleBefore}))`;
  // The attempt cap applies to ordinary retries. Recover an expired claim
  // even if its worker died on the last attempt, and advance its claim token.
  query = query.or(`and(${attemptsColumn}.lt.${MAX_ATTEMPTS},or(${ready.join(',')})),and(${statusColumn}.eq.in_progress,${stale})`);
  return segmentsOnly ? query.eq('status', 'completed') : query;
}

async function claimNextJob() {
  while (true) {
    const staleBefore = new Date(Date.now() - CLAIM_TIMEOUT_MS).toISOString();
    const list = supabase
      .from('podcast_transcription_jobs')
      .select(`id, ${attemptsColumn}`)
      .order('duration_seconds', { ascending: true })
      .order('id')
      .limit(10);
    const { data: candidates, error: listError } = await eligibleJobs(list, staleBefore);
    if (listError) throw new Error(`job candidates: ${listError.message}`);
    if (!candidates.length) return null;

    for (const candidate of candidates) {
      const now = new Date().toISOString();
      const attempts = candidate[attemptsColumn] + 1;
      const update = supabase
        .from('podcast_transcription_jobs')
        .update({
          [statusColumn]: 'in_progress',
          [attemptsColumn]: attempts,
          claim_started_at: now,
          updated_at: now,
        }, { count: 'exact' })
        .eq('id', candidate.id)
        .eq(attemptsColumn, candidate[attemptsColumn]);
      // Let the conditional UPDATE recheck ownership under the row lock.
      // Read the winner separately, with a bound on the returned job.
      const { count, error: claimError } = await eligibleJobs(update, staleBefore);
      if (claimError) throw new Error(`job claim: ${claimError.message}`);
      if (count === 0) continue;
      if (count !== 1) throw new Error(`job claim: expected one affected row, received ${count}`);

      let readClaim = supabase.from('podcast_transcription_jobs')
        .select(`id, ${attemptsColumn}, episode_title, audio_url, duration_seconds, audio_bytes`)
        .eq('id', candidate.id)
        .eq(statusColumn, 'in_progress')
        .eq(attemptsColumn, attempts)
        .eq('claim_started_at', now)
        .limit(1);
      if (segmentsOnly) readClaim = readClaim.eq('status', 'completed');
      const { data: claimed, error: readError } = await readClaim.maybeSingle();
      if (readError) throw new Error(`claimed job read: ${readError.message}`);
      if (claimed) return { ...claimed, claimedAt: now };
    }
    // Every candidate changed before we could claim it. Read the next batch.
    await new Promise(r => setTimeout(r, 200 + Math.random() * 300));
  }
}

async function failJob(job, message) {
  let query = supabase.from('podcast_transcription_jobs')
    .update({
      [statusColumn]: 'failed',
      [segmentsOnly ? 'segment_error' : 'last_error']: message,
      claim_started_at: null,
      updated_at: new Date().toISOString(),
    }, { count: 'exact' })
    .eq('id', job.id)
    .eq(statusColumn, 'in_progress')
    .eq(attemptsColumn, job[attemptsColumn]);
  if (segmentsOnly) query = query.eq('status', 'completed');
  const { count, error } = await query.abortSignal(AbortSignal.timeout(FAILURE_UPDATE_TIMEOUT_MS));
  if (error) throw new Error(`job failure update: ${error.message}`);
  if (count !== 0 && count !== 1) throw new Error(`job failure update: unexpected affected row count ${count}`);
  return count === 1;
}

const WORKER_ID = process.env.WORKER_ID || String(process.pid);

async function main() {
  if (isCanary && (!segmentsOnly || isDryRun || limitArg)) {
    throw new Error('--canary requires --segments-only and runs exactly one live job');
  }
  if (limitArg && (!Number.isSafeInteger(LIMIT) || LIMIT < 1)) {
    throw new Error('--limit requires a positive integer');
  }
  console.log(`[transcribe w${WORKER_ID}] Provider: ${PROVIDER} (${PROVIDER_CFG.label}) · $${COST_PER_HOUR}/hr · Mode: ${isDryRun ? 'DRY RUN' : 'LIVE'}${retryFailed ? ' (+ retry failed)' : ''}`);

  if (isDryRun) {
    const staleBefore = new Date(Date.now() - CLAIM_TIMEOUT_MS).toISOString();
    const query = supabase
      .from('podcast_transcription_jobs')
      .select('id', { count: 'exact', head: true });
    const { count, error } = await eligibleJobs(query, staleBefore);
    if (error) throw new Error(`job count: ${error.message}`);
    if (!Number.isSafeInteger(count) || count < 0) throw new Error('job count: missing exact count');
    console.log(`[transcribe w${WORKER_ID}] DRY${segmentsOnly ? ' (segments-only)' : ''}: ${Math.min(count, LIMIT)} jobs would be processed`);
    return;
  }

  let done = 0, failed = 0, totalCost = 0, totalSeconds = 0;
  let processedCount = 0;
  const startedAt = Date.now();

  while (processedCount < LIMIT) {
    const job = await claimNextJob();
    if (!job) break;
    processedCount++;

    const minLabel = `${Math.floor(job.duration_seconds / 60)}m${String(job.duration_seconds % 60).padStart(2, '0')}s`;
    console.log(`\n[w${WORKER_ID} #${processedCount}] (${minLabel}) ${job.episode_title.slice(0, 70)}`);

    // job is already claimed (in_progress, attempts bumped) by claimNextJob

    const remainingMs = Date.parse(job.claimedAt) + JOB_BUDGET_MS - Date.now();
    const deadline = AbortSignal.timeout(Math.max(0, remainingMs));
    const tempFiles = [];
    let saving = false;
    try {
      if (remainingMs <= 0) throw new Error('Job processing deadline reached');
      const sizeBytes = job.audio_bytes || 0;

      // Resolve redirect (Libsyn 302→CDN) then always download — OpenAI
      // requires file upload, no URL support. For files >20MB we
      // additionally downsample (mono 16kHz 32kbps) to fit under the
      // 25MB Whisper-1 cap.
      const resolved = await resolveRedirect(job.audio_url, deadline);
      console.log(`  > downloading (${Math.round(sizeBytes / 1024 / 1024) || '?'}MB)…`);
      const downloaded = path.join(os.tmpdir(), `podcast-${crypto.randomBytes(6).toString('hex')}.mp3`);
      tempFiles.push(downloaded);
      await downloadToTemp(resolved, downloaded, deadline);
      const downloadedSize = fs.statSync(downloaded).size;

      let uploadPath = downloaded;
      const WHISPER_CAP = 25 * 1024 * 1024;
      if (downloadedSize > SIZE_THRESHOLD) {
        const downsampled = downloaded.replace(/\.mp3$/, '.lo.mp3');
        tempFiles.push(downsampled);
        await downsampleToTemp(downloaded, downsampled, deadline);
        let outSize = fs.statSync(downsampled).size;
        console.log(`  downsampled: ${Math.round(outSize / 1024 / 1024)}MB`);
        uploadPath = downsampled;

        // Fallback for 100+ min episodes where 16kHz still exceeds Whisper's 25MB cap.
        if (outSize > WHISPER_CAP) {
          const lower = downloaded.replace(/\.mp3$/, '.lower.mp3');
          tempFiles.push(lower);
          await downsampleToTemp(downloaded, lower, deadline, true);
          outSize = fs.statSync(lower).size;
          console.log(`  aggressive downsample (8kHz 16kbps): ${Math.round(outSize / 1024 / 1024)}MB`);
          uploadPath = lower;
        }
      }
      const { text: transcript, segments } = await transcribeFile(uploadPath, deadline);

      const costUsd = (job.duration_seconds / 3600) * COST_PER_HOUR;
      totalCost += costUsd;
      totalSeconds += job.duration_seconds;

      deadline.throwIfAborted();
      saving = true;
      const { segment_count: segCount } = await saveSegments(job, segments, transcript, costUsd, deadline);

      done++;
      if (segmentsOnly) {
        console.log(`  ✓ ${segCount} segments · $${costUsd.toFixed(4)} (segments-only)`);
      } else {
        console.log(`  ✓ ${transcript.length} chars · ${segCount} segments · $${costUsd.toFixed(4)}`);
      }
    } catch (e) {
      if (saving) throw e; // Retain the claim for recovery after an uncertain DB write.
      const errMsg = deadline.aborted ? 'Job processing deadline reached before claim expiry' : String(e?.message || e).slice(0, 800);
      console.error(`  ✗ ${errMsg}`);
      if (await failJob(job, errMsg)) failed++;
      else {
        throw new Error('Claims lost: 1. Stopping after a lost failure update. Check claim ownership before resuming.');
      }
    } finally {
      for (const t of tempFiles) try { fs.unlinkSync(t); } catch {}
    }
  }

  const elapsed = ((Date.now() - startedAt) / 60_000).toFixed(1);
  console.log(`\n[transcribe w${WORKER_ID}] ✅ Run complete`);
  console.log(`  Completed:    ${done}`);
  console.log(`  Failed:       ${failed}`);
  console.log('  Claims lost:  0');
  console.log(`  Total audio:  ${(totalSeconds / 3600).toFixed(1)} hrs`);
  console.log(`  Total spend:  $${totalCost.toFixed(2)}`);
  console.log(`  Elapsed:      ${elapsed} min`);
  if (isCanary && (done !== 1 || failed !== 0)) {
    throw new Error('Canary requires exactly one successful save, zero failures, and zero lost claims');
  }
}

main().catch(e => { console.error(e); process.exit(1); });
