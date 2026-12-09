# Repo-local RSI / 仓库内自迭代

The repository carries the workflow, the next task, and the verification commands. A clone does **not** carry the previous machine’s chat history, provider login, credentials, or workspace grants. Treat [`rsi/NEXT.md`](../rsi/NEXT.md) as the cross-machine handoff, not a transcript.

## Start a round / 开始一轮

On macOS or Linux (including a cloud VM with an interactive terminal), use Git, Bash, stable Rust and `rustfmt`. From a new checkout:

```sh
git clone https://github.com/logicwork1/barecode.git
cd barecode
git switch -c rsi/my-round
bash rsi/verify.sh
```

1. Record `git rev-parse HEAD` and the version of the Barecode runner you will use. Read `rsi/NEXT.md`, agree on one goal, and capture the baseline checks before editing.
2. Open the checkout in Barecode Desktop on macOS, or use the CLI on macOS/Linux. Use a trusted installed runner, or the CLI built by the baseline check (`./target/debug/barecode --version`). Configure the provider on that machine; for CLI OpenAI, inject `OPENAI_API_KEY` from the environment or a secret manager. See the [CLI quickstart](../README.md#quickstart) for other providers. Do not pass credentials in the task prompt or commit them.
3. Start a task with a brief like the one below. Review each command. A workspace is not a sandbox: on a cloud host, prefer a disposable environment without production credentials or repository write tokens. Model-driven edits are an interactive step, not an unattended CI job.

```text
Read docs/rsi.md and rsi/NEXT.md. Report the baseline commit, runner version,
and available checks. Work on the next round's agreed goal only. Keep the
change reviewable and add a focused regression test. Run the applicable
checks and update rsi/NEXT.md with sanitized results and the next goal.
Report what was not tested. Do not commit, push, tag, publish, or install.
```

## Verify and hand off / 验证与交接

| Environment | Command | Covers |
| --- | --- | --- |
| macOS or Linux | `bash rsi/verify.sh` | Rust format, locked workspace tests, and CLI build |
| macOS with Node.js 22.12+ and a graphical session | `bash rsi/verify.sh --desktop` | All of the above, plus locked desktop dependencies and Electron tests |

Run the same applicable checks after editing. A Linux result is not evidence for macOS application or installer behavior. Review `git status --short` and `git diff` (including any new files separately), then update `rsi/NEXT.md`. Only a human-approved commit and push make the next task and code available to another machine. Never store `.env` files, tokens, local profiles, raw model traces, or private transcripts in the handoff.

After review, a maintainer can choose a verified successor as the runner for the next round: test a freshly built CLI by explicit path, or follow the separate [release](../CONTRIBUTING.md#release-versions) and [macOS upgrade](upgrade.md) instructions. Neither verification command installs Barecode, pushes changes, or creates a release.
