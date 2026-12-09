# Benchmarks

## Reference: FreeHand (not Barecode)

Source: Zezi Zeng et al., [*Freehand: The Bitter Lesson Comes to Agent Harnesses*](https://arxiv.org/abs/2612.02442), December 2026, **Table 2** (paper v1). The rows below copy its FreeHand and corresponding first-party results, not every comparison in the paper. Score is the mean official score (%), cost is normalized dollars per task, and time is normalized net agent runtime in minutes. All rows shown use high reasoning effort.

| Benchmark | Model | First-party harness | FreeHand score / cost / time | First-party score / cost / time |
| :--- | :--- | :--- | ---: | ---: |
| Terminal-Bench 4 | GPT-6-astra | Codex | 57.1% / $3.12 / 18.7 | 54.6% / $5.88 / 19.0 |
| Terminal-Bench 4 | Claude Opus 5.5 | Claude Code | 61.9% / $3.38 / 39.3 | 54.9% / $4.91 / 43.6 |
| Terminal-Bench 4 | Gemini 4 Carbon | Gemini CLI | 57.1% / $8.76 / 107.9 | 49.5% / $13.72 / 108.1 |
| Terminal-Bench Science | GPT-6-astra | Codex | 63.8% / $7.71 / 58.9 | 58.1% / $12.99 / 35.3 |
| Terminal-Bench Science | Claude Opus 5.5 | Claude Code | 55.2% / $8.16 / 129.7 | 54.3% / $12.86 / 132.9 |
| Agents’ Last Exam | GPT-6-astra | Codex | 67.5% / $1.92 / 14.3 | 63.6% / $4.45 / 13.4 |
| Agents’ Last Exam | Claude Opus 5.5 | Claude Code | 66.5% / $1.16 / 25.6 | 62.2% / $2.29 / 31.2 |
| OSWorld 2.1 | GPT-6-astra | Codex | 76.2% / $3.96 / 12.0 | 68.3% / $14.94 / 23.2 |
| OSWorld 2.1 | Claude Opus 5.5 | Claude Code | 80.1% / $2.09 / 15.5 | 74.9% / $7.49 / 28.2 |
| AutomationBench | GPT-6-astra | Codex | 49.5% / $0.56 / 2.0 | 44.8% / $0.89 / 2.2 |
| AutomationBench | Claude Opus 5.5 | Claude Code | 54.4% / $0.19 / 0.9 | 47.9% / $0.27 / 1.0 |

FreeHand’s mean runtime advantage is not a win on every row. Its results do not transfer to Barecode just because both use one shell and editable context. See the paper’s weaker-model comparison and discussion of runtime normalization for caveats.

## Barecode vs. Codex: local paired pilot

Run on **2026-12-09** on one Apple Silicon Mac. Barecode 0.5.0 and Codex CLI 0.168.0 both used `gpt-6.2-sol`, requested medium reasoning effort, and were signed in to the same ChatGPT account. Each saw the same task prompt and initial source in a fresh repository. A task passes if all hidden tests pass after the agent exits. There was one run per task per harness; wall time is end-to-end.

| Task | Harness | Score | Wall time | Input tokens | Cached input | Output tokens |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| Nearest-rank percentile | Barecode | Pass | 25.16 s | 3,643 | 0 | 826 |
| Nearest-rank percentile | Codex | Pass | 30.63 s | 142,456 | 113,664 | 636 |
| Compact integer ranges | Barecode | Pass | 28.26 s | 3,797 | 0 | 748 |
| Compact integer ranges | Codex | Pass | 27.59 s | 108,362 | 88,064 | 589 |

Both passed **2/2**. Barecode averaged **26.71 s**, Codex **29.11 s**. Mean provider-reported input was **3,720 vs. 125,409** tokens; subtracting reported cache hits gives **3,720 vs. 24,545**. This is not an equal backend/seed experiment: the product routes, system prompts, cache state and shell sandboxes differ. We did not measure dollar cost, and the two small tasks cannot establish a quality or speed advantage.

- [Raw measurements](../bench/results/2026-12-09-gpt-6.2-sol.json)
- [Reproduction instructions and scoring rules](../bench/README.md)

### Next evaluation

Use a pinned multi-file bug suite with hidden tests, multiple runs per task, randomized paired order, and matched execution limits. Record the precise model/provider, runner, request/turn budget, pricing date, timeout/error counts, run count and score dispersion. For a memory ablation, compare the same Barecode binary with model editing enabled vs. disabled before changing any other factor.
