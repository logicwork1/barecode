# RSI handoff / 下一轮交接

Keep this file short. Commit only information safe to share with anyone who can read the repository. It replaces neither release notes nor private chat history.

## Next round / 下一轮

- Goal: run the desktop suite in macOS CI and add coverage for `SIGUSR2` when the app is already idle. Keep the active-run case that checks persistence before exit.
- Acceptance: verify normal exit and same-profile reopen with a temporary profile. Never signal or replace the installed app. Report the macOS result separately from Linux CLI checks.
- After that: exercise failed upgrade/rollback with isolated test fixtures; then verify the handoff draft through human-confirmed submission and its `startedBy` receipt.

## Update before handing off / 交接时填写

- **Base:** source commit and runner version used for the round.
- **Outcome:** changes made, or why the proposal was dropped.
- **Evidence:** exact commands and outcomes, including failed or skipped checks.
- **Next:** one proposed goal with an observable acceptance criterion and any blockers.
