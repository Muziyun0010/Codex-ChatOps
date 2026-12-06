[English](./README.md) | **简体中文**

# Codex 聊控台 (`codex-chatops`)

面向 Antigravity 的全局插件（当前版本：**`v0.1.0`**）：整合赛博搭档人设、去 AI 味规范、架构审稿 6 把刀与 Codex 监工工具链。

> [!WARNING]
> **版本说明（v0.1.0）**：当前 `v0.1.0` **尚未做白天/浅色主题适配**，现阶段仅完成深色主题（Dark）视觉适配；浅色主题支持将在后续版本补齐。

## 界面预览（深色主题）

| 赛博点阵侧边栏与指令输入 | 玻璃拟态资料与人设抽屉 |
| :---: | :---: |
| <img src="./assets/preview-chat-composer.webp" alt="Codex 聊控台侧边栏点阵背景、聊天气泡与斜杠指令输入框" width="360" /> | <img src="./assets/preview-profile-settings.webp" alt="个人资料、头像星环、背景与人设设置抽屉" width="360" /> |

| Codex 审批流、改动摘要与监工验收 | Codex 子会话执行轨迹 |
| :---: | :---: |
| <img src="./assets/preview-codex-approvals.webp" alt="Codex 沙箱审批气泡、已编辑文件摘要条与搭档验收回复" width="360" /> | <img src="./assets/preview-codex-subthread.webp" alt="Codex 子会话实时进展与功能交付清单" width="360" /> |

## 环境依赖与安装配置

- **Python 运行环境（必选）**：Python 3.11+（需保证终端与插件宿主可直接调用 `python`），安装基础依赖：
  ```bash
  pip install -r chat-app/requirements.txt
  ```
- **前端界面构建（可选，修改 UI 源码时使用）**：仓库已内置打包产物 `chat-app/dist/chat-app.html`。如需重新构建前端：
  ```bash
  cd chat-app/ui
  npm install
  npm run build
  ```
- **表情包图库（可选）**：默认读取 `~/.gemini/antigravity/plugin_data/codex-chatops/stickers`，也可通过环境变量 `CHATOPS_STICKER_LIBRARY` 指定自定义图库目录（缓存位于 `<图库目录>/.cache`）。
- **Codex 监工与后台派单（可选）**：如需使用 Codex 派单、审批及会话审计功能，本机需安装并登录 Codex CLI / App Server（会话与状态数据读取自 `~/.codex/`）。
- **本地语音合成与播报（可选）**：如需启用语音播报，需在 `<PLUGIN_DATA>/voice-runtime` 准备本地 GPT-SoVITS 推理环境与模型权重，并确保 `ffmpeg` 在系统 `PATH` 中（或通过环境变量 `FFMPEG_PATH` 指定可执行文件路径）。

## 目录内容

- `rules/AGENTS.md` 定义回复位置、前置查资料、项目边界、架构审稿与 Codex 派活要求。
- `rules/chat-persona.md` 提供日常对话的默认人设。
- `skills/meme-stickers/SKILL.md`：按需加载的表情包选图、验图、发图与自主养库工作流，默认使用 `~/.gemini/antigravity/plugin_data/codex-chatops/stickers`（支持 `CHATOPS_STICKER_LIBRARY` 覆盖）。
- `mcp_config.json` 和 `chat-app/` 提供侧边栏聊天室（`codex-chatops_chat` / `chatops_chat`），支持逐条短气泡、表情包、语音播报、侧栏回复与中/英界面语言切换。点头像进入「编辑资料」，可以修改显示名、头像和日常人设。人设从保存后的下一轮对话开始生效。
- `skills/codex-overseer/SKILL.md`：涵盖原生事件派单、会话记录审计、方案与代码审查，以及编写派活单和打回指令。
- `skills/codex-overseer/references/review-checklist.md`：Codex 常见偷懒与架构坏味道对照清单。
- `skills/codex-overseer/scripts/parse_codex_session.py`：零依赖 Python 桥接与审计脚本：
  - `projects`：列出 Codex 桌面端已保存的本机项目、项目 ID 和工作目录。
  - `list`：只读查询 `~/.codex/state_5.sqlite`，按项目列出活跃与归档会话。
  - `inspect`：按 UUID / 前缀 / `latest` 解析 `rollout-*.jsonl`（支持 `--since-bytes` 增量验收与 `--tools` 抓包审计）。
  - `dispatch --project`：按项目名或 ID 新开桌面会话并发送工单，返回会话链接和线程 ID。多目录项目可用 `--cwd` 选择登记目录。
  - `dispatch --thread`：把工单或打回指令入队到已有 Codex 桌面会话。
  - `spawn` 通过本机 Codex app-server 启动或续接非交互任务，在同一连接输出结构化执行事件。
  - `events <线程 UUID>` 通过官方共享 app-server 订阅已加载线程，显示订阅后的事件。审批由原客户端处理。
  - `watch` 按字节偏移等候旧会话日志中的回复或结束标记，供历史审计使用。

## 在 Codex 聊控台切换会话

在聊天页的会话列表点选一段记录，输入、引用和附件都跟随选中的会话。点「回到当前对话」可继续和左侧宿主会话聊天。

在「会话 → ＋ 新会话」可以沿用当前项目新开一段空对话，右侧会自动切过去。悬停会话行会向左侧滑出归档/取消归档与删除图标，归档记录移入右侧「已归档」，左侧归档或删除也会同步反映。左侧删除后，Codex 聊控台会在反重力确认删除时清理对应的聊天记录和文件改动详情。

当前宿主会话可以直接发消息。要向其他会话发送消息，或让 Codex 的回执自动唤起反重力，请在 Codex 聊控台右上角的「⋯ → 插件设置」开启「跨会话发送与任务回执」。也可以从所选会话输入框下方打开设置。此开关只需开启一次。[反重力 Sidecar 配置说明](https://antigravity.google/docs/sidecars)

悬停自己的消息，点青色撤回键可以把原文放回草稿。消息还在排队时，只取消选中的输入，后面的消息继续排队。撤回已读消息会让反重力把对话退到该轮之前，保留文件改动。合并投递的几条气泡会一起撤回。操作反重力里的消息需要 Codex ChatOps 后台就绪。

在反重力主窗口发出的用户消息会同步到右侧对应会话。主窗口回退后，右侧也会收起已回退的消息。如果正在右侧查看该会话，被回退的那一轮原文会放回草稿。

跨会话消息通过反重力的文本发送接口投递。文字、引用、贴纸说明和文本附件片段会随消息送达，图片显示附件信息。气泡下方会显示投递状态。若显示「送达未确认」，可以打开原会话核对。

在气泡的表情栏里可以对这条回复给反馈。喜欢和不喜欢可以互换，再点一次可撤销。当前反重力会话支持时，Codex 聊控台通过 MCP Apps 的上下文接口把评价交给下一轮；跨会话投递会把评价随下一条消息带给原会话。重答、解释、展开和复核会引用选中的回复。从输入框的反馈表情页操作时，优先使用您引用的消息，其次是当前会话最近的回复。

## 在聊天里直接使用 Codex

在目标聊天会话里说明任务，助手可以按任务选 Codex 的沙箱与审批策略。开启「跨会话发送与任务回执」后，审批会唤起原会话里的助手，处理结果显示在原卡片上。派单时说「这轮我来审批」即可亲审。Codex 的提问仍可以在气泡里回答。关联线程显示为搭档头像旁的卫星，悬停可看名称，点击进入子会话，再点头像返回。任务失败或连接异常时，点回执旁的红色叹号可查看原因和执行记录。

Windows 上，每条新的 Codex 审批或提问到达时会播放一次系统通知音。关闭面板时也能听到，刷新或切换会话不会重播。

在 Codex 任务消息上点「等一下」会请求中断正在运行的那一轮。展开、复核和其他补充直接交给原 Codex 轮次。任务已结束时，点重答或继续会恢复原 Codex 会话并追加一轮。在任务上点喜欢或不喜欢，评价会随该 Codex 会话的下次补充或续答一起送入。

Codex 发来本轮累计 diff 后，派单消息上方会显示文件清单和增删行数。同一聊天里的多个任务按派单顺序各自更新。普通文件行用蓝底，新增用绿色，删除用玫红色，悬停可查看文件状态。点文件行可在悬浮面板查看逐行改动，关掉面板后，刚看过的文件仍以较亮的同色边缘标出。长文件在哪一侧还有内容，那一侧边缘的代码就会渐隐，滚到尽头便恢复清晰。差异正文只在本机保存，打开文件时按需加载，清空该聊天时一并清除。

反重力拿到派单编号后就可以结束这一轮，Codex ChatOps 继续在本地接收 Codex 的事件。任务完成、失败、中断或连接意外断开时，后台组件会把状态、Codex 的最后回复和已有的执行依据直接发回原来的反重力会话。原会话可以据此验收，聊天面板可以一直关着。后台组件离线期间，回执保存在派单聊天，组件就绪后自动补送。若宿主是否收件无法确认，气泡会显示「回执送达未确认」，避免自动重发触发第二轮验收。

运行中的 Codex 连接由派单的 Codex ChatOps MCP 服务持有，重启该服务会断开连接。桌面端另行启动的私有进程可用原有日志审计入口。实时订阅需要该运行实例提供官方共享端点。[Codex App Server 协议](https://learn.chatgpt.com/docs/app-server)
