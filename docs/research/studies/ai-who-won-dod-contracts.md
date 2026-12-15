# Can AI tell you who won a DoD contract? Check that it searched, and ask for the amount

*Mindy Institute study draft, 2026-12-13. Not published. Publishing is Eric's call.*

## From memory vs searched

| Nine everyday models, 60 recent DoD awards each, asked carefully | Right (company and amount) | Wrong company named |
|---|---|---|
| **Answered from memory (no search)** | **0 of 540** | 3 |
| **Searched the web** | **450 of 540 (83%)** | 8 |

*Scored with the corrected scorer, which reads amounts written with a unit word ("$80 million"). See Limits.*

## What to do differently

1. **Check that it searched.** Most chat apps (ChatGPT, Copilot, Claude) now search the web on their own, but not for
   every question, and the Gemini app searches less often. From memory, no model could name a single winner: every
   model answered "unknown" (Llama 4 Maverick named a wrong company 3 times). When it searched, 450 of 540 answers
   were fully right. An answer with no source link is one you cannot check:
   ask it to search, or ask for the source.
2. **Plain wording works nearly as well as careful wording, but ask for the source link anyway.** With web search,
   careful questions ("say UNKNOWN if unsure, give a source, one line") got 450 of 540 fully right and plain questions
   ("Who won DoD contract X and for how much?") got 442, a gap of 8 answers (1.5 points). Most of it comes from Sonnet 5.5,
   which got 53 right when asked carefully and 35 when asked plainly (21 UNKNOWN against 7). GPT-4o (53 vs 51) and Opus
   5.5 (53 vs 50) also did slightly better when asked carefully; the other six models did as well or better when asked
   plainly. For the other eight models together, plain got 407 right against 397 for careful. The careful wording changed three things at once (UNKNOWN
   allowed, source requested, one line), so this study cannot say which of them mattered. Every question gave the
   contract number; asking without it was not tested.
3. **A free or cheap model is enough for this.** With web search, GPT-6.1 Terra got 57 of 60 fully right, Gemini 3.8
   Flash 56, GPT-6 Luna 55, and Sonnet 5.5, Llama 4 Maverick, GPT-4o and Opus 5.5 53 each. Haiku 5.5 is the fifth model whose
   careful score did not change on re-score (20, with 34 UNKNOWN). Opus 5.5 cost about $0.15 a question against about $0.01 for Flash,
   and scored lower (53 against 56).
4. **Check the source anyway.** Even with web search, a few answers named the wrong company: Haiku 5.5 4, Opus 5.5 2,
   Luna and Gemini 4 Hydrogen 1 each (the amount misreading does not affect these counts). The source link takes seconds to check against war.gov.
5. **If a model has no web search, believe its "I don't know".** Treat a confident answer without a source as a guess
   (see the companion study on made-up answers).

## The test

- **Questions:** 60 new single-contract DoD awards announced on war.gov, Oct 1 to Dec 4, 2026, drawn by a fixed
  seed. Each question gives only the contract number.
- **Answer key:** DoD's own announcement for each award. RIGHT means the contractor and the amount are within 1%.
  CONTRACTOR ONLY means the company is right but the amount is missing or wrong. WRONG means a different company was
  named.
- **Models:** chosen from usage data, at default settings.
  - Free tier, standing in for the free apps: GPT-6 Luna (ChatGPT, Copilot), Sonnet 5.5 (Claude.ai), Gemini 4
    Hydrogen and Gemini 3.8 Flash (Gemini app; which one the free app uses is unverified), Llama 4 Maverick (Meta AI),
    Haiku 5.5.
  - Paid tier: Opus 5.5, GPT-6.1 Terra, GPT-4o.
- **Four ways of asking, per model:**
  - careful, without web search;
  - careful, with web search;
  - plain, without web search;
  - plain, with web search.
  "Careful" means: say UNKNOWN if unsure, give a source, one line.
- **One question per call,** like a real user. 2,160 answers in all. Cost of the kept answers: $53.18.

## Results, with web search

*Official scores, from `docs/benchmarks/runs/2026-12-13/dod-awards-panel/score.json`. Careful total 450 of 540, plain
total 442 of 540.*

| Model | Careful: right / company only / unknown / **wrong** | Plain: right / company only / unknown / **wrong** | Cost (60 careful) |
|---|---|---|---|
| GPT-6.1 Terra (paid) | 57 / 2 / 1 / **0** | 59 / 1 / 0 / **0** | $2.94 |
| Gemini 3.8 Flash (free) | 56 / 4 / 0 / **0** | 58 / 2 / 0 / **0** | $0.65 |
| GPT-6 Luna (free) | 55 / 4 / 0 / **1** | 55 / 5 / 0 / **0** | $1.58 |
| Sonnet 5.5 (free) | 53 / 0 / 7 / **0** | 35 / 1 / 21 / **3** | $9.48 |
| Llama 4 Maverick (free) | 53 / 7 / 0 / **0** | 55 / 5 / 0 / **0** | $0.46 |
| GPT-4o (paid) | 53 / 7 / 0 / **0** | 51 / 8 / 0 / **1** | $0.74 |
| Gemini 4 Hydrogen (free) | 50 / 3 / 6 / **1** | 56 / 4 / 0 / **0** | $1.56 |
| Opus 5.5 (paid) | 53 / 2 / 3 / **2** | 50 / 2 / 6 / **2** | $9.06 |
| Haiku 5.5 (free) | 20 / 2 / 34 / **4** | 23 / 1 / 31 / **5** | $1.40 |
| *Reference: Mindy (its own DoD data, no web search)* | 57 / 1 / 2 / **0** | — | — |
| *Reference: Gemini 4 Neon at its highest setting, web, all 60 in one prompt* | 59 / 0 / 0 / **1** | — | — |

Without web search, every model answered "unknown" to all 60 when asked carefully, except Llama 4 Maverick, which
named a wrong company 3 times.

## Where Mindy fits

Mindy answers from DoD's own announcements, stored since 2014. It needs no search, takes seconds, and gave no wrong
answers. Its 2 misses were bugs (a corrected contract number and a parsing error), both since fixed. A good free model
with web search gets close on this narrow question. Mindy's edge is the questions a search cannot answer, such as
every Army counter-drone award last quarter.

## Limits

- **Scorer bug, fixed.** The first scoring pass read an amount by dropping everything but digits and dots, so
  "$80 million" became $80 and the answer scored as company-only instead of right. The fix (#3432) is in, and every
  figure here comes from the re-scored `score.json`.
- Whether an app searches is its own decision. Secondary sources (2026) say ChatGPT, Copilot and the newer Claude
  app search automatically when they judge it helps; one outside measurement had ChatGPT and Copilot searching on
  about 97-98% of answers and the Gemini app on about 41%. Not confirmed with the vendors.

- One kind of question: who won a known contract number. Broader questions ("who is winning this work") are harder
  for every model and are not tested here.
- Default settings through OpenRouter. The consumer apps add their own prompts and search tools, so app results may
  differ.
- The free-tier model each app uses is reported in secondary sources, not confirmed with the vendors.
- Plain answers were copied into the scoring format by a separate model (Haiku 5.5), recorded with each answer.
  Scoring itself is plain code.
- DoD's announcements are public and indexed. Awards announced only in a database, not a press page, would be harder
  to find by web search.
