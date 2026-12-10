# Barecode

**The model decides. The harness executes.**

English · [简体中文](README.zh-CN.md)

Barecode explores the end state of a coding harness: **the model owns the decisions about the task and its memory**. The operator sets the permissions. The harness keeps the loop running, executes authorized commands, and reports what happened. The Rust engine is shared by the CLI and Electron desktop.

## Self-evolution: recursive self-improvement (RSI)

Barecode is being developed with Barecode. A running version works on its own repository: it inspects the harness, proposes or implements changes, and runs the tests. Maintainers review the changes and decide what to release. The loop closes when the verified successor is used for the next round on the same repository. This improves the **harness code**, not model weights, and does not automatically replace the running app or publish a release.

The [repo-local RSI workflow](docs/rsi.md) and [next-round handoff](rsi/NEXT.md) travel with the source. Use `bash rsi/verify.sh` on macOS or Linux; add `--desktop` on macOS to verify Electron as well.

Each verified iteration gets a Git tag and a [GitHub Release](https://github.com/logicwork1/barecode/releases) with notes. For macOS, see [Install and reopen](docs/upgrade.md) and [Version handoff](docs/handoff.md).

**Find your version:** Desktop → Settings (sidebar footer) or macOS → Barecode → About Barecode; CLI → `barecode --version`. Desktop and engine share one release number, tracked by [GitHub `vX.Y.Z` tags](https://github.com/logicwork1/barecode/tags).

## Architecture vision

Barecode’s architecture draws on the [FreeHand paper](https://arxiv.org/abs/2612.02442): give the model one shell, control over its own context, and a meter, rather than prescribe a workflow.

| Plane | The model decides | The harness provides |
| :--- | :--- | :--- |
| **Control** | How to investigate, what to try, how to verify it, and when to stop. | A ReAct loop: request → tool calls → results → next request. A reply without tool calls ends the run. |
| **Execution** | How to use the shell: which commands to compose and how long they should run. | Exactly one tool, `bash(command, timeout_s?)`, plus exit status, output, and a usage meter. |
| **Memory** | What to store, how to organize it, what to read back, and when and how to compact it. | An editable working context. No automatic summarizer or compaction policy. |

The [short system prompt](crates/barecode/src/prompt.md) tells the model where it is, how Bash works, and how to find its context. It does not prescribe a workflow. The same Bash tool that edits code can also write notes, reorganize the transcript, or replace old turns with a summary the model wrote itself.

**What ships today:** The engine creates a private `context.json` for each task. The model can rewrite it directly through Bash. On the next request, the engine uses the valid edit and appends the just-completed tool round. The engine still handles file placement, validation, and writes; the model controls what the working context contains. Desktop run history is separate and is not rewritten by context edits. See [Architecture](docs/architecture.md) for the edit protocol and file locations.

## Rust engine

```text
Terminal CLI ───────────────┐
                            ├─ ReAct loop ─── Model adapter (Responses / Chat Completions)
Electron ── JSON Lines ────┘       │
                                   ├─ Context file: validate, reload, append, replace atomically
                                   └─ Runtime: approval → Bash process group → bounded result
```

- **Control:** the loop advances only on model output. It distinguishes a final answer from a tool-call round, validates call/result pairing, and reports usage; it does not plan, retry the task, or choose memory to compress.
- **Memory and sessions:** an editable `context.json` is the working copy, separate from the append-only interaction history shown in the desktop. A follow-up loads the same file. A fork snapshots the current context to a new session ID; it does not fork the repository or carry over model-request traces.
- **Execution:** commands run in a separate process group so stop and timeout can clean up ordinary descendants. The engine strips provider credentials from the shell environment and bounds output. The approval policy belongs to the caller; neither Rust nor a working directory is a sandbox.
- **Adapters and observability:** provider-specific wire formats stay behind a common turn interface. The desktop Trace panel shows the actual request body, successful response body, usage, timing, and received SSE events for each attempt; authorization headers and raw HTTP error bodies are not recorded.

**Why Rust:** ownership and typed I/O make process, file and protocol lifetimes easier to enforce across cancellation and partial failures. Native deployment gives both clients a shared executable without a Python runtime. The aim is predictable behavior and a clear trust boundary, not a claim that Rust makes model inference faster. See [Architecture](docs/architecture.md) for implementation details and trade-offs.

> **Host execution, not a sandbox.** Commands run as your OS user, can reach outside the selected folder, and may access the network. The default asks for each command. Full access removes approvals; it does not elevate OS privileges. Use an isolated environment for untrusted code. See [Security](SECURITY.md).

## Quickstart

**Desktop (macOS).** Install [stable Rust](https://rustup.rs/) and Node.js 22.12 or later. From the source directory:

```sh
cd desktop
npm ci
npm start
# Or install/update the local application:
npm run package:mac
```

Open a workspace. Under **Settings → Accounts**, connect an eligible ChatGPT account, or configure an OpenAI API key or a Chat Completions gateway under **Providers & models**. Pick a model from the composer’s dropdown, then run a task. See the [desktop guide](desktop/README.md) for packaging, credentials and permissions.

For staged macOS upgrades, Settings → General shows the last recorded upgrade or rollback.

**Desktop upgrades keep your connection.** Quit Barecode before replacing the app, then launch normally with the same local profile. Your ChatGPT sign-in, provider, model, gateway endpoint, and securely saved API keys do not need to be entered again. A separate profile needs its own configuration; an expired or revoked sign-in may need reconnecting.

**CLI (macOS/Linux).** Install from source, then set `OPENAI_API_KEY` in your environment:

```sh
cargo install --path crates/barecode --locked
barecode --cwd /path/to/repo --model YOUR_MODEL 'Fix the failing test'
```

For a compatible gateway, use `--provider compatible --api-base https://your-gateway.example/v1` and, if required, `BARECODE_API_KEY`. ChatGPT subscription sign-in is currently desktop-only. Prompts and transcripts support Unicode text.

## Sessions

In the desktop sidebar, use **New conversation** or the **…** menu to rename, fork, and delete a conversation. Select it and send a follow-up to continue. Replies stream while the model is responding. Open **Review → Changes → This run** to separate new changes from pre-existing workspace changes, or **Review → Trace** to inspect model calls.

```sh
barecode sessions new --cwd /path/to/repo --name 'Investigate tests'
barecode sessions list
barecode --session SESSION_ID --model YOUR_MODEL 'Continue the investigation'
barecode sessions rename SESSION_ID 'New name'
barecode sessions fork SESSION_ID
barecode sessions delete SESSION_ID
```

CLI and desktop share the engine and context format, not the session index. A conversation fork stays in the same workspace; deleting a session never deletes repository files.

## Benchmarks

**Local pilot:** Barecode and Codex each passed **2/2** small JavaScript fixes on the same Mac, on `gpt-6.2-sol` with medium reasoning effort. Mean wall time was **26.71 s vs. 29.11 s**, and provider-reported input was **3,720 vs. 125,409 tokens** per task (including cached input). This is a small paired pilot, not a general performance claim. See [per-task results and limitations](docs/benchmarks.md#barecode-vs-codex-local-paired-pilot).

**FreeHand paper reference:** The following are reference results from Table 2 of the [FreeHand paper](https://arxiv.org/abs/2612.02442). They compare **FreeHand**, not Barecode, against first-party harnesses on GPT-6-astra at high reasoning effort.

| Benchmark | FreeHand score · cost/task | Codex score · cost/task |
| :--- | ---: | ---: |
| Terminal-Bench 4 | 57.1% · $3.12 | 54.6% · $5.88 |
| Terminal-Bench Science | 63.8% · $7.71 | 58.1% · $12.99 |
| Agents’ Last Exam | 67.5% · $1.92 | 63.6% · $4.45 |
| OSWorld 2.1 | 76.2% · $3.96 | 68.3% · $14.94 |
| AutomationBench | 49.5% · $0.56 | 44.8% · $0.89 |

The paper also finds that first-party harnesses win in some lower-tier model settings. The full reference table, runtime units, and what a Barecode evaluation must report are in [Benchmarks](docs/benchmarks.md). Integration tests verify behavior; they are not benchmark scores.

## Project layout

```text
crates/barecode/         Rust engine, CLI and integration tests
  src/main.rs           ReAct loop and CLI / desktop transport
  src/context.rs        Editable context file
  src/runtime.rs        Bash process runtime
  src/provider.rs       OpenAI Responses and compatible model adapters
  src/sessions.rs       Local CLI session lifecycle
  src/trace.rs          On-disk model request/response traces
  src/prompt.md         Model-facing system prompt
desktop/                Electron client, account flows and macOS installer
docs/                   Architecture and benchmark methodology
```

```sh
cargo test --workspace --locked
cd desktop && npm ci && npm test
```

See [Contributing](CONTRIBUTING.md) and [Security](SECURITY.md). Barecode is MIT-licensed and inspired by [Microsoft FreeHand](https://github.com/microsoft/FreeHand).
