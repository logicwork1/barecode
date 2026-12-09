# Barecode Desktop

A local coding workbench with project navigation, task transcripts, and an on-demand review panel. Open a folder to start a task. The workbench starts in Light mode by default. Choose Light or Dark under **Settings → General → Color theme**; the choice is saved locally.

## Run it

Requires Node.js 22.12+ and a stable Rust toolchain to build. The installed app carries its own Rust engine and has no Python dependency. Install dependencies from this directory and start Electron:

```sh
npm ci
npm start
```

On macOS, `npm run package:mac` builds and installs `/Applications/Barecode.app` from the installed Electron binary. It updates the same application in place and does not create versioned copies. Quit Barecode before updating. It is an ad-hoc signed **local build**, not a notarized distributable. Use `CARGO` to override the Cargo executable when building.

1. Open a local repository using **Workspaces → +**.
2. Open **Settings** (gear). Under **Providers & models**, choose **ChatGPT** (default), **OpenAI API**, or **Compatible gateway**, then save the connection. The task composer loads the provider’s model list; choose a model from the searchable dropdown next to Run. Under **Accounts → Continue with ChatGPT**, authorize Barecode in your browser to use an eligible ChatGPT plan. The plan and API-key routes both use OpenAI Responses; a compatible gateway uses Chat Completions. Keys can be entered for this window or supplied with `OPENAI_API_KEY` (OpenAI API) / `BARECODE_API_KEY` (compatible gateway).
3. Enter a task and press **Enter** (or click **Run**). Use **Shift + Enter** for a new line. In **Ask every time** mode, use **Review** to allow or deny each command. Select **Full access** in the task composer to run without approval prompts after a confirmation. It applies to the current workspace and resets when switching folders or closing the window. Both modes run on the host as your user; neither is a sandbox. **Stop** interrupts the current run without undoing edits.
4. Choose a conversation in the sidebar to continue it. Use **New conversation** or **…** to create, rename, fork, or delete a local conversation. Fork copies its current context, not the code or earlier traces.
5. Watch streamed text, Markdown and code blocks in the transcript. The task status distinguishes requesting the model, writing a reply, waiting for approval, running a command, preparing review and stopping. Gateways that return a single JSON response still show the completed response.
6. Inspect command output in **Shell**. Under **Changes**, **This run** shows changes relative to the working tree before the first tool ran; **Working tree** shows the current Git diff. This run excludes prior changes, not concurrent edits by other processes. The snapshot is bounded and may omit large files and unsupported file types; omissions are shown. It does not write to the Git index. **Trace** shows model bodies and events by message, turn, and attempt. Traces are local and can contain prompts, source material, and command output. Credential headers and raw HTTP error bodies are not recorded.

The API receives the task, workspace path and tool output. Run only against an endpoint you trust. The desktop renderer is isolated, but **commands run as your user on the host**, not in a filesystem sandbox. A chosen folder is a starting directory; it does not isolate a command from other files. Provider selection, model ID, compatible API base, recent folders, and up to 60 recent task records are saved locally. Task records include commands and tool output; clear them from Settings → General. Typed API keys are not saved. Barecode stores its own ChatGPT authorization using OS-backed encryption when available (otherwise memory only). It does not import FreeHand or Codex credentials, and plan tokens are never sent to a custom gateway. GPT model entitlement depends on the account and OpenAI's current availability.

## Verify

```sh
npm test
# Also save workbench and settings screenshots from the test fixture:
BARECODE_PREVIEW="$PWD/workbench-preview.png" BARECODE_SETTINGS_PREVIEW="$PWD/settings-preview.png" npm test
```

The UI test uses actual Electron, a temporary Git repository and a loopback mock model. It verifies workspace and conversation restoration, command approval and cancellation, early streamed text, safe Markdown rendering, and a run diff that excludes pre-existing modifications. It does not call a real provider.

The ChatGPT authorization and Responses adapter are covered by mock protocol tests, not a real account sign-in.
