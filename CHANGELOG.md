# 更新记录

## 0.3.1 — 配置页可编辑

- 修复插件页配置显示「配置不可用」：`hostLabel` 和 `orcaCli` 标为 volatile，DSH 设置服务只开放这类字段；保存后原地生效，不重载插件。宿主标识改名后，本宿主注册过的 bot 自动换成新工具名。
- `stateDirectory` 不在配置页编辑：锁、端点和已注册命令都依赖它，运行中无法安全切换。
- 按 DSH 约定登记本插件自带配置页（`settings.configure({ auto: false })`）。
- 去掉 npm 发布时被判为无效的 `bin` 字段。
- `dsh_sessions` 返回标题、最近发消息时间、更新时间、是否运行中、是否空会话、子会话层级、能力包和是否分叉，按最近活跃排序（`next` 改为 `{ updatedAt, sessionId }`）；默认隐藏空会话；新增 `query`，按标题（不分大小写的子串）或对话内容（DSH 桌面端自带搜索）查找会话。
- 新工具 `dsh_events`（会话内按内容、事件类型、seq 范围查找事件）、`dsh_event`（单个事件详情及前后几条）、`dsh_trace`（会话树）。

- 发布到 npm：按包名 `orca-dsh-bridge` 安装后，DSH 插件页可以检测并更新新版本。

## 0.3.0 — 宿主标识与官方配置页

- 配置页改用 DSH 官方方式：注册到 **插件** 页本插件那一行的 `plugins.row.config`，用 `@deepseek-ai/dsh-client-ui-primitives` 的 `SettingsForm`、`SettingsValueField`、`Button`、`Modal` 渲染，配置通过宿主的 `configForms` 读写。移除侧栏图标和独立面板。
- 宿主标识或命令变化后，本宿主注册过的 bot 自动换成新工具名重新注册。
- 新增宿主标识 `hostLabel`，默认取 `DSH_HOME` 目录名。bot 工具名改为 `orca-dsh-bridge-<宿主标识>`，回调和 `dsh_health` 带上宿主，同一个 bot 可同时注册 Mozi 和 AI Buddy。按旧名 `orca-dsh-bridge` 注册过的 bot 需在面板重新注册，并用 `orca bot tools rm orca-dsh-bridge` 移除旧项。
- 重新构建 `dist/host.mjs`，补上原生交互流超时修复。

## 0.2.0 — 重新设计为 Orca ↔ DSH Bridge

- 仓库和包名改为 `orca-dsh-bridge`，插件 ID 同名；不兼容 0.1.x 的状态、连接文件和工具名。
- 只保留 Orca 与 DSH 互通：9 个 MCP 工具（列出、读取、新建/发消息、状态、回答、停止、取消跟随等），以及跟随会话通过 `orca agent send` 回调每轮结束、审批和提问。
- 审批交给 Orca 决定：`always`（默认，本会话同一工具自动允许）、`once`、`reject`。
- 设置面板可一键把 MCP 注册到 Orca bot（`orca bot tools add`）。
- 删除多客户端身份与授权、接管/交还、项目队列、远程 HTTP 适配器、诊断协议、离线安装脚本和旧文档。

## 0.1.1 — DSH 插件页安装

- 支持在 DSH `0.2.1-rc.2` 的「插件 → 添加插件」填写 GitHub 仓库地址或本地目录安装；仓库追踪预构建运行文件和所打包依赖的许可文本，不要求用户批准安装时构建。
- 通过 `engines.dsh` 限定已验证的宿主版本；保留内部包名 `dsh-agent-collaboration`、插件 ID 和现有 MCP 工具名。
- 中英文文档改为插件页安装为主，区分插件页更新/卸载与旧式离线维护；从手工安装迁移时先移除旧配置层，保留状态和连接凭据，防止重复加载。
- 发布检查同时检查 Git 提交的预构建产物、许可文件与源码包内容。

## 0.1.0 — 首次开源与桌面协作

- 对外使用 DSH Desktop Agent Bridge 名称，仓库名为 `dsh-desktop-agent-bridge`；保留 `dsh-agent-collaboration` 内部包名、插件 ID 和既有工具名。
- 提供中文与英文入门、架构、贡献及安全说明，清理个人部署与验收标识。
- 在现有 DSH 桌面宿主运行任务，提供按外部身份分组的协作侧栏和授权设置。
- 支持独立客户端令牌、已有资源授权、会话归属、请求去重及同项目任务排队。
- 提供任务创建、续聊、状态读取、补充消息、取消，以及用户接管、交还和停止。
- 可选在父 Agent 聊天转交原生审批与问题，按客户端默认关闭；只允许一次批准、拒绝或合法问题答案。
- 收紧未知提交的原生日志关联、停止后的项目队列释放、关闭期间的操作拒绝，以及资源撤销后的交互转交范围。
- Windows + DSH `0.2.1-rc.2` 已验证原生桌面执行、同会话两轮对话、协作 UI、用户控制、父 Agent 提问和允许/拒绝审批。父 Agent 真人聊天往返仅由 Codex 完成；Grok/Hermes 的该功能已做接口和跨身份拒绝检查，未做真人往返。其他系统和 DSH 版本未确认兼容。
