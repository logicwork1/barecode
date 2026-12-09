# Install and reopen on macOS / macOS 安装与重启

From the trusted Barecode source checkout, after reviewing the target version and running its tests:

```sh
npm --prefix desktop run package:mac -- --restart
```

This builds and verifies the new app, then starts an independent local installer. Starting with v0.6.4, the installed client handles the restart request: it waits for the current task and run review to finish, blocks new runs while restarting, then quits. The v0.6.3 bootstrap uses a normal macOS quit request after its active engine has exited; if macOS blocks that request, the old app is left running. The installer waits for the old app and engine to exit, replaces `/Applications/Barecode.app`, launches the new build with the default profile, and waits for a startup receipt from its window. If startup fails, it attempts to stop the failed process, restore the previous app, and reopen it. The command prints the installer's log path. Waiting for quit expires after 30 minutes without changing the installation. This is an explicit build-from-source flow, not an automatic update download.

To stage the next task in the same upgrade, append `--barecode-handoff=/absolute/path/to/handoff.json` after `--restart`. See [Version handoff](handoff.md). If the old app is open on another profile, the new installed app still starts with its default profile; use this flow for normal `/Applications` installs, not side-by-side testing.

The update changes the app bundle, not the profile under `~/Library/Application Support/Barecode`. With that profile and access to the same OS secure storage, your saved ChatGPT session, connection settings, API keys, history and workspaces remain. If credentials are revoked, were never saved, or cannot be decrypted, reconnect or re-enter them. Check the actual release in Settings or About Barecode.

升级助手接棒前先完成构建。支持原生重启的旧版会等当前任务和审阅保存后自行退出；助手负责安装、打开新版、等待窗口启动回执。它不复制凭据，不新建配置，也不会自动发送下一轮草稿。
