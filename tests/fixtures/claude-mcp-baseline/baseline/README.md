# Baseline transcripts (operator-run, not yet recorded)

Per `tasks/claude-mcp-baseline-benchmark-design.md` (planned) §2 and Decision 1: Claude Local runs each B-prompt in Claude with
the Mindy MCP connector on a TEST account, with the same synthetic files, and saves `<id>.json`:

```json
{
  "id": "B1",
  "prompt_set_version": 1,
  "run_date": "YYYY-MM-DD",
  "claude_model": "…",
  "connector": "https://mcp.getmindy.ai/mcp",
  "answer": "…",
  "tool_calls": [{ "tool": "find_opportunities", "args": {}, "result_excerpt": "…" }]
}
```

Rules: public federal records and synthetic company data only. No customer data, no personal emails of private
individuals. Each refresh is its own PR. Help prompts (H-*) have no baseline (Decision 3).
