[English](./README.md) | **简体中文**

# 赛博监工 (`codex-chatops`)

面向 Antigravity 与 Codex 协作的全局插件（当前发布版本：**`v0.1.0`**）：提供派单、子线程、审批、架构审查和任务回执，以及可配置的聊天界面。

> [!WARNING]
> **版本说明（v0.1.0）**：当前 `v0.1.0` **尚未做白天/浅色主题适配**，现阶段仅完成深色主题（Dark）视觉适配；浅色主题支持将在后续版本补齐。

## 安装并打开侧栏

侧栏和[后台投递](https://antigravity.google/docs/sidecars/)使用 **Antigravity App**。宿主的 PATH 里要有带 pip 的 `python`（3.11+）。终端中给 `python3` 取的别名对 MCP、钩子和投递组件无效。派单还需本机的 [Codex CLI](https://learn.chatgpt.com/docs/cli) 和 App Server。普通用户无需安装 Node。

1. 在您信任的这版源码中，进入包含 `plugin.json` 的目录，用 PowerShell 或 macOS/Linux 终端执行以下命令。第一条命令通过 pip 把依赖装到插件的持久化数据目录。

   ```sh
   python -B chat-app/launch.py --setup
   agy plugin install "$PWD"
   agy plugin list --json
   ```

   没有 `agy` 时，走[官方手动安装](https://antigravity.google/docs/plugins/)即可。将完整插件放到 `~/.gemini/config/plugins/codex-chatops/`，确认该层直接包含 `plugin.json`，在此目录运行一次上面的 `--setup`。两种安装方式任选其一。

2. 在反重力 **Customizations → Installed** 中确认已启用 **Codex ChatOps**。在主窗口说「打开赛博监工，检查 Codex 登录、可用模型和回执设置，不派单」。这会用到 `chatops_chat` 和 `chatops_codex_info`。在侧栏「⋯ → 插件设置 → 运行环境」查看自动识别的路径，必要时填入您信任的可执行文件绝对路径。「检查连接」试用当前输入，「保存路径」对后续任务生效。清空并保存可恢复自动检测。
3. 在「协作工作流 → 新任务审批人」选择由谁审批。默认由反重力助手按您的授权审查，需要亲审时选「用户本人」。需要自动唤起原会话时，开启「跨会话发送与任务回执」。组件未上线前请在侧栏查看审批卡片和结果。第一次可试「让 Codex 以只读权限阅读当前项目的 README，概括构建步骤」。

## 界面预览（深色主题）

| 赛博点阵侧边栏与指令输入 | 玻璃拟态资料与人设抽屉 |
| :---: | :---: |
| <img src="./assets/preview-chat-composer.webp" alt="赛博监工侧边栏点阵背景、聊天气泡与斜杠指令输入框" width="360" /> | <img src="./assets/preview-profile-settings.webp" alt="个人资料、头像星环、背景与人设设置抽屉" width="360" /> |

| Codex 审批流、改动摘要与监工验收 | Codex 子会话执行轨迹 |
| :---: | :---: |
| <img src="./assets/preview-codex-approvals.webp" alt="Codex 沙箱审批气泡、已编辑文件摘要条与搭档验收回复" width="360" /> | <img src="./assets/preview-codex-subthread.webp" alt="Codex 子会话实时进展与功能交付清单" width="360" /> |

| 深色主题聊天 |
| :---: |
| <img src="./assets/preview-dark-chat.webp" alt="小狼的深色聊天界面，点阵背景与蓝色气泡" width="360" /> |

## 排障与可选功能

如果面板打不开，在任意目录运行下面的命令检查已安装版本。安装位置不同时，使用 `agy plugin list --json` 返回的 `path`。

```sh
python -B -S "$HOME/.gemini/config/plugins/codex-chatops/chat-app/launch.py" --doctor
```

- **启动失败**时先看 `issues`。检查 `python_on_path` 和 `python`，缺依赖时用输出的 `setup_command`。只有 `python3` 的环境可先用它跑诊断，宿主启动仍需 `python`。诊断失败会返回非零退出码，检查过程不安装软件、不派单。
- **未登录**时，在 Windows PowerShell 或 macOS/Linux 终端运行输出的 `login_command`，再检查真实模型 ID 和推理档。保存的路径优先于 `CODEX_EXE` 和自动检测。Windows 请选择实际的 `codex.exe`。账户或历史不对时，核对 `codex_home`。
- **后台已开启但未上线**时，查看 `sender.logs` 指向的宿主日志和 `codex-chatops/chat-sender` 组件状态。反重力负责提供 `agentapi` 和会话环境，无需手动启动 Sidecar。未开启后台投递仍能使用侧栏。
- **未启动**时按提示检查项目权限，或回到持有写入锁的原客户端。**结果未确认**或**送达未确认**时先核对原线程，避免重复执行。「已送达」表示接口接收成功。
- **平台范围**以 Windows、Python 3.13 为主。WSL Ubuntu 只核过命令行诊断，macOS、Linux 宿主尚未验收。文件选择器需要 Tk 和图形会话。`dispatch --project` 的桌面唤醒和通知音仅支持 Windows。

### 可选功能

- **前端界面构建（可选，修改 UI 源码时使用）**：仓库已内置打包产物 `chat-app/dist/chat-app.html`。如需重新构建前端：
  ```bash
  cd chat-app/ui
  npm install
  npm run build
  ```
- **表情包图库（可选）**：默认读取 `<PLUGIN_DATA>/stickers`，也可通过环境变量 `CHATOPS_STICKER_LIBRARY` 指定自定义图库目录（缓存位于 `<图库目录>/.cache`）。
- **本地语音合成与播报（可选）**：如需启用语音播报，需在 `<PLUGIN_DATA>/voice-runtime` 准备本地 GPT-SoVITS 推理环境与模型权重，并确保 `ffmpeg` 在系统 `PATH` 中（或通过环境变量 `FFMPEG_PATH` 指定可执行文件路径）。
  在 `<PLUGIN_DATA>/silverwolf-pronunciations.json` 可追加或覆盖整词读音，例如 `{"长上下文":["chang2","shang4","xia4","wen2"]}`。每字一个带声调数字的音节（轻声为 5），最少两个汉字。保存文件后由下一次启动的语音进程读取，不更改显示文字。

## 目录内容

- `rules/AGENTS.md` 定义反重力与 Codex 的集成协议；`presets/overseer.md` 保存默认监工工作流，用户可在设置中修改策略。
- `rules/chat-persona.md` 提供日常对话的默认人设。
- `skills/meme-stickers/SKILL.md`：按需加载的表情包选图、验图、发图与自主养库工作流，默认使用 `~/.gemini/antigravity/plugin_data/codex-chatops/stickers`（支持 `CHATOPS_STICKER_LIBRARY` 覆盖）。
- `mcp_config.json` 和 `chat-app/` 提供侧边栏聊天室（`codex-chatops_chat` / `chatops_chat`），支持逐条短气泡、表情包、语音播报、侧栏回复与中/英界面语言切换。点头像进入「编辑资料」，可以修改显示名、头像和日常人设。人设从保存后的下一轮对话开始生效。
- `skills/codex-overseer/SKILL.md`：涵盖原生事件派单、会话记录审计、方案与代码审查，以及编写派活单和打回指令。
- `skills/codex-overseer/references/review-checklist.md`：Codex 常见偷懒与架构坏味道对照清单。
- `skills/codex-overseer/scripts/parse_codex_session.py` 负责历史审计与 App Server 操作。读取 `CODEX_HOME`（默认 `~/.codex`），索引目录可用 `CODEX_SQLITE_HOME` 指定。自定义索引文件可用 `CODEX_STATE_DB` 指定完整路径。
  - `projects`：列出 Codex 桌面端已保存的本机项目、项目 ID 和工作目录。
  - `list` 只读查询 `state_5.sqlite`，按项目列出活跃与归档会话。
  - `inspect` 按 UUID、前缀或 `latest` 解析 `.jsonl` 和 `.jsonl.zst` 记录。`--since-bytes` 以解压后的字节数为准，`--tools` 显示工具调用。Python 3.14 以下由 `--setup` 安装 `backports.zstd`。
  - `dispatch --project`：按项目名或 ID 新开桌面会话并发送工单，返回会话链接和线程 ID。多目录项目可用 `--cwd` 选择登记目录。
  - `dispatch --thread` 将工单发到已有会话，用 UUID、唯一前缀或 `latest --cwd <准确项目目录>` 定位。可先用 `--dry-run` 核对目标。
  - `spawn` 通过本机 Codex app-server 启动或续接非交互任务，在同一连接输出结构化执行事件。
  - `events <线程 UUID>` 通过官方共享 app-server 订阅已加载线程，显示订阅后的事件。审批由原客户端处理。
  - `watch` 按字节偏移等候旧会话日志中的回复或结束标记，供历史审计使用。

## 在赛博监工里切换会话

在聊天页的会话列表点选一段记录，输入、引用和附件都跟随选中的会话。点「回到当前对话」可继续和左侧宿主会话聊天。

在「会话 → ＋ 新会话」可以沿用当前项目新开一段空对话，右侧会自动切过去。悬停会话行会向左侧滑出归档/取消归档与删除图标，归档记录移入右侧「已归档」，左侧归档或删除也会同步反映。左侧删除后，赛博监工会在反重力确认删除时清理对应的聊天记录和文件改动详情。

当前宿主会话可以直接发消息。要向其他会话发送消息，或让 Codex 的回执自动唤起反重力，请在赛博监工右上角的「⋯ → 插件设置」开启「跨会话发送与任务回执」。也可以从所选会话输入框下方打开设置。此开关只需开启一次。[反重力 Sidecar 配置说明](https://antigravity.google/docs/sidecars)

悬停自己的消息，点青色撤回键可以把原文放回草稿。消息还在排队时，只取消选中的输入，后面的消息继续排队。撤回已读消息会让反重力把对话退到该轮之前，保留文件改动。合并投递的几条气泡会一起撤回。操作反重力里的消息需要 Codex ChatOps 后台就绪。

在反重力主窗口发出的用户消息会同步到右侧对应会话。主窗口回退后，右侧也会收起已回退的消息。如果正在右侧查看该会话，被回退的那一轮原文会放回草稿。

跨会话消息通过反重力的文本发送接口投递。文字、引用、贴纸说明和文本附件片段会随消息送达，图片显示附件信息。气泡下方会显示投递状态。若显示「送达未确认」，可以打开原会话核对。

在气泡的表情栏里可以对这条回复给反馈。喜欢和不喜欢可以互换，再点一次可撤销。当前反重力会话支持时，赛博监工通过 MCP Apps 的上下文接口把评价交给下一轮；跨会话投递会把评价随下一条消息带给原会话。重答、解释、展开和复核会引用选中的回复。从输入框的反馈表情页操作时，优先使用您引用的消息，其次是当前会话最近的回复。

## 更新插件

更新前先结束活动任务，保留插件名 `codex-chatops`，备份诊断中 `data_dir` 指向的数据目录。[宿主更新会替换插件源码](https://antigravity.google/docs/build-plugins/)，工作流、资料、聊天历史、独立任务记录和运行环境配置保存在 `PLUGIN_DATA`。外置图库需另行保留。

沿用原安装方式更新。更换 Python 或依赖清单变化时，从新版目录重新运行 `--setup`，**本次新增压缩历史依赖也需要这一步**。运行库按 Python ABI、系统与依赖清单分开存放。然后一并重载 MCP 和已启用的 Sidecar，再跑 `--doctor`。迁移保留任务 ID。重启会关闭本服务持有的连接，失联任务能匹配原生终态时恢复回执，其余标为结果未确认，不自动重派。

## 在聊天里直接使用 Codex

用「＋ → 引用项目」按名称或目录筛选本机项目，也能直接选文件夹。工作流编辑页可展开长指令，在设置页签之间切换会保留未保存的输入。「恢复预设」只替换编辑中的指令，保存后才生效。

点任务回执的送达标记或异常提示可以查看执行记录，展开「任务与线程编号」可复制派单、线程和轮次 ID。记录读取失败时，「重试」只重读记录。服务重启后仅展示持久化的回执证据。

在「⋯ → 插件设置 → 协作工作流」可以编辑分工、派单、模型选择、审查、验收及反馈规则。原赛博监工工作流作为默认预设保留。默认回复位置（聊天侧栏或反重力主窗）、新任务审批人和上下文提醒阈值可分别配置。自定义内容保存在 `PLUGIN_DATA/workflow.json`，不写入插件源码。配置在下一次 Agent 调用生效，不影响已经运行的任务和授权。详见 [架构与迁移说明](docs/architecture.md)。

在目标聊天会话里说明任务，助手可以按任务选 Codex 的沙箱与审批策略。开启「跨会话发送与任务回执」后，审批会唤起原会话里的助手，处理结果显示在原卡片上。派单时说「这轮我来审批」即可亲审。Codex 的提问仍可以在气泡里回答。关联线程显示为搭档头像旁的卫星，悬停可看名称，点击进入子会话，再点头像返回。任务失败或连接异常时，点回执旁的红色叹号可查看原因和执行记录。

Windows 上，每条新的 Codex 审批或提问到达时会播放一次系统通知音。关闭面板时也能听到，刷新或切换会话不会重播。

在 Codex 任务消息上点「等一下」会请求中断正在运行的那一轮。展开、复核和其他补充直接交给原 Codex 轮次。任务已结束时，点重答或继续会恢复原 Codex 会话并追加一轮。在任务上点喜欢或不喜欢，评价会随该 Codex 会话的下次补充或续答一起送入。

Codex 发来本轮累计 diff 后，派单消息上方会显示文件清单和增删行数。同一聊天里的多个任务按派单顺序各自更新。普通文件行用蓝底，新增用绿色，删除用玫红色，悬停可查看文件状态。点文件行可在悬浮面板查看逐行改动，关掉面板后，刚看过的文件仍以较亮的同色边缘标出。长文件在哪一侧还有内容，那一侧边缘的代码就会渐隐，滚到尽头便恢复清晰。差异正文只在本机保存，打开文件时按需加载。清空普通聊天不会清除 Codex 任务、审批、回执和 diff。

反重力拿到派单编号后就可以结束这一轮，Codex ChatOps 继续在本地接收 Codex 的事件。任务完成、失败、中断或连接意外断开时，后台组件会把状态、Codex 的最后回复和已有的执行依据直接发回原来的反重力会话。原会话可以据此验收，聊天面板可以一直关着。后台组件离线期间，回执保存在派单聊天，组件就绪后自动补送。若宿主是否收件无法确认，气泡会显示「回执送达未确认」，避免自动重发触发第二轮验收。

运行中的 Codex 连接由派单的 Codex ChatOps MCP 服务持有，重启该服务会断开连接。桌面端另行启动的私有进程可用原有日志审计入口。实时订阅需要该运行实例提供官方共享端点。[Codex App Server 协议](https://learn.chatgpt.com/docs/app-server)
