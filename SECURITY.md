# Security

Barecode executes Bash as the current local user. A workspace sets the starting directory; it is not a filesystem or network boundary. `Full access` and CLI `--allow-host-shell` skip confirmations, not OS privilege checks. Use a disposable container or VM with no mounted host secrets for untrusted workspaces. Stopping is not a rollback and deliberately detached processes are not guaranteed to be stopped.

Only the model endpoint you configure receives the working conversation and tool output. Local history and context may contain sensitive material. Provider credentials are not passed in the shell environment by Barecode, but an approved command can still read resources your OS user can read. Desktop ChatGPT tokens stay on the official OpenAI endpoints and are stored with OS-backed encryption when available. Desktop API keys use the same OS-backed encryption mechanism and are stored separately from public provider settings. A saved gateway key is used only for the exact configured endpoint. Barecode does not fall back to plaintext storage when OS encryption is unavailable.

Report vulnerabilities privately to the project maintainers or through the repository’s private vulnerability reporting feature if available. Do not include live credentials or third-party private data.
