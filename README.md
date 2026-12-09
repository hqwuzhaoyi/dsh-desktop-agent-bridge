# DSH Desktop Agent Bridge

让支持 MCP 的客户端把任务交给正在运行的 DSH 桌面宿主。插件装在 **AI Buddy Harness 或 Mozi Desktop** 里。外部 Agent 可以在你授权的工作区创建原生会话、读取结果、继续同一会话。你可以在桌面的「Agent 协作」查看进度，随时接管。

本机 Orca 还可以接收发回**原对话**的追问和任务结束通知。例如，你在 Orca 请 Mozi 诊断一次开发环境报错，即使派单的那一轮已经结束，Mozi 也能把问题送回原对话。你答复后，Mozi 接着查，Orca bot 再取回正文、核对证据并汇报。

[安装插件](#给两个-dsh-宿主安装插件) · [接入 MCP 客户端](#接入-mcp-客户端) · [试跑第一个任务](#试跑第一个任务) · [宿主验收记录](docs/mozi-local-acceptance.md)

![DSH 桌面的 Agent 协作侧栏，按客户端列出任务、完成状态和接管按钮](assets/agent-collaboration.png)

## 给两个 DSH 宿主安装插件

1. 在要使用的桌面端打开 **添加插件**。AI Buddy Harness 的入口是「插件 → 添加插件」，Mozi Desktop 的入口是「插件与技能 → 插件 → 已安装 → 添加插件」。
2. 在 **包名或地址** 粘贴仓库地址，点 **安装**。

   ```text
   https://github.com/hqwuzhaoyi/dsh-desktop-agent-bridge
   ```

3. 看到安装成功后点 **立即启用**。若宿主提示重启，按提示重启。侧栏出现 **Agent 协作**，能打开协作设置，即可接入 MCP 客户端。

**兼容版本**　这个地址安装 fork 默认分支 `main` 的内容。插件 `0.1.1` 支持 DSH `0.2.1-rc.2` 和 `0.2.2-rc.5`。AI Buddy Harness `0.2.9` 与 Mozi Desktop `0.6.0` 均内置 `0.2.2-rc.5`。

## 接入 MCP 客户端

1. 在宿主的「Agent 协作 → 设置」为调用方创建独立客户端，授予工作区、能力包和模型。新客户端的资源授权默认为空。两个宿主分别创建身份，如 `orca-buddy` 和 `orca-mozi`。
2. 在支持本机 **stdio MCP** 的客户端中新建服务器，命令填 `node`（22 或更高），参数依次填 **MCP 程序的绝对路径**、`--connection`、**该身份连接文件的绝对路径**。按下表定位文件，配置前把 `~` 展开成实际用户目录。连接文件含令牌，只填写文件路径。
3. 保持宿主运行，调用 `dsh_health` 核对 `client`、`desktopPid`，再调用 `dsh_catalog` 查看可以派单的工作区、能力包和模型。如果目录为空，回到这一个宿主给该身份授权。

| macOS 默认安装 | MCP 程序 | 连接文件（使用上述示例身份） |
| --- | --- | --- |
| AI Buddy Harness | `~/.dsh/profiles/web/node_modules/dsh-agent-collaboration/dist/mcp.mjs` | `~/.dsh/agent-collaboration/client-orca-buddy.json` |
| Mozi Desktop | `~/.mozi-desktop/profiles/desktop/node_modules/dsh-agent-collaboration/dist/mcp.mjs` | `~/.mozi-desktop/agent-collaboration/client-orca-mozi.json` |

同时连接两个宿主时，建两个 MCP 条目。默认状态目录跟随 `$DSH_HOME/agent-collaboration`，未设置 `DSH_HOME` 时使用 `~/.dsh/agent-collaboration`。已有显式 `stateDirectory` 的安装继续使用原目录，同时运行的宿主需要各自的状态目录。只能通过网络接入的客户端可另配单客户端 Streamable HTTP 适配器。[远程接入指南](docs/remote.md)

## 试跑第一个任务

在已接入的客户端告诉 Agent：“从 `dsh_catalog` 选择我授权的工作区、能力包和模型，请桌面会话回复『连接成功』，然后把桌面返回的正文读给我。”

Agent 调用 `dsh_start_task` 后会拿到 `runId` 和 `sessionId`。`queued` 或 `running` 表示任务已受理。用 `runId` 调 `dsh_wait_task` 等待（每次最多 25 秒），再用 `dsh_get_task` 读取状态和结果。你可以在桌面打开同一会话核对回复。其他 MCP 客户端也通过这两个工具自行取结果；主动回传目前仅支持已绑定的本机 Orca 对话。

| 需要做的事 | 工具与授权范围 |
| --- | --- |
| 找回或继续自己的任务 | `dsh_list_sessions` 列出该身份的协作会话。用原 `sessionId`、原工作区和能力包、新 `requestId` 调 `dsh_start_task` 可开始下一轮。重试同一请求时复用原 `requestId` 和全部参数。 |
| 补充指令或停止 | `dsh_send_message` 可引导当前会话或排队消息，`dsh_cancel_task` 可停止任务。只有所属客户端在持有控制权时可以操作。桌面点「接管」后，当前工作继续，待消费的外部排队消息会撤回，「交还」后客户端可继续。 |
| 代用户传递答复 | 默认在桌面回答或审批。开启「在父 Agent 处审批与回答」后，客户端用 `dsh_list_interactions` 取出自己当前任务的原生请求，展示给用户，再用 `dsh_respond_interaction` 提交用户的实际回答、允许一次或拒绝决定。绑定 Orca 后，用户可在原对话回答追问，操作审批仍在桌面完成。 |
| 跨工作区查历史 | 本机 stdio 客户端另获「只读浏览所有工作区的会话和历史对话」授权后，可用 `dsh_browse_sessions` 查活动会话、历史会话和已持久化的子会话，用 `dsh_read_conversation` 分页读取。续写普通桌面会话需由用户在桌面将该会话明确交接给目标客户端。[分页验收记录](docs/mozi-local-acceptance.md#只读浏览) |

<a id="4-在-mozi-授权运维诊断并绑定-orca-对话"></a>

## 在 Mozi 使用原生诊断并回传 Orca

Mozi 的 `mozi-ops` 能力包可发起原生运维诊断。若希望派单后回到原 Orca 对话处理追问、接收结果通知，在通用 MCP 配置上再做以下设置。

1. 在 Mozi 给该客户端授权诊断工作区、`mozi-ops` 和能通过诊断 `prepare` 校验的模型。在「允许回传的本机 Orca 对话 ID」填入发起对话的 `ORCA_AGENT_SESSION_ID` 的 UUID 部分，去掉 `orca_session_id:` 前缀。勾选「在父 Agent 处审批与回答」以转交原生追问。
2. 确认 MCP 的 stdio 子进程继承发起对话的 `ORCA_AGENT_SESSION_ID`，宿主进程的 `PATH` 能找到支持 `orca agent send` 和 `orca agent wait` 的 Orca CLI。
3. 在该对话调用 `dsh_start_task`。下面示例中的工作区和模型取自 `dsh_catalog`。当前诊断协议支持 `dev`，起止时间为 Unix 毫秒，实际使用时换成报错时段。

```json
{
  "requestId": "readme-followup-001",
  "task": "请先用原生提问工具让我选择查日志还是查配置。收到答案后，回述我的选择和诊断时间范围。",
  "workspaceId": "<工作区 ID>",
  "preset": "mozi-ops",
  "selection": { "provider": "<provider>", "model": "<model>" },
  "notifyOrca": true,
  "diagnosis": { "environment": "dev", "startTime": 1764547200000, "endTime": 1764550800000 }
}
```

派单轮结束后，原 Orca 对话仍能收到原生追问和本轮结束通知。bot 收到追问后按 `runId` 取题，把你的答复交回同一 Mozi 会话。结束通知带有结束原因和结果摘录，bot 再按 `runId` 取正文、核对交付物。`notifications` 中的 `delivered` 表示 Orca 收件轮已成功结束；诊断结论还要看任务状态、正文和证据。

## 已验证的范围

| macOS 宿主 | 安装与连接 | 任务验证 |
| --- | --- | --- |
| AI Buddy Harness `0.2.9` | 在随包 DSH 的隔离 Web 插件页从本地 Git 源安装兼容版，点「立即启用」并刷新后可见「Agent 协作」及其设置入口。 | 双宿主测试验证了插件在线和独立身份的 stdio 连接。 |
| Mozi Desktop `0.6.0` | 在隔离 profile 通过随包 CLI 从本地 Git 源安装兼容版，重启原生桌面后显示「Agent 协作」，插件端点可达。实测打开了日常桌面的添加插件表单；隔离桌面的图形安装流程需要登录。 | 隔离环境实跑原生诊断、原生追问及续答、Orca 原对话收件、跨工作区分页和接管后拒绝写入。 |

早先的双宿主 stdio 验收使用同一份本地压缩包，并发连接时返回各自的宿主 PID。Mozi 诊断验收使用本地确定性模型和预设答案，企业模型登录、真实业务查询及 bot 对业务证据的复核仍待实测。上游另有 Windows + DSH `0.2.1-rc.2` 的桌面协作记录。[本机验收记录](docs/mozi-local-acceptance.md) · [上游验证范围](docs/README.en.md#verification-and-limits)

[旧安装迁移](docs/README.en.md#migrate-a-legacy-installation) · [更新与卸载](docs/README.en.md#update-and-uninstall)

外部 Agent 的派单与答复约定见 [Agent 操作指南](.agents/skills/dsh-desktop-agent-bridge/SKILL.md)。更多资料见[架构说明](docs/architecture.md)、[安全说明](SECURITY.md)、[贡献指南](CONTRIBUTING.md)与[发布流程](docs/releasing.md)。

本 fork 基于 WaldInsel 的独立第三方插件，与 DeepSeek AI 无隶属关系。插件 ID 为 `agent-collaboration`。感谢 Harness Relay MCP 提供公开设计参考。[上游仓库](https://github.com/WaldInsel/dsh-desktop-agent-bridge) · [相关项目](docs/alternatives.md) · [第三方声明](THIRD_PARTY_NOTICES.md) · [MIT 许可证](LICENSE)
