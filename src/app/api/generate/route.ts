import { NextRequest, NextResponse } from 'next/server';
import { getPainPointsForAgency, categorizePainPoints } from '@/lib/utils/pain-points';
import { getContentUsage, rateLimitResponse, refundContentGeneration, reserveContentGeneration, type ContentReservation } from '@/lib/rate-limit';
import { getVerifiedIdentity, identityFailureResponse, verifyClaimedIdentity } from '@/lib/api-auth';
import { hasViableSignedLinkParams, readBoundedBodyText } from './pre-body-auth';
import { trackGeneration } from '@/lib/abuse-detection';
import { hasContentGeneratorAccess } from '@/lib/access-codes';
import { humanizePost } from '@/lib/utils/humanize-post';
import { callLLM } from '@/lib/llm/call-llm';

// CORS headers for cross-origin requests
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-mi-auth-token',
};

// Grok is only the LAST fallback in the LLM chain now (see callGrokAPI → callLLM).
// Kept solely for the "is any provider configured?" gate below.
const GROK_API_KEY = process.env.GROK_API_KEY;

// Post Templates
const POST_TEMPLATES: Record<string, { name: string; description: string; prompt: string }> = {
  'story-driven': {
    name: 'Story-Driven',
    description: 'Personal narrative connecting your experience to agency challenges',
    prompt: `Write a story-based LinkedIn post that:
- Opens with a relatable scenario or personal anecdote
- Connects to the agency pain point naturally
- Shows empathy and understanding
- Transitions to how your solution helps
- Ends with a thought-provoking question or call-to-action
- Uses conversational, authentic tone
- 200-300 words`
  },
  'stat-heavy': {
    name: 'Data-Driven',
    description: 'Statistics-focused post with hard numbers and sources',
    prompt: `Write a data-heavy LinkedIn post that:
- Opens with a striking statistic
- Lists 3-4 key data points with sources
- Uses bullet points for scannability
- Cites authoritative sources (GAO, agency reports)
- Connects numbers to real-world impact
- Ends with how your capabilities address the data
- Professional, authoritative tone
- 150-250 words`
  },
  'question-based': {
    name: 'Question-Based',
    description: 'Starts with provocative question (GEO optimized)',
    prompt: `Write a question-based LinkedIn post that:
- Opens with a thought-provoking question related to the pain point
- Provides 2-3 insights that answer the question
- Uses "What if..." or "Why do..." or "How can..." format
- Optimized for AI search engines (clear Q&A structure)
- Includes supporting statistics
- Ends with a call to discuss or share thoughts
- Engaging, conversational tone
- 150-200 words`
  },
  'case-study': {
    name: 'Case Study',
    description: 'Problem -> Solution -> Result format',
    prompt: `Write a case study-style LinkedIn post that:
- Problem: Describe the agency's specific challenge
- Solution: Explain your approach or capability
- Result: Share expected outcomes or impact
- Uses clear section headers or emojis
- Includes relevant statistics
- Shows concrete value proposition
- Professional, results-oriented tone
- 200-250 words`
  },
  'thought-leadership': {
    name: 'Thought Leadership',
    description: 'Industry insight with forward-looking perspective',
    prompt: `Write a thought leadership LinkedIn post that:
- Provides unique industry perspective on the pain point
- Discusses trends and future implications
- Positions you as an expert/advisor
- References current events or recent reports
- Offers actionable insights
- Avoids sales pitch, focuses on value
- Ends with invitation to connect or discuss
- Authoritative, visionary tone
- 250-300 words`
  },
  'list-tips': {
    name: 'List/Tips',
    description: 'Numbered insights or actionable recommendations',
    prompt: `Write a list-based LinkedIn post that:
- Opens with context for why this matters
- Provides 3-5 numbered tips or insights
- Each point is actionable and specific
- Relates to agency pain points and priorities
- Includes mini-statistics within tips
- Easy to scan and share
- Ends with "Which resonates with you?" or similar
- Clear, helpful tone
- 200-250 words`
  },
  'contrarian': {
    name: 'Contrarian Take',
    description: 'Challenges common assumptions with fresh perspective',
    prompt: `Write a contrarian LinkedIn post that:
- Starts by challenging a common belief or approach
- Uses "Everyone says X, but..." or "Unpopular opinion:" format
- Backs up the contrarian view with data
- Shows alternative perspective on agency challenges
- Remains respectful and professional
- Sparks discussion and engagement
- Ends with "Change my mind" or "Agree or disagree?"
- Bold, confident tone
- 150-250 words`
  },
  'actionable': {
    name: 'Actionable How-To',
    description: 'Step-by-step guide showing how to do something specific',
    prompt: `Write an actionable how-to LinkedIn post that:
- Opens with the problem or goal ("Want to win more government contracts?")
- Provides 3-5 clear, numbered steps
- Each step is concrete and implementable
- Relates steps to agency pain points and opportunities
- Includes mini-tips or warnings within steps
- Uses action verbs (Start, Create, Build, Submit, etc.)
- Ends with encouragement to take action
- Helpful, empowering tone
- 200-300 words`
  },
  'observation': {
    name: 'Observation & Insight',
    description: "Share something interesting you've noticed",
    prompt: `Write an observation-based LinkedIn post that:
- Opens with "I've noticed something interesting..."
- Describes a trend, pattern, or phenomenon you've observed
- Provides 2-3 specific examples
- Explains why this matters for government contractors
- Relates to agency behaviors or market trends
- Connects to broader implications
- Ends with question or food for thought
- Observant, curious, insightful tone
- 200-250 words`
  },
  'x-vs-y': {
    name: 'X vs. Y Comparison',
    description: 'Compare two situations for interesting insights',
    prompt: `Write a comparison LinkedIn post that:
- Opens by setting up the comparison (X vs. Y)
- Uses side-by-side structure or clear sections
- Compares 3-4 key differences or similarities
- Provides unexpected insights from the comparison
- Relates to agency contracting or business strategies
- Uses specific examples for each side
- Ends with which is better or key lesson
- Analytical, balanced, insightful tone
- 250-300 words`
  },
  'listicle': {
    name: 'Listicle',
    description: 'Curated list of resources, tools, or recommendations',
    prompt: `Write a listicle LinkedIn post that:
- Opens with context for the list
- Provides 3-7 items in numbered format
- Each item has brief but specific description
- Items are genuinely valuable and relevant
- Mix of well-known and lesser-known items
- Ends with invitation to add to the list
- Helpful, generous tone
- 200-300 words`
  }
};

// Call the LLM with automatic provider fallback (Groq → Claude → OpenAI → Grok).
// Was Grok-only; a dead Grok key/credit returned 403/401 and broke the tool.
async function callGrokAPI(prompt: string, systemPrompt: string | null = null, maxTokens: number = 2000): Promise<string> {
  const { text } = await callLLM({
    system: systemPrompt || 'You are an expert government contracting LinkedIn content writer.',
    // A reply cut off at the token ceiling is a failed attempt (next provider), never shown or stored as complete.
    requireComplete: true,
    user: prompt,
    maxTokens,
    temperature: 0.7,
    job: 'drafting',
    tool: 'linkedin_post',
  });
  return text;
}

// Handle OPTIONS preflight request
export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders });
}

// Main POST handler
export async function POST(request: NextRequest) {
  // A content-quota slot reserved for this request and not yet settled (refunded on failure).
  let reservation: { email: string; r: ContentReservation } | null = null;
  try {
    // Auth BEFORE reading the body (Release Bay, 2026-12-06; Reviewer B on #3108):
    // 1. Verify header-based identity (signed Mindy session or Supabase Bearer JWT) without touching request.body.
    // 2. If no header identity is verified, reject immediately with 401 without reading the body unless viable
    //    signed-link query params (?token=<32hex>&ts=<fresh epoch>) are present; for that signed-link path, read
    //    the body through a bounded size+timeout reader and verify the claimed address before trusting anything.
    const headerIdentity = await getVerifiedIdentity(request);
    let rawBody: string | null;
    if (headerIdentity) {
      rawBody = await request.text().catch(() => '');
    } else {
      if (!hasViableSignedLinkParams(request)) {
        const res = identityFailureResponse({ status: 'anonymous' });
        for (const [k, v] of Object.entries(corsHeaders)) res.headers.set(k, v);
        return res;
      }
      rawBody = await readBoundedBodyText(request);
      if (rawBody === null) {
        const res = identityFailureResponse({ status: 'anonymous' });
        for (const [k, v] of Object.entries(corsHeaders)) res.headers.set(k, v);
        return res;
      }
    }

    let parsed: unknown = undefined;
    try { parsed = rawBody ? JSON.parse(rawBody) : undefined; } catch { parsed = undefined; }
    const bodyIsObject = !!parsed && typeof parsed === 'object' && !Array.isArray(parsed);
    // Same shape request.json() returned (any): fields are validated/sanitized below, as before.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const body = (bodyIsObject ? parsed : {}) as Record<string, any>;
    const {
      targetAgencies = [],
      numPosts: rawNumPosts = 3,
      geoBoost = true,
      templates = [],
      companyProfile = {},
      userEmail: claimedEmail = '',
      previousAngles: rawPreviousAngles = []
    } = body;

    // R1 (Reviewer A, 2026-12-05): who is generating comes ONLY from a verified session (signed Mindy session,
    // verified Supabase Bearer, or signed link). The body `userEmail` used to pick whose quota to spend and whose
    // library to write, and a request with no email fell back to an IP limit with no session at all, so the
    // content generator's "require sign-in" was enforced only in the browser. A claimed email is compared only.
    const normalizedClaim = typeof claimedEmail === 'string' && claimedEmail.trim() ? claimedEmail.trim().toLowerCase() : null;
    let userEmail: string;
    if (headerIdentity) {
      if (normalizedClaim && normalizedClaim !== headerIdentity.email) {
        const res = identityFailureResponse({ status: 'mismatch' });
        for (const [k, v] of Object.entries(corsHeaders)) res.headers.set(k, v);
        return res;
      }
      userEmail = headerIdentity.email;
    } else {
      // Preserves the repair-ledger anchor (`verifyClaimedIdentity`) for the bounded signed-link path.
      const identity = await verifyClaimedIdentity(request, normalizedClaim);
      if (identity.status !== 'verified') {
        const res = identityFailureResponse(identity);
        for (const [k, v] of Object.entries(corsHeaders)) res.headers.set(k, v);
        return res;
      }
      userEmail = identity.email;
    }
    if (!bodyIsObject) {
      return NextResponse.json({ success: false, error: 'Request body must be a JSON object' }, { status: 400, headers: corsHeaders });
    }

    // Q4 (Reviewer A follow-up on #3018): generation needs the Content Reaper grant on the VERIFIED account, the
    // same KV `contentgen:{email}` grant the AI graphics routes check (src/lib/content-reaper/ai-route-auth.ts).
    // Without it any signed-in Mindy account, Free included, could generate up to the content quota, because the
    // page's paywall runs only in the browser. A KV failure reads as "no access" (fails closed), before any quota
    // is spent or any model is called.
    if (!(await hasContentGeneratorAccess(userEmail))) {
      return NextResponse.json({
        success: false,
        entitlement_required: true,
        error: 'Content Reaper access is required. Sign in to Mindy with the email you bought Content Reaper with.',
      }, { status: 403, headers: corsHeaders });
    }

    // Sanitize previousAngles: cap at 50 entries, strings only
    const previousAngles: string[] = (Array.isArray(rawPreviousAngles) ? rawPreviousAngles : [])
      .filter((a: unknown) => typeof a === 'string' && a.length > 0)
      .slice(0, 50);

    // Cap numPosts at 30 max
    const numPosts = Math.min(Math.max(1, Number(rawNumPosts) || 3), 30);

    console.log(`[Content Reaper] Request for ${numPosts} posts, agencies:`, targetAgencies, `| ${previousAngles.length} previous angles`);

    // At least one LLM provider must be funded (Groq is primary; Grok is just the
    // last fallback). Don't hard-block on GROK_API_KEY alone anymore.
    if (!process.env.GROQ_API_KEY && !process.env.ANTHROPIC_API_KEY && !process.env.OPENAI_API_KEY && !GROK_API_KEY) {
      return NextResponse.json({
        success: false,
        error: 'Content generation service not configured'
      }, { status: 500, headers: corsHeaders });
    }

    if (targetAgencies.length === 0) {
      return NextResponse.json({
        success: false,
        error: 'Please select at least one target agency'
      }, { status: 400, headers: corsHeaders });
    }

    // The verified account's own content quota, RESERVED atomically after validation and before the model runs
    // (Reviewer A on #3054: a peek let parallel requests all pass). A failed or empty generation refunds the slot, so
    // only successful generations count and invalid / over-limit attempts never do.
    const rl = await reserveContentGeneration(userEmail);
    if (!rl.allowed) return rateLimitResponse(rl);
    reservation = { email: userEmail, r: rl };
    trackGeneration(userEmail);

    // Build company profile data
    const enhancedCompanyData = {
      companyName: companyProfile.companyName || '',
      userRole: companyProfile.userRole || '',
      coreServices: companyProfile.coreServices || '',
      differentiators: companyProfile.differentiators || '',
      certifications: companyProfile.certifications || '',
      contractVehicles: companyProfile.contractVehicles || '',
      pastPerformance: companyProfile.pastPerformance || '',
      naicsCodes: companyProfile.naicsCodes || []
    };

    // STEP 1: Get agency pain points
    console.log('[Step 1] Identifying agency pain points...');
    const agencyPainPoints: { agency: string; painPoints: string[]; categorized: ReturnType<typeof categorizePainPoints> }[] = [];

    for (const agencyName of targetAgencies) {
      const painPoints = getPainPointsForAgency(agencyName);
      agencyPainPoints.push({
        agency: agencyName,
        painPoints: painPoints,
        categorized: categorizePainPoints(painPoints)
      });
    }

    // Build company profile section for prompts
    const companyProfileSection = `
COMPANY PROFILE (Use this to personalize content):
${enhancedCompanyData.companyName ? `- Company: ${enhancedCompanyData.companyName}` : ''}
${enhancedCompanyData.userRole ? `- Author Role: ${enhancedCompanyData.userRole}` : ''}
${enhancedCompanyData.coreServices ? `- Core Services: ${enhancedCompanyData.coreServices}` : ''}
${enhancedCompanyData.differentiators ? `- Differentiators: ${enhancedCompanyData.differentiators}` : ''}
${enhancedCompanyData.certifications ? `- Certifications: ${enhancedCompanyData.certifications}` : ''}
${enhancedCompanyData.contractVehicles ? `- Contract Vehicles: ${enhancedCompanyData.contractVehicles}` : ''}
${enhancedCompanyData.pastPerformance ? `- Past Performance: ${enhancedCompanyData.pastPerformance}` : ''}
`.trim();

    // STEP 2: Generate content angles
    console.log('[Step 2] Generating content angles...');
    const step2Prompt = `You are a government contracting expert creating LinkedIn content for a SPECIFIC COMPANY.

${companyProfileSection}

AGENCY PAIN POINTS & PRIORITIES:
${agencyPainPoints.map(ap => `
${ap.agency}:
Pain Points:
${ap.painPoints.slice(0, 5).map(p => `- ${p}`).join('\n')}
`).join('\n---\n')}

${previousAngles.length > 0 ? `PREVIOUSLY GENERATED CONTENT — DO NOT REPEAT:
The user has already generated posts with these angles. You MUST create completely NEW and DIFFERENT angles:
${previousAngles.map(a => `- ${a}`).join('\n')}

Create fresh perspectives that cover DIFFERENT pain points, use DIFFERENT hooks, and take DIFFERENT approaches than the above.
` : ''}TASK: Create PERSONALIZED content angles that:
1. DIRECTLY connect the company's specific services to agency pain points
2. Highlight the company's differentiators
3. Reference certifications when addressing small business opportunities
4. Include relevant context from the pain points
5. Use authoritative language ("According to GAO...", "DoD reports...", etc.)
${geoBoost ? `6. Optimize for AI/search with clear questions and answers (GEO technique)` : ''}

Generate ${numPosts} distinct content angles. For each angle, provide:
- Main theme/hook
- Key pain point to address
- 2-3 relevant talking points
- How THIS SPECIFIC COMPANY'S capabilities solve this
- Suggested structure (question format, list format, story format, etc.)

Output as JSON array with this structure:
[
  {
    "angle": "theme description",
    "painPoint": "specific pain point",
    "talkingPoints": ["point 1", "point 2"],
    "solution": "how THIS COMPANY specifically helps",
    "structure": "suggested format"
  }
]`;

    // Scale max_tokens for angles based on post count (~200 tokens per angle)
    const anglesMaxTokens = Math.max(2000, numPosts * 250);
    console.log(`[Step 2] Using ${anglesMaxTokens} max_tokens for ${numPosts} angles`);

    const contentAnglesResponse = await callGrokAPI(step2Prompt, null, anglesMaxTokens);
    let angles: { angle: string; painPoint: string; talkingPoints: string[]; solution: string; structure: string }[];

    try {
      const jsonMatch = contentAnglesResponse.match(/\[[\s\S]*\]/);
      angles = JSON.parse(jsonMatch ? jsonMatch[0] : contentAnglesResponse);
    } catch {
      console.error('Failed to parse angles JSON, using fallback');
      console.error('Raw response length:', contentAnglesResponse.length);
      angles = [{
        angle: "Agency modernization challenges",
        painPoint: agencyPainPoints[0]?.painPoints[0] || "General agency pain point",
        talkingPoints: ["Referenced from agency data"],
        solution: "Our expertise addresses this need",
        structure: "list format"
      }];
    }

    console.log(`[Step 2] Got ${angles.length} angles for ${numPosts} requested posts`);

    // STEP 3: Write posts with templates (parallelized in batches)
    console.log('[Step 3] Writing posts with templates...');

    // Determine which templates to use
    let templatesToUse = templates.length > 0 ? templates : ['actionable', 'observation', 'x-vs-y', 'stat-heavy', 'question-based'];

    // Cycle templates if needed
    if (numPosts > templatesToUse.length) {
      const originalTemplates = [...templatesToUse];
      while (templatesToUse.length < numPosts) {
        templatesToUse.push(...originalTemplates);
      }
    }
    templatesToUse = templatesToUse.slice(0, numPosts);

    const postCount = Math.min(angles.length, numPosts);

    // Build all post generation tasks
    const generatePost = async (i: number) => {
      const angle = angles[i];
      const templateKey = templatesToUse[i] || 'question-based';
      const template = POST_TEMPLATES[templateKey] || POST_TEMPLATES['question-based'];

      const authorIdentity = enhancedCompanyData.companyName
        ? `${enhancedCompanyData.userRole || 'a leader'} at ${enhancedCompanyData.companyName}`
        : 'a government contractor';

      const step3Prompt = `Write a LinkedIn post as ${authorIdentity}.

${companyProfileSection}

CONTENT ANGLE:
Theme: ${angle.angle}
Pain Point: ${angle.painPoint}
Talking Points: ${angle.talkingPoints.join('; ')}
Solution: ${angle.solution}

TEMPLATE STYLE: ${template.name}
${template.prompt}

PERSONALIZATION REQUIREMENTS:
${enhancedCompanyData.companyName ? `- Write from the perspective of someone at ${enhancedCompanyData.companyName}` : ''}
${enhancedCompanyData.coreServices ? `- Reference the company's specific services: ${enhancedCompanyData.coreServices}` : ''}
${enhancedCompanyData.differentiators ? `- Weave in their differentiators naturally: ${enhancedCompanyData.differentiators}` : ''}
${enhancedCompanyData.certifications ? `- Mention relevant certifications when appropriate: ${enhancedCompanyData.certifications}` : ''}

ADDITIONAL REQUIREMENTS:
- Use a professional, conversational tone — like a real person writing on LinkedIn, not an AI
- Use line breaks for readability
- Start with a COMPELLING HOOK that captures attention
- The hook should be the FIRST LINE and must be engaging
${geoBoost && templateKey !== 'question-based' ? '- Optimize for AI search with clear structure' : ''}
- End with a clear call-to-action or engagement prompt
- DO NOT be generic - every post should feel personalized
- Include 3-5 relevant hashtags at the end

SOUND HUMAN — AVOID THESE AI PATTERNS:
- NEVER start with "In today's landscape/world/environment" or "In the ever-changing world of"
- NEVER use "Let's dive in", "Here's the thing", "Picture this", "Imagine this"
- NEVER use "It's worth noting", "Needless to say", "At the end of the day"
- NEVER use filler closers like "Let that sink in", "Read that again", "Full stop", "Period"
- AVOID buzzwords: seamless, leverage, utilize, robust, holistic, synergy, paradigm shift, game-changing, cutting-edge, groundbreaking
- LIMIT dashes (-- or —) to at most ONE per post. Use commas, colons, or periods instead
- Write like a human with REAL experience, vary sentence length, use contractions naturally

Output ONLY the post text, followed by hashtags on separate lines.`;

      const postContent = await callGrokAPI(step3Prompt, null);

      // Extract hashtags
      const hashtagMatch = postContent.match(/#[\w]+/g);
      const hashtags = hashtagMatch || [];
      const postText = humanizePost(postContent.replace(/#[\w]+/g, '').trim());

      return {
        angle: angle.angle,
        template: template.name,
        templateKey: templateKey,
        content: postText,
        hashtags: hashtags,
        painPointAddressed: angle.painPoint,
        talkingPoints: angle.talkingPoints
      };
    };

    // Generate posts in parallel batches of 5
    const BATCH_SIZE = 5;
    const posts: {
      angle: string;
      template: string;
      templateKey: string;
      content: string;
      hashtags: string[];
      painPointAddressed: string;
      talkingPoints: string[];
    }[] = [];

    for (let batchStart = 0; batchStart < postCount; batchStart += BATCH_SIZE) {
      const batchEnd = Math.min(batchStart + BATCH_SIZE, postCount);
      const batchIndices = Array.from({ length: batchEnd - batchStart }, (_, j) => batchStart + j);
      console.log(`[Step 3] Generating batch ${Math.floor(batchStart / BATCH_SIZE) + 1}: posts ${batchStart + 1}-${batchEnd}`);
      const batchResults = await Promise.all(batchIndices.map(i => generatePost(i)));
      posts.push(...batchResults);
    }

    console.log(`[Content Reaper] Generated ${posts.length} posts`);

    // Auto-persist generated posts to content_library (non-blocking)
    if (userEmail && posts.length > 0) {
      try {
        const { createClient } = await import('@supabase/supabase-js');
        const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
        const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
        if (supabaseUrl && supabaseKey) {
          const supabase = createClient(supabaseUrl, supabaseKey);
          const rows = posts.map((post) => ({
            user_email: userEmail.toLowerCase().trim(),
            title: post.template,
            content: post.content,
            post_type: 'linkedin',
            tags: post.hashtags,
            template_key: post.templateKey,
            angle: post.angle,
            pain_point: post.painPointAddressed,
            target_agencies: targetAgencies,
            created_at: new Date().toISOString(),
          }));
          supabase.from('content_library').insert(rows).then(({ error }) => {
            if (error) {
              console.warn('[Content Reaper] Full auto-save failed, trying basic columns:', error.message);
              const basicRows = posts.map((post) => ({
                user_email: userEmail.toLowerCase().trim(),
                title: post.template,
                content: post.content,
                post_type: 'linkedin',
                tags: post.hashtags,
                created_at: new Date().toISOString(),
              }));
              supabase.from('content_library').insert(basicRows).then(({ error: err2 }) => {
                if (err2) console.error('[Content Reaper] Basic auto-save also failed:', err2.message);
                else console.log(`[Content Reaper] Auto-saved ${basicRows.length} posts (basic columns) for ${userEmail}`);
              });
            } else {
              console.log(`[Content Reaper] Auto-saved ${rows.length} posts for ${userEmail}`);
            }
          });
        }
      } catch (saveErr) {
        console.error('[Content Reaper] Auto-save failed (non-fatal):', saveErr);
      }
    }

    // The reserved slot stays spent only when posts were produced; an empty batch is not a success and is refunded.
    // Then return the account's usage so the page can show it (Codex on #3054).
    if (posts.length === 0) { await refundContentGeneration(userEmail, rl); }
    reservation = null; // settled: the catch below must not refund it again
    const usage = await getContentUsage(userEmail);
    return NextResponse.json({
      success: true,
      posts: posts,
      usage: { used: usage.used, limit: usage.limit, remaining: usage.remaining },
      metadata: {
        targetAgencies: targetAgencies,
        geoOptimized: geoBoost,
        model: 'llm-fallback-chain',
        modelId: 'drafting'
      }
    }, { headers: corsHeaders });

  } catch (error) {
    console.error('[Content Reaper] Error:', error);
    // A generation that failed after reserving a slot gives it back: a failed attempt never counts.
    if (reservation) await refundContentGeneration(reservation.email, reservation.r);
    return NextResponse.json({
      success: false,
      error: error instanceof Error ? error.message : 'Failed to generate content'
    }, { status: 500, headers: corsHeaders });
  }
}
