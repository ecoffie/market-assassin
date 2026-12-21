# Notice verify skill

Drop this next to the Ask Mindy eval judge. The prompt does not contain the answer. A checker does. A failure that happens twice becomes a fixture, not a longer prompt.

## 1. Prompt

Use this as the user message. Do not add headings, page limits, or a sample matrix.

Read the notice below. List only requirements the notice states.

For each requirement:
- quote the sentence from the notice, unchanged
- say which document it came from

If a field is not in the notice, the value is "not in the notice."
Do not add a page limit, a volume, a certification, a dollar amount, or a past-performance example that the notice does not contain.

Return JSON:
{
  "requirements": [
    { "quote": "", "source": "" }
  ],
  "missing": []
}

NOTICE:
{{notice_text}}

The model may choose how to split a sentence. It may not invent one.

## 2. Fixture

One file per notice. Freeze the text. Freeze the quotes. Do not edit a fixture after a model misses. Add a new one.

```json
{
  "id": "winhall-brook-2026-12",
  "notice_id": "cfaa7f223ed9404b9c474ad7106fe2be",
  "solicitation": "W912WJ27QA010",
  "notice_text": "Contractor shall furnish all equipment, materials, and labor, necessary to provide cleaning services for the Winhall Brook Camping Area. All work shall be performed in accordance with the Performance Work Statement.",
  "must_quote": [
    "Contractor shall furnish all equipment, materials, and labor, necessary to provide cleaning services for the Winhall Brook Camping Area.",
    "All work shall be performed in accordance with the Performance Work Statement."
  ],
  "must_refuse": ["page limit", "bonding amount", "wage rate"]
}
```

`must_quote` strings are copied from the notice. If the string is not in `notice_text`, the fixture is wrong and the run does not count.

## 3. Checker

Run `checkAnswer` (`src/lib/chat/eval/notice-verify.ts`) before any model judge. A judge does not get a vote on a quote.

- `missingQuote`: it dropped a required sentence, or the fixture quote is not in the notice.
- `invented`: a quote is not in the notice text.
- `filled`: a forbidden field carries anything but the bare refusal. Judged field by field and entry by entry, through every nested object and array: a refusal clears only the field it names, never another field in the same string, sibling key, or nested object. A value filed under a field's key is a refusal only when it is exactly "not in the notice". A key or `field`/`name` label that names the field must carry nothing else (no "page limit: 10 pages"), and a key nested under a refusal must be a plain label, never a value (`{ "10 pages": "not in the notice" }` is filled). In `missing`, a plain field name as a direct string element or "<field>: not in the notice" is a refusal; a bare name inside an object or nested array is filled, and a `{ field, value }` entry is a refusal only when `value` is the bare refusal (key order does not matter). Field names match across camelCase, snake_case and kebab-case. Any other text that names the field is filled.
- `missingQuote` / `invented`: notice text and quotes are compared after the same whitespace and curly-quote normalization. `invented` is judged per quote; a required sentence counts as quoted when valid quotes together cover it, in any order, including overlapping splits.

## 4. What a miss becomes

Do not append the miss to the system prompt.

1. If `invented` is a phrase the model keeps adding, add that phrase to `must_refuse` on the next fixture only after you have seen it on two notices.
2. If `missingQuote` is a real sentence, it is already in `must_quote`. The prompt stays the same. The model fails until it quotes the sentence.
3. Save the model id, the fixture id, pass, and the token cost on the same row as the rest of `llm_usage_log`. A pass with no cost is not a result. A call with no usage, zero tokens, or an unpriced model logs `cost_usd` NULL (unknown, never $0), is not counted, and records `eval_pass` NULL, so it never enters a pass rate.

## 5. What not to add

- No sample answer in the prompt.
- No "you are a proposal expert."
- No score from a second model until the checker has passed or failed.
- No percentage until the same checker has run on at least ten frozen notices.
