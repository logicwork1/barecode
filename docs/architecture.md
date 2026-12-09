# Architecture

## One shared runtime

```text
barecode CLI ──────────────────────────────┐
                                          ├─ Rust loop → model adapter
Electron main ─ JSON lines ─ barecode-engine ┘      │
                           private worker          ├─ context.json
                                                  └─ one Bash tool
```

The desktop owns workspace selection, saved account state, model discovery and the user’s permission choices. The worker accepts configuration and approval/token replies on stdin and emits typed output on stdout. `--desktop-worker` is a private transport, not a second implementation. CLI and desktop both call the same Rust loop. A desktop reply is one worker invocation; a new user message starts another worker with the same conversation ID and working context.

## Rust design and trade-offs

| Module | Responsibility | Deliberate boundary |
| :--- | :--- | :--- |
| `main.rs` | Validate task settings, ask the adapter, run approved calls, publish results and meter. | It does not choose the task strategy or auto-compact. |
| `context.rs` | Load, validate and atomically replace the model working copy. | Edited model history does not rewrite UI history; invalid edits do not replace the last valid copy. |
| `runtime.rs` | Start Bash with an allowlisted environment, read bounded output, manage its process group. | A timeout is cleanup, not rollback or isolation. |
| `provider.rs` | Encode requests, consume complete responses, translate tool calls and usage. | Provider-specific fields do not become orchestration policy. Partial responses never execute tools. |
| `sessions.rs` | Private CLI metadata, per-session locks, rename/fork/delete. | Desktop has a separate session index; both use the same context format. |
| `trace.rs` | Save diagnostic attempts as private JSON records. | Trace failures do not steer or stop the model loop; traces are not inputs to it. |

Rust gives the engine explicit ownership of file descriptors and process state and a typed boundary for settings/events without relying on a language runtime in the app bundle. Unix process groups and advisory file locks are explicit OS dependencies, so the supported engine targets are macOS/Linux. The model adapters intentionally retain JSON values at the wire boundary to preserve provider fields. Parser choices and byte/turn/time limits protect the host against runaway workloads; they do not grant or contain filesystem access. The runtime's control decisions sit at the point of execution, not in a prompt rule or model-generated permission.

## Sessions and diagnostics

A session is a stable ID with one workspace and context. Desktop chat history and CLI session metadata are separate stores. Starting an empty conversation creates metadata first; the context is created by its first submitted task. Fork copies the latest saved context before publishing the new ID. It does not rewind an arbitrary turn, create a Git worktree, or duplicate the source request traces. Removing an individual conversation removes its local context and traces, not workspace files or other forks.

Desktop model traffic is recorded under the conversation's `trace/` subdirectory, grouped by submitted user message then turn and attempt. The inspector shows the payload as sent (including messages/input, tools, instructions, and request parameters), status and timing, the decoded successful response and its usage, and recorded SSE events. Requests made before this feature cannot be reconstructed. Authorization headers and raw HTTP error bodies are not stored, but prompts and outputs can still contain sensitive project data. CLI does not record these desktop traces.

## Live execution and run review

The model adapter emits visible text deltas as soon as it parses them, and only publishes a tool round after receiving a complete validated response. Text deltas are not independent history messages. The desktop batches rendering, shows the run phase, and replaces the live text with the canonical final content. Gateway JSON replies still work without incremental output.

For **This run**, the desktop reads a bounded Git-eligible snapshot before authorizing the first command, then compares it with a second snapshot after the worker exits. It uses temporary files only for text diff calculation, not the workspace index or Git object database. The result measures changes during the run, including any concurrent edits; it does not infer authorship or undo changes. Large files, unsupported types, and bounded previews can result in incomplete coverage. Per-run review patches are local under the conversation directory, separate from model context.

## Context edit protocol

A task starts with `{"messages":[{"role":"user","content":"…"}]}`. The system prompt, sent separately, names the per-task file. It is private (`0600`) and initially contains only user input. A model can open it using Bash, remove completed rounds, rewrite prior messages, or keep only relevant notes. When a Bash round finishes, the engine reads the file, validates supported roles and tool-call/result pairing, then appends the **new round** and atomically publishes the result. Invalid edits are reported; the last valid working transcript is retained. There is no auto-compaction. Context files are bounded to 4 MiB and 1,800 messages.

- CLI: `$XDG_STATE_HOME/barecode/sessions/<id>/context.json`, falling back to `~/.local/state/…`; `--context-path` accepts a new file path.
- Desktop on macOS: `~/Library/Application Support/Barecode/contexts/<task-id>/context.json`. Local task history and the model’s context are separate. Clearing desktop task history does not delete those files. The files are inspectable. Selecting a past conversation and sending a follow-up resumes the same file with a new user message; choose **New task** to start a separate session. For older records without a context file, the engine seeds one from the saved chat messages.
- For native OpenAI Responses, provider-specific encrypted reasoning stays in Rust memory while its matching assistant round remains unchanged. Edits or removals do not resurrect the original round. No credentials are written to the context by Barecode; task/tool content may itself contain sensitive data.

## Execution and observation

One structured Bash tool, bounded stdout/stderr, 1–120 second per-call timeouts, no interactive stdin. The OS process group is interrupted on stop/timeout; deliberately detached processes are outside this cleanup. The first-party OpenAI provider uses the system network configuration. The compatible Chat Completions provider uses its configured endpoint directly. Redirects are disabled.

Provider usage enters the meter, not task instructions. Barecode does not prescribe steps by observing token use. Unavailable usage is not treated as a provider-reported measurement. See [Security](../SECURITY.md) for trust boundaries.
