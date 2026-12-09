# Version handoff / 跨版本交接

The target Desktop app must be v0.6.2 or later. A previous harness, a shell, or a maintainer can prepare the file; the sender does not need a new version of the app. Use it only for a workspace you trust. `fromVersion` is supplied by the sender, not proof of provenance.

Create a private JSON file with an absolute workspace path. Give each new handoff a fresh UUID:

```json
{
  "schema": 1,
  "id": "af616c20-b436-4f43-91fb-d830b79da1a5",
  "fromVersion": "0.6.1",
  "toVersion": "0.6.2",
  "workspace": "/absolute/path/to/barecode-harness",
  "task": "Add the Electron test suite to macOS CI and verify locally. Do not push."
}
```

Launch the exact target build. For example, on macOS:

```sh
open -n /Applications/Barecode.app --args --barecode-handoff=/absolute/path/to/handoff.json
```

For a normal upgrade, quit the previous app and launch the target with the **same profile** (no `--user-data-dir` for the default installation). The app bundle can be replaced without replacing local account and connection data. To test side by side, use a separate `--user-data-dir=/absolute/path/to/target-profile`; this is a different profile that needs its own login or provider configuration. The handoff file never contains credentials, existing conversations, or permission grants.

The target selects the workspace and persists the prompt as a draft. Nothing is submitted until the operator reviews it and clicks Send. The first run of the handoff draft asks before each command, even if the workspace currently grants full access. Once the worker process starts, the conversation displays and stores the receiving app's version (`handoff.startedBy`); this is not proof of task completion. Reopening the same file in the same profile reselects the existing conversation while its record remains in local history; it does not replay it. An unsubmitted draft survives restart after the handoff file is removed.

新版只负责打开工作区、预填草稿并记录启动版本，不会搬运账号、自动发送或继承命令授权。新配置仍需登录或配置模型。收到版本回执不代表任务已完成。
