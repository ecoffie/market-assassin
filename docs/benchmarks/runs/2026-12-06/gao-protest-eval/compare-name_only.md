# GAO protest outcome test — name_only

MEMORY CHECK. Each model sees only the case name, file number and date. A model with no memory of the decision should score near chance (AUC 0.5). A clearly higher score means it remembers published decisions, so its facts score may measure memory, not judgment.

Cases: 300. Sustained share in this sample: 33.3%. Always answering the most common outcome scores 33.3%.

| Model | Sustain ranking (AUC, 0.5 = chance) | Brier skill (0 = base rate) | Outcome accuracy | Macro F1 | Answered | Cost | p50 |
|---|---|---|---|---|---|---|---|
| openai/gpt-6.1-terra (low) | 0.631 (0.56–0.70) | -0.067 | 40.7% (35%–46%) | 0.32 | 300/300 | $0.347 | 3.6s |
| xiaomi/mimo-v2.6-flash | 0.609 (0.54–0.68) | 0.041 | 37.0% (32%–43%) | 0.26 | 295/300 | $0.103 | 6.2s |
| baseline/groq-llama-3.3-70b | 0.581 (0.51–0.65) | -0.271 | 37.7% (32%–43%) | 0.34 | 300/300 | $0.054 | 0.4s |
| meta/muse-glimmer-30b (high) | 0.561 (0.49–0.63) | -0.071 | 35.3% (30%–40%) | 0.23 | 295/300 | $0.338 | 14.4s |
| anthropic/claude-haiku-5.5 (medium) | 0.529 (0.46–0.60) | -0.113 | 34.0% (28%–39%) | 0.20 | 300/300 | $0.060 | 2.7s |
| baseline/openai-gpt-4o-mini | 0.518 (0.46–0.57) | -0.009 | 35.0% (29%–41%) | 0.22 | 300/300 | $0.017 | 1.0s |
| baseline/groq-llama-3.1-8b | 0.515 (0.50–0.53) | -0.959 | 33.0% (28%–38%) | 0.17 | 300/300 | $0.005 | 0.3s |
| openai/gpt-6-luna (xhigh) | 0.472 (0.41–0.54) | -0.261 | 33.7% (29%–39%) | 0.20 | 298/300 | $0.437 | 18.7s |

Intervals are seeded bootstrap 95% ranges over cases. Two models whose ranges overlap are not shown apart by this sample. Prices are from the model list (each entry's price_source), not a bill.
