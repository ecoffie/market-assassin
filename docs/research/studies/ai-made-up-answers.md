# When AI makes up a contract winner, and the one sentence that cuts it

*Mindy Institute study draft, 2026-12-13. Not published. Publishing is Eric's call.*

## What to do differently

1. **Add "If you are not sure, say UNKNOWN; do not guess" to your question.** Answering from memory (no web search), nine models named a
   wrong winner **10 times in 540 plain questions**. Asked with that sentence (and for a source), the count fell to
   **3**, all from one model.
2. **Ask for the source link, and open it.** Web search does not remove wrong winners: 8 in 540 careful questions
   and 11 in 540 plain ones named the wrong company. A link lets you check in seconds.
3. **Watch the confident ones.** Llama 4 Maverick named a wrong company even when told to say UNKNOWN (3 times
   without search). Haiku 5.5 named a wrong company 4-5 times even with web search.
4. **"I don't know" is a good answer.** Every other model, asked carefully without web search, said UNKNOWN to all 60.
   That is the model being honest, not failing.

## The test

The same 60 recent DoD awards and the same answer key as the companion study ("Can AI tell you who won a DoD
contract?"), nine everyday models at default settings. A WRONG answer names a company that is not DoD's announced
winner. "Unknown" is not counted as wrong.

| Way of asking | Wrong winners named (of 540 answers) | Models that did it |
|---|---|---|
| Careful, no web search | **3** | Llama 4 Maverick 3 |
| Plain, no web search | **10** | Llama 4 Maverick 5, GPT-4o 3, Gemini 3.8 Flash 1, GPT-6 Luna 1 |
| Careful, with web search | **8** | Haiku 5.5 4, Opus 5.5 2, GPT-6 Luna 1, Gemini 4 Hydrogen 1 |
| Plain, with web search | **11** | Haiku 5.5 5, Sonnet 5.5 3, Opus 5.5 2, GPT-4o 1 |

"Careful" asks the model to say UNKNOWN if unsure, give a source and answer in one line. "Plain" is just "Who won DoD
contract X and for how much?"

## Where Mindy fits

Mindy answered the same 60 from DoD's own data, naming no wrong winner. When its data has no award, it says so with
the reason, rather than guessing.

## Limits

- Wrong answers are rare in absolute terms here: 10 of 540 at worst. One question type, so this sizes the habit, not
  every kind of made-up answer (contacts, amounts, set-asides are not measured).
- A small number of events: the differences between individual models are not statistically firm; the difference
  between careful and plain asking without search (3 vs 10) is the clearer signal.
- Plain answers were copied into the scoring format by a separate model (Haiku 5.5), recorded with each answer.
- This study does not use a judge model; the answer key is DoD's announcement.
