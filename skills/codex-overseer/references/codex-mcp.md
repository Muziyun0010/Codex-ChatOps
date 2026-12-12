# 独立 Codex MCP 入口

`codex-mcp.json` 提供宿主无关的 stdio 服务，复用银狼现有 `CodexTasks` 和 Codex App Server 协议。它不启动聊天面板、宿主会话管理或消息投递 Sidecar，也不复制 Codex 原生历史。

通过本地执行器标准插件网关发现 `codex` 的工具并调用。初始工作目录由客户端授权的 MCP roots 限定。`codex_projects` 查项目；`codex_threads` 查指定项目的原生线程；`codex_thread_messages` 读具体线程的消息。新任务用 `codex_start` 指定项目绝对路径与任务目标；续聊传原生 `resume_thread`。省略 `sandbox`、`approval_policy` 时沿用 Codex 原生配置；仅按实际授权覆盖。通过 `codex_events` 的 `effective_permissions` 核对原生启动或续聊返回的实际权限。MCP roots 不替代 Codex 自己的沙箱和审批。

用 `codex_events` 取得同一连接的任务事件，后续传返回的 `cursor`，结束以 `done` 和原生终止事件为准。`codex_control` 向活动轮次反馈或中断；审批先读 `pending` 的原始请求，只把用户实际决定通过 `codex_answer` 送回。审查实际文件变化用执行器现有 Git diff 工具。设计目标见同目录 `code-goals.md`。

保持网关同一 owner 和会话，直到活跃任务结束。关闭连接会回收自有 Codex 进程；原生历史仍可读取，未完成任务不会自动重新执行。当前没有向 ChatGPT 主动推送事件的机制，需通过工具接收；反重力端原有聊天回执仍由其自己的服务负责。
