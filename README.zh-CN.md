# Barecode

**模型做决策，harness 负责执行。**

[English](README.md) · 简体中文

Barecode 探索一种编码 harness 的最终形态：**把任务策略和上下文管理的自主权都交给模型。** 用户决定授权边界；harness 负责维持循环、按授权执行命令、如实回报结果。CLI 和 Electron 桌面端共用同一个 Rust 内核。

## 自进化：递归自我改进（RSI）

Barecode 正在用 Barecode 开发自身。运行中的版本打开自己的源码仓库，检查 harness、提出或实现改动，并跑测试；维护者审阅后决定是否发布。验证过的下一版再接手同一个仓库的下一轮改进，才完成递归闭环。这里迭代的是 **harness 代码，不是模型权重**；客户端不会自行替换运行中的版本，也不会自动发布。

[仓库内 RSI 工作流](docs/rsi.md)和[下一轮交接](rsi/NEXT.md)随源码一起版本化。macOS 或 Linux 上运行 `bash rsi/verify.sh`；在 macOS 上可加 `--desktop` 验证 Electron。换机时只需要重新配置模型凭据，不需要搬运旧对话。

每个验证过的迭代都打 Git 标签，并在 [GitHub Releases](https://github.com/logicwork1/barecode/releases) 留下本次改动。macOS 用户可查看[安装与重启](docs/upgrade.md)和[版本交接](docs/handoff.md)。

**查看版本：** 桌面端设置左下角，或 macOS 菜单「Barecode → About Barecode」；命令行用 `barecode --version`。桌面端和内核共用同一个发布版本号，对应 [GitHub 上的 `vX.Y.Z` 标签](https://github.com/logicwork1/barecode/tags)。

## Harness 的最终形态

这一架构参考了 [FreeHand 论文](https://arxiv.org/abs/2612.02442)：给模型一个 Shell、上下文管理权和用量反馈，不替模型规定工作流。

| 层 | 交给模型的决定 | Harness 提供什么 |
| :--- | :--- | :--- |
| **控制面** | 如何调查、先做什么、怎么验证、什么时候结束。 | ReAct 循环：请求模型 → 执行工具 → 回传结果 → 进入下一轮。模型不再调用工具时，本轮任务结束。 |
| **执行面** | 用哪些命令、怎么组合、给它们多少时间。 | 唯一的工具 `bash(command, timeout_s?)`，以及命令输出、退出状态和用量计量。 |
| **记忆面** | 存什么、怎么组织、什么时候读回来，以及何时压缩、怎么压缩。 | 一份可编辑的工作上下文，不预设摘要器或自动压缩策略。 |

[简短的系统提示词](crates/barecode/src/prompt.md)只告诉模型工作目录、Bash 的用法和上下文文件的位置，不规定做事流程。同一个 Bash 既能改代码，也能写研究笔记、重排历史，或用模型自己写的摘要替换旧回合。

**当前实现：** 每个任务由内核创建私有的 `context.json`，内容可由模型通过 Bash 直接改写。下一次请求使用有效的编辑结果，并保留刚完成的工具回合。文件放在哪里、怎么校验和落盘仍由内核负责；哪些内容进入工作上下文由模型决定。桌面任务历史独立保存，不会被模型的上下文编辑改写。详见[架构文档](docs/architecture.md)。

## Rust 内核

```text
命令行 CLI ─────────────┐
                         ├─ ReAct 循环 ─── 模型适配器（Responses / Chat Completions）
Electron ── JSON Lines ─┘      │
                              ├─ 上下文：校验 → 重载 → 追加 → 原子写入
                              └─ 运行时：授权 → Bash 进程组 → 有界输出
```

- **控制面：** 内核区分最终答复与工具回合，校验调用和结果配对，回传用量。只在模型要求时执行，不另做任务规划、整题重试或记忆压缩。
- **记忆与会话：** `context.json` 是模型可编辑的工作副本，桌面历史是独立的交互记录。续聊重用原文件；Fork 用新 ID 保存一份当前上下文快照，不分叉代码，也不复制旧的模型调用日志。
- **执行面：** Bash 独立成组，停止和超时能清理普通子进程；Shell 不继承供应商密钥，输出有上限。由调用方决定是否批准命令。Rust 的内存安全不等于工作区或网络隔离。
- **适配与可观测：** 不同供应商的协议留在适配层。桌面 Trace 按请求展示实际请求体、成功响应、耗时、用量和收到的 SSE 事件；不记录授权头或原始 HTTP 错误体。

**为什么选 Rust：** 类型和所有权适合约束文件、进程和跨进程消息的生命周期，尤其是取消、超时、无效上下文等边界。编译成单个原生引擎以后，CLI 和 Electron 可以共用执行实现，桌面安装包不需要 Python。这里追求的是可预期的执行行为，不声称换语言会让模型推理更快。详见[架构设计与取舍](docs/architecture.md)。

> **这是宿主机执行，不是沙箱。** 默认逐条确认；全部权限只取消审批，不会提权，也不限制工作区外的访问。处理不可信代码时，请使用隔离环境。详见[安全说明](SECURITY.md)。

## 快速开始

**桌面版（macOS）**：安装 [Rust 稳定版工具链](https://rustup.rs/)与 Node.js 22.12+，在源码目录运行：

```sh
cd desktop
npm ci
npm start
# 或安装 / 更新唯一的本机应用：
npm run package:mac
```

打开一个工作区，在 **Settings → Accounts** 登录有权限的 ChatGPT 账户，或在 **Providers & models** 配置 OpenAI API Key / Chat Completions 网关。在输入框旁的模型下拉菜单选模型，再运行任务。详见[桌面指南](desktop/README.md)。

macOS 暂存升级后，可在「设置 → 通用」查看最近一次记录的升级或回滚结果。

**桌面端升级保留连接。** 先退出旧版，再替换并正常启动新版，沿用同一份本地配置。ChatGPT 登录态、服务商、模型、网关地址和已加密保存的 API Key 不用重填。并排测试的新配置需要单独设置；登录失效或被撤销时需要重连。

**命令行（macOS / Linux）**：安装后在环境里设置 `OPENAI_API_KEY`：

```sh
cargo install --path crates/barecode --locked
barecode --cwd /path/to/repo --model YOUR_MODEL '修复失败的测试'
```

兼容网关用 `--provider compatible --api-base https://your-gateway.example/v1`，需要密钥时使用 `BARECODE_API_KEY`。ChatGPT 订阅登录目前只在桌面端提供。任务与上下文支持 Unicode，不要求英文输入。

## 会话管理

桌面侧栏可以**新建会话**，也可以从每条会话的 **…** 菜单重命名、Fork 或删除。打开历史会话后直接发送即可续聊。模型回复会流式展示。右侧 **Review → Changes → This run** 可以把本轮改动与运行前已有的改动分开看；**Review → Trace** 用于检查模型请求。

```sh
barecode sessions new --cwd /path/to/repo --name '排查测试'
barecode sessions list
barecode --session SESSION_ID --model YOUR_MODEL '继续排查'
barecode sessions rename SESSION_ID '新名字'
barecode sessions fork SESSION_ID
barecode sessions delete SESSION_ID
```

CLI 和桌面共用内核和上下文格式，**会话列表各自保存**。Fork 沿用当前工作区，删除会话不会删除项目文件。

## Benchmark 与评分

**本机配对试跑：** 同一台 Mac、`gpt-6.2-sol`、中等推理强度，Barecode 和 Codex 都通过了 **2/2** 道 JavaScript 修复题。平均耗时为 **26.71 秒 vs. 29.11 秒**，供应商报告的平均输入为 **3,720 vs. 125,409 token**（含缓存）。这是小样本试跑，不是通用性能结论；见[逐题结果和局限](docs/benchmarks.md#barecode-vs-codex-local-paired-pilot)。

**FreeHand 论文参考：** 下表来自 [FreeHand 论文](https://arxiv.org/abs/2612.02442)表 2，是 **FreeHand 与 Codex** 在 GPT-6-astra、高推理强度下的结果，不是 Barecode 成绩。

| Benchmark | FreeHand 分数 · 单任务成本 | Codex 分数 · 单任务成本 |
| :--- | ---: | ---: |
| Terminal-Bench 4 | 57.1% · $3.12 | 54.6% · $5.88 |
| Terminal-Bench Science | 63.8% · $7.71 | 58.1% · $12.99 |
| Agents’ Last Exam | 67.5% · $1.92 | 63.6% · $4.45 |
| OSWorld 2.1 | 76.2% · $3.96 | 68.3% · $14.94 |
| AutomationBench | 49.5% · $0.56 | 44.8% · $0.89 |

完整的 11 组参考成绩、耗时口径和 Barecode 实测方案见 [Benchmark 文档](docs/benchmarks.md)。论文也观察到部分较弱模型更适合原厂 harness；不能用这张表推断 Barecode 的效果。

## 目录与开发

- `crates/barecode/`：Rust 内核、CLI、模型适配、上下文、Bash 运行时及测试。
- `desktop/`：Electron 界面、登录与授权、macOS 安装脚本。
- `docs/`：架构和 benchmark 说明。

```sh
cargo test --workspace --locked
cd desktop && npm ci && npm test
```

参见[贡献指南](CONTRIBUTING.md)和[安全说明](SECURITY.md)。项目采用 MIT 许可证，核心思路受 [Microsoft FreeHand](https://github.com/microsoft/FreeHand) 启发。
