# Orca ↔ DSH Bridge

把 Orca bot 和 DSH 桌面（Mozi Desktop、AI Buddy Harness）连起来：

- **Orca → DSH**：Orca bot 通过 MCP 工具列出和读取 DSH 会话、新建会话、发消息、停止，以及回答审批和提问。
- **DSH → Orca**：bot 发过消息的会话会被**跟随**。每轮结束、每个审批和提问，插件都用本机 `orca agent send` 回调到发起的 Orca 对话。

```text
Orca bot 对话 ──(stdio MCP: dsh_*)──▶ 插件 ──▶ DSH 原生会话
      ▲                                         │
      └──── orca agent send orca_session_id:X ◀─┘  turn/end、审批、提问
```

## 安装

1. 在桌面端打开 **添加插件**（Mozi：「插件与技能 → 插件 → 已安装 → 添加插件」；AI Buddy：「插件 → 添加插件」），输入包名并安装、启用：

   ```text
   orca-dsh-bridge
   ```

   按包名从 npm 安装后，插件详情页有 **版本** 区块，DSH 会检查新版本，点 **更新** 即可升级。按 Git 地址（`https://github.com/hqwuzhaoyi/orca-dsh-bridge`）安装的不会检测更新，只能卸载后重装；从 Git 地址迁移到包名时，先卸载再按包名安装。

2. 在侧栏 **插件** 中打开 `orca-dsh-bridge`，进入 `orca-dsh-bridge` 这一行的 **配置** 页。在 **Orca bot** 列表里对要用的 bot 点 **注册**，确认后插件执行 `orca bot tools add`，把本插件的 stdio MCP 以 `orca-dsh-bridge-<宿主标识>` 加为这个 bot 的工具。
3. 在该 bot 的对话里让它调用 `dsh_health`，返回版本号就说明连通了。

不需要其他配置。同一个配置页上方是插件设置，用 DSH 官方的设置表单编辑，前两项在这里编辑，点 **保存** 后立即生效，不重启插件。三项一般保持默认：

| 配置 | 默认值 | 说明 |
| --- | --- | --- |
| `hostLabel` | 空：取 `DSH_HOME` 目录名 | 宿主标识，决定 bot 工具名并写在回调里。Mozi 默认 `mozi-desktop`，AI Buddy 默认 `dsh`。改名后，本宿主注册过的 bot 会自动换成新工具名 |
| `stateDirectory` | `$DSH_HOME/orca-dsh-bridge` | 跟随关系、回调队列和本机连接信息。不在配置页里，需要改时编辑 profile 的 `cordis.yml` 并重启宿主 |
| `orcaCli` | `orca` | 自动补上 `/usr/local/bin`、`/opt/homebrew/bin`、`~/.local/bin` 再查找 |

### 两个宿主

Mozi 和 AI Buddy 可以都装插件，并注册给同一个 bot。两边的状态目录、会话和工具名都不同（如 `orca-dsh-bridge-mozi-desktop` 和 `orca-dsh-bridge-dsh`），回调消息开头写明宿主，`dsh_health` 也返回 `host`，bot 据此选用对应的那组工具。想用好记的名字，分别在两个宿主的插件设置里填 `hostLabel`，如 `mozi` 和 `buddy`。

## MCP 工具

| 工具 | 作用 |
| --- | --- |
| `dsh_health` | 宿主是否在线 |
| `dsh_catalog` | 新建会话可用的工作区、能力包、模型 |
| `dsh_sessions` | 分页列出本机所有会话，按最近活跃排序：标题、最近发消息时间、是否运行中、子会话层级、能力包、是否分叉。`query` 按标题或对话内容查找；默认不含空会话（`includeBlank`） |
| `dsh_read` | 分页读取一个会话的对话和问答 |
| `dsh_events` | 在一个会话内按内容、事件类型或 seq 范围查找事件 |
| `dsh_event` | 一个事件的完整内容及前后几条（长文本截断到 4000 字） |
| `dsh_trace` | 会话树：祖先链和派生的子会话 |
| `dsh_send` | 发消息；省略 `sessionId` 时在 `workspaceId` 新建会话。发送后会话跟随当前 Orca 对话 |
| `dsh_status` | 是否运行、是否跟随、待回答的审批和提问 |
| `dsh_answer` | 回答审批或提问 |
| `dsh_cancel` | 停止当前轮次 |
| `dsh_unfollow` | 停止回调 |

`dsh_send` 的 `requestId` 是幂等键：同一个 ID 重试不会重复发送；同一个 ID 配不同参数会被拒绝。

### 审批由 Orca 决定

跟随中的会话遇到审批时，插件不在桌面等待，而是回调给 Orca。bot 用 `dsh_answer` 选择：

| decision | 效果 |
| --- | --- |
| `always`（默认） | 允许，并且本会话内同一工具以后自动允许，不再回调 |
| `once` | 只允许这一次 |
| `reject` | 拒绝 |

DSH 原生只有“允许一次”，`always` 由插件按“会话 + 工具名”记住并自动回答。`dsh_unfollow` 会清除这些记忆。未跟随的会话照常在桌面审批。

### 回调消息

回调是一条发到原 Orca 对话的文本，会唤醒 bot 开始新一轮。消息以 `[orca-dsh-bridge <宿主标识>]` 开头，末尾带 `host=<宿主标识>` 和 `key=<会话>:turn:<seq>` 或 `key=<会话>:ask:<id>`。投递至少一次：Orca 暂时不可达时按退避重试，最多 20 次，所以 bot 可能偶尔收到同一个 key 两次，按 key 去重即可。

回调地址来自 bot 启动 MCP 时继承的 `ORCA_AGENT_SESSION_ID`，不需要手填。

## 限制

- 只在本机工作：RPC 只监听 `127.0.0.1`，令牌在 `endpoint.json`（权限 0600）里，每次宿主启动重新生成。同一系统账号下的程序可以读取它。
- 依赖 DSH `0.2.2-rc.5` 的内部接口（`sessionQuery`、`$events` 原生交互流、`session/event`）。宿主升级后接口变化会直接报错，不会静默降级。
- 跟随的会话由 Orca 回答审批，等于授权 bot 代你批准文件写入和命令执行。

## 开发

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm run check   # 单元测试、构建、stdio MCP 冒烟、发布检查
```

发布新版本：同时改 `package.json` 和 `src/protocol.mjs` 的版本号，更新 `CHANGELOG.md`，合并后在 main 上 `npm publish`（会先跑 `npm run check`）。

| 文件 | 职责 |
| --- | --- |
| `src/dsh.mjs` | 所有 DSH 宿主接口：会话目录、读取、新建、发消息、停止、原生审批和提问流 |
| `src/bridge.mjs` | 幂等发送、跟随关系、`always` 规则、回调队列与重试 |
| `src/orca.mjs` | Orca CLI：`agent send`、`bot list`、`bot tools add/rm` |
| `src/host.mjs` | 插件生命周期、本机 RPC、设置面板服务 |
| `src/mcp.mjs` / `src/mcp-server.mjs` | stdio MCP 工具 |
| `src/client.jsx` | 插件页的配置页（`plugins.row.config`）：官方 `SettingsForm` 配置表单、注册 bot、跟随列表、最近回调 |

本项目 fork 自 [WaldInsel/dsh-desktop-agent-bridge](https://github.com/WaldInsel/dsh-desktop-agent-bridge)，与 DeepSeek AI 和 Orca 无隶属关系。[第三方声明](THIRD_PARTY_NOTICES.md) · [MIT 许可证](LICENSE)
