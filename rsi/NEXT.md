# RSI handoff / 下一轮交接

Keep this file short. Commit only information safe to share with anyone who can read the repository. It replaces neither release notes nor private chat history.

## Last round / 上一轮

- Baseline: published `v0.6.5` (`12997f3`). The `0.6.6` candidate extends the desktop handoff E2E through draft import, reopen, explicit Run, and reimport of the completed conversation.
- Evidence: `bash rsi/verify.sh` and `npm --prefix desktop test` on macOS; the loopback fixture checks a single provider request and that the saved events and `startedBy` are unchanged after reimport. Hosted CI is the release gate.

## Next round / 下一轮

- Goal: make upgrade results easy to find without opening the installer log.
- Acceptance: show the most recent success or rollback in Settings using version, timestamp, and outcome only. Verify that a missing or malformed summary does not block app startup or expose credentials or transcripts.
