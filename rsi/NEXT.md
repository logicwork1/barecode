# RSI handoff / 下一轮交接

Keep this file short. Commit only information safe to share with anyone who can read the repository. It replaces neither release notes nor private chat history.

## Last round / 上一轮

- Base: `v0.6.6` (`3e316c7`). The successor shows the last recorded staged upgrade or rollback in Settings → General. The summary contains only versions, outcome, and timestamp.
- Evidence: local Rust and Electron suites, including a renderer check and malformed summary coverage. Hosted CI gates the release.

## Next round / 下一轮

- Goal: show upgrade waiting state before restart without relying on the external installer log.
- Acceptance: distinguish queued and completed states while a fixture task is active; do not report completion before a valid receipt. Verify with a temporary profile and no installed-app changes.
