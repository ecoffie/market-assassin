#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * Merge Agency Intelligence from Supabase into agency-pain-points.json
 *
 * Converts:
 * - GAO high-risk reports -> pain points
 * - Contract patterns (spending data) -> priorities
 *
 * Usage:
 *   node scripts/merge-agency-intelligence.js --preview    # Preview only
 *   node scripts/merge-agency-intelligence.js --merge      # Merge into JSON
 */

const fs = require('fs');
const path = require('path');
const { supabaseRestHeaders } = require('../src/lib/supabase/api-key-headers.mjs');

// Load .env.local BEFORE reading process.env below. These constants are captured at
// module load, so a preloader (`node -r dotenv/config`) is too late — dotenv must run
// here, inline, or SUPABASE_KEY is undefined and every request 401s.
//
// .env.local is gitignored, so it exists only in the MAIN checkout — a git worktree
// has none. Fall back to the main working tree's copy so this runs from either.
const localEnv = path.join(__dirname, '../.env.local');
let envPath = localEnv;
if (!fs.existsSync(envPath)) {
  try {
    const mainRoot = require('child_process')
      .execSync('git worktree list --porcelain', { cwd: __dirname, encoding: 'utf8' })
      .split('\n')[0]
      .replace(/^worktree /, '')
      .trim();
    const candidate = path.join(mainRoot, '.env.local');
    if (fs.existsSync(candidate)) envPath = candidate;
  } catch {
    // fall through — the missing-key guard below reports it clearly
  }
}
require('dotenv').config({ path: envPath });

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://krpyelfrbicmvsmwovti.supabase.co';
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_KEY) {
  console.error('✗ SUPABASE_SERVICE_ROLE_KEY not found (looked in .env.local).');
  console.error('  Without it every Supabase request returns 401.');
  process.exit(1);
}

const PAIN_POINTS_PATH = path.join(__dirname, '../src/data/agency-pain-points.json');

async function fetchAgencyIntelligence() {
  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/agency_intelligence?select=*`,
    {
      headers: supabaseRestHeaders(SUPABASE_KEY),
    }
  );

  if (!response.ok) {
    throw new Error(`Supabase error: ${response.status}`);
  }

  return response.json();
}

function convertToPainPointsFormat(dbRecords) {
  // Group by agency
  const byAgency = {};

  for (const record of dbRecords) {
    const agency = record.agency_name;
    if (!byAgency[agency]) {
      byAgency[agency] = {
        painPoints: [],
        priorities: [],
      };
    }

    // Convert based on type
    if (record.intelligence_type === 'gao_high_risk') {
      // REFUSED (2026-11-18). --merge used to append `${title} (Source: GAO)` from every
      // gao_high_risk row — the same path that created the 278 legacy 1993–2000 strings
      // archived by #2146. Replacements go through scripts/painpoints/* + Eric approval,
      // never this merge. Skipping here keeps --preview/--merge from undoing that pin.
      continue;
    } else if (record.intelligence_type === 'contract_pattern') {
      // Spending patterns become priorities
      const priority = record.description || record.title;
      if (!byAgency[agency].priorities.includes(priority)) {
        byAgency[agency].priorities.push(priority);
      }
    } else if (record.intelligence_type === 'budget_priority') {
      // Budget items become priorities
      const priority = record.description || record.title;
      if (!byAgency[agency].priorities.includes(priority)) {
        byAgency[agency].priorities.push(priority);
      }
    }
  }

  return byAgency;
}

async function main() {
  const mode = process.argv[2] || '--preview';

  console.log('=== Agency Intelligence Merger ===\n');

  // Load existing pain points
  const existingData = JSON.parse(fs.readFileSync(PAIN_POINTS_PATH, 'utf-8'));
  const existingAgencies = Object.keys(existingData.agencies);
  console.log(`Existing agencies in JSON: ${existingAgencies.length}`);

  // Fetch from database
  console.log('Fetching from Supabase...');
  const dbRecords = await fetchAgencyIntelligence();
  console.log(`Database records: ${dbRecords.length}`);

  // Convert to pain points format
  const converted = convertToPainPointsFormat(dbRecords);
  const dbAgencies = Object.keys(converted);
  console.log(`Database agencies: ${dbAgencies.length}`);

  // Find agencies NOT in existing JSON
  const newAgencies = dbAgencies.filter(a =>
    !existingAgencies.includes(a) &&
    a !== 'General Government' &&
    a !== 'Executive Branch'
  );
  console.log(`\nNew agencies to add: ${newAgencies.length}`);

  // Find agencies that exist but can be enhanced
  const enhanceable = dbAgencies.filter(a => existingAgencies.includes(a));
  console.log(`Agencies to enhance: ${enhanceable.length}`);

  if (mode === '--preview') {
    console.log('\n=== NEW AGENCIES (preview) ===');
    for (const agency of newAgencies.slice(0, 20)) {
      const data = converted[agency];
      console.log(`\n${agency}:`);
      console.log(`  Pain points: ${data.painPoints.length}`);
      console.log(`  Priorities: ${data.priorities.length}`);
      if (data.painPoints.length > 0) {
        console.log(`  Sample: "${data.painPoints[0].slice(0, 60)}..."`);
      }
    }

    if (newAgencies.length > 20) {
      console.log(`\n... and ${newAgencies.length - 20} more agencies`);
    }

    console.log('\n=== ENHANCEMENTS (preview) ===');
    let enhancedCount = 0;
    for (const agency of enhanceable.slice(0, 10)) {
      const existing = existingData.agencies[agency];
      const newData = converted[agency];

      const newPainPoints = newData.painPoints.filter(p =>
        !existing.painPoints.some(ep => ep.includes(p.split(' (Source:')[0].slice(0, 30)))
      );
      const newPriorities = newData.priorities.filter(p =>
        !existing.priorities.some(ep => ep.includes(p.slice(0, 30)))
      );

      if (newPainPoints.length > 0 || newPriorities.length > 0) {
        console.log(`\n${agency}:`);
        console.log(`  New pain points: ${newPainPoints.length}`);
        console.log(`  New priorities: ${newPriorities.length}`);
        enhancedCount++;
      }
    }

    console.log('\n=== SUMMARY ===');
    console.log(`Current agencies: ${existingAgencies.length}`);
    console.log(`New agencies: ${newAgencies.length}`);
    console.log(`Total after merge: ${existingAgencies.length + newAgencies.length}`);
    console.log('\nRun with --merge to apply changes');

  } else if (mode === '--merge') {
    console.log('\n=== MERGING ===');

    // Defense in depth: never write a "(Source: GAO)" string even if a future converter regresses.
    const gaoLeak = Object.values(converted).some((d) =>
      (d.painPoints || []).some((p) => /\(Source:\s*GAO\)\s*$/i.test(p)),
    );
    if (gaoLeak) {
      console.error('✗ REFUSED: converted set still contains "(Source: GAO)" pain points.');
      console.error('  Legacy GAO strings are pinned/archived (#2146). See tasks/gao-painpoints-decision-pack-2026-11-18.md');
      process.exit(1);
    }

    let addedAgencies = 0;
    let addedPainPoints = 0;
    let addedPriorities = 0;

    // Add new agencies
    for (const agency of newAgencies) {
      const data = converted[agency];
      if (data.painPoints.length > 0 || data.priorities.length > 0) {
        existingData.agencies[agency] = {
          painPoints: data.painPoints,
          priorities: data.priorities,
        };
        addedAgencies++;
        addedPainPoints += data.painPoints.length;
        addedPriorities += data.priorities.length;
      }
    }

    // Enhance existing agencies
    for (const agency of enhanceable) {
      const existing = existingData.agencies[agency];
      const newData = converted[agency];

      // Add new pain points (dedupe)
      for (const pp of newData.painPoints) {
        const shortText = pp.split(' (Source:')[0].slice(0, 30);
        if (!existing.painPoints.some(ep => ep.includes(shortText))) {
          existing.painPoints.push(pp);
          addedPainPoints++;
        }
      }

      // Add new priorities (dedupe)
      for (const pr of newData.priorities) {
        const shortText = pr.slice(0, 30);
        if (!existing.priorities.some(ep => ep.includes(shortText))) {
          existing.priorities.push(pr);
          addedPriorities++;
        }
      }
    }

    // Write back
    fs.writeFileSync(PAIN_POINTS_PATH, JSON.stringify(existingData, null, 2));

    console.log(`Added ${addedAgencies} new agencies`);
    console.log(`Added ${addedPainPoints} pain points`);
    console.log(`Added ${addedPriorities} priorities`);
    console.log(`\nTotal agencies: ${Object.keys(existingData.agencies).length}`);
    console.log(`\nWritten to: ${PAIN_POINTS_PATH}`);
  }
}

main().catch(console.error);
