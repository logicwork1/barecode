# Barecode / Codex local paired pilot

This is a **functional comparison**, not FreeHand's published benchmark. It runs two small JavaScript repair tasks with both harnesses. Each receives the same prompt and starting file in a fresh temporary Git repository. An independent test script is written after each agent exits; it checks the actual edited file. A task passes only if the run completes and all assertions pass.

## Run

On macOS, install Codex, sign in to both apps with ChatGPT, and install the desktop's npm dependencies. Choose a model enabled for both harnesses. This consumes ChatGPT plan usage. The runner closes an idle installed Barecode window while the bridge uses its own encrypted login and reopens it afterwards; it refuses to interrupt an active task. The bridge does not export account credentials.

```sh
cargo build --locked -p barecode --features bench-sandbox
python3 -B bench/pilot.py \
  --engine target/debug/barecode --model gpt-6.2-sol --timeout 100 \
  --out /tmp/barecode-pilot-results.json
```

Both model calls request medium reasoning effort. The harness transports differ: Codex uses its native ChatGPT backend; Barecode uses OpenAI Responses. Codex uses `workspace-write`; the opt-in macOS Barecode build runs Bash under a Seatbelt profile that denies network and reads of the user's home directory, and confines regular-file writes to the temp task directory. This is a limited benchmark profile, not a sandbox shipped in Barecode or a substitute for a disposable VM. Token counts are as reported by the provider; they include different harness prompts and may have different cache behavior. Wall time includes startup, API latency, and tool execution, not hidden grading.
