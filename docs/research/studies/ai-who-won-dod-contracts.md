# Can AI tell you who won a DoD contract? Check that it searched, and ask for the amount

*Mindy Institute study draft, 2026-12-13. Not published. Publishing is Eric's call.*

## From memory vs searched

| Nine everyday models, 60 recent DoD awards each, asked carefully | Right (company and amount) | Wrong company named |
|---|---|---|
| **Answered from memory (no search)** | **0 of 540** | 3 |
| **Searched the web** | **437 of 540 (81%), pending re-score** | 8 |

*Pending re-score: the scorer misread amounts written with a unit word ("$80 million" scored as $80), so "Right" is
undercounted wherever a model wrote its amount that way. The "Wrong company" column and the memory row do not depend on
the amount, so they stand. See Limits.*

## What to do differently

1. **Check that it searched.** Most chat apps (ChatGPT, Copilot, Claude) now search the web on their own, but not for
   every question, and the Gemini app searches less often. From memory, no model could name a single winner: every
   model answered "unknown" (Llama 4 Maverick named a wrong company 3 times). When it searched, 437 of 540 answers
   were fully right as first scored (pending re-score, see above). An answer with no source link is one you cannot check:
   ask it to search, or ask for the source.
2. **Give the contract number and ask for three things: the winner, the amount and the source link.** Pending
   re-score. As first scored, plain questions ("Who won DoD contract X and for how much?") got fewer fully right than
   careful ones, but most of that gap came from the scorer misreading amounts written as "$22.8 million", so the size of
   the gap is not known. Sonnet 5.5 also answered UNKNOWN more often when asked plainly, which the scorer does not
   affect.
3. **A free or cheap model is enough for this.** With web search, GPT-6.1 Terra got 57 of 60 fully right, GPT-6 Luna
   55, Sonnet 5.5 and Llama 4 Maverick 53 (these five rows do not change on re-score). Gemini 3.8 Flash, GPT-4o and Opus
   5.5 are pending re-score (first scored 55, 52 and 44). Opus 5.5 cost about $0.15 a question against about $0.01 for
   Flash, so the cost gap stands; whether it also scored lower is pending.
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

*Pending re-score, as first scored: every "Plain" cell, and the "Careful" cells of Gemini 3.8 Flash, Gemini 4 Hydrogen,
GPT-4o and Opus 5.5. The other careful rows, and every "wrong" and "unknown" count, are unaffected.*

| Model | Careful: right / company only / unknown / **wrong** | Plain: right / company only / unknown / **wrong** | Cost (60 careful) |
|---|---|---|---|
| GPT-6.1 Terra (paid) | 57 / 2 / 1 / **0** | 49 / 11 / 0 / **0** | $2.94 |
| Gemini 3.8 Flash (free) | 55 / 5 / 0 / **0** | 54 / 6 / 0 / **0** | $0.65 |
| GPT-6 Luna (free) | 55 / 4 / 0 / **1** | 42 / 18 / 0 / **0** | $1.58 |
| Sonnet 5.5 (free) | 53 / 0 / 7 / **0** | 19 / 17 / 21 / **3** | $9.48 |
| Llama 4 Maverick (free) | 53 / 7 / 0 / **0** | 45 / 15 / 0 / **0** | $0.46 |
| GPT-4o (paid) | 52 / 8 / 0 / **0** | 33 / 26 / 0 / **1** | $0.74 |
| Gemini 4 Hydrogen (free) | 48 / 5 / 6 / **1** | 53 / 7 / 0 / **0** | $1.56 |
| Opus 5.5 (paid) | 44 / 11 / 3 / **2** | 33 / 19 / 6 / **2** | $9.06 |
| Haiku 5.5 (free) | 20 / 2 / 34 / **4** | 15 / 9 / 31 / **5** | $1.40 |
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

- **Scorer bug, pending re-score.** The first scoring pass read an amount by dropping everything but digits and dots, so
  "$80 million" became $80 and the answer scored as company-only instead of right. It affects answers that use a unit
  word ("$22.8M", "$80 million"), which is most plain answers and some careful ones. The fix is being made separately
  (#3432 holds the answers and the scores). Until the re-score lands, treat every figure marked pending as a lower
  bound on "fully right".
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
