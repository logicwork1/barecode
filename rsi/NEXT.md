# RSI handoff / 下一轮交接

Keep this file short. Commit only information safe to share with anyone who can read the repository. It replaces neither release notes nor private chat history.

## Last round / 上一轮

- **Base:** `a5a7565` (Barecode `0.6.4`); successor: `0.6.5`.
- **Outcome:** run Electron tests on macOS CI, verify both busy and idle native restarts, and exercise rollback with actual file moves and a child process that supplies a wrong-PID receipt. The installer also logs when the previous version has been restored and asked to reopen.
- **Local evidence:** `bash rsi/verify.sh` (8 Rust tests and locked CLI build); `npm --prefix desktop test` (16 tests with Electron `45.6.1` on macOS). The local Electron archive was used after a download timeout and was checked against the package checksum. The rollback fixture does not touch `/Applications` or a real profile.

## Next round / 下一轮

- **Goal:** complete the version handoff acceptance path with the verified successor as the runner.
- **Acceptance:** the incoming task stays a draft on reopen; only explicit Send starts the worker; `startedBy` records the receiving version and survives restart; reimport does not replay the task. Use a loopback provider and an isolated profile.
- **Product follow-up:** make upgrade waiting, success, and rollback status easier to find without opening the installer log.
