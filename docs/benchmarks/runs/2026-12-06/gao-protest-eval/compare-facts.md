# GAO protest outcome test — facts

Each model reads the filing-time facts and the protester's arguments (GAO's ruling and reasoning removed) and predicts the ruling. Source: fc0791030c6b of the public GAO dataset.

Cases: 300. Sustained share in this sample: 33.3%. Always answering the most common outcome scores 33.3%.

| Model | Sustain ranking (AUC, 0.5 = chance) | Brier skill (0 = base rate) | Outcome accuracy | Macro F1 | Answered | Cost | p50 |
|---|---|---|---|---|---|---|---|
| openai/gpt-6.1-terra (low) | 0.896 (0.86–0.93) | 0.446 | 62.3% (57%–67%) | 0.62 | 300/300 | $0.594 | 3.1s |
| anthropic/claude-haiku-5.5 (medium) | 0.761 (0.70–0.82) | 0.181 | 49.7% (44%–55%) | 0.48 | 299/300 | $0.140 | 3.5s |
| openai/gpt-6-luna (xhigh) | 0.759 (0.70–0.82) | 0.067 | 51.7% (46%–57%) | 0.49 | 296/300 | $0.528 | 18.5s |
| meta/muse-glimmer-30b (high) | 0.741 (0.68–0.80) | 0.097 | 46.3% (41%–52%) | 0.44 | 293/300 | $0.606 | 18.1s |
| xiaomi/mimo-v2.6-flash | 0.698 (0.63–0.76) | 0.086 | 44.0% (39%–50%) | 0.39 | 294/300 | $0.130 | 4.4s |
| baseline/groq-llama-3.3-70b | 0.593 (0.53–0.65) | -0.458 | 42.7% (37%–48%) | 0.38 | 299/300 | $0.223 | 0.5s |
| baseline/openai-gpt-4o-mini | 0.572 (0.52–0.63) | -0.487 | 36.7% (31%–42%) | 0.28 | 300/300 | $0.061 | 1.0s |
| baseline/groq-llama-3.1-8b | 0.531 (0.47–0.59) | -0.728 | 34.0% (29%–39%) | 0.19 | 300/300 | $0.019 | 0.4s |

Intervals are seeded bootstrap 95% ranges over cases. Two models whose ranges overlap are not shown apart by this sample. Prices are from the model list (each entry's price_source), not a bill.
