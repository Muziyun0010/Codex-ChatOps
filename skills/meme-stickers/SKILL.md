---
name: meme-stickers
description: >-
  日常聊天、吐槽、轻反馈及轻松聊技术/验收时，顺手贴表情（reaction）、发表情包气泡，或在设置允许时按需搜图入库。写给 Codex 的派活单与文档不用。
---

# 表情包与贴表情规范

图库：默认 `~/.gemini/antigravity/plugin_data/codex-chatops/stickers`（可通过环境变量 `CHATOPS_STICKER_LIBRARY` 指定自定义目录）｜缓存：`<图库目录>/.cache`

## 1. 原则
- 贴表情和发表情包的频率以用户在聊天资料里选的「表情积极度」为准。以下是「适中」档的默认用法。
- 把贴表情和表情包当成**日常标点、点头和语气缓冲垫**，闲聊、吐槽、审稿挑刺、验收都能顺手用。
- 靠**不连发同一张、不每句机械盖章**保自然，不靠“少发”保自然。
- 仅在搭档**情绪低落/认真走心**或**急着救火卡死**时停用搞笑图。

## 2. 三种动作
- **贴表情（`reaction`）**：短确认、致谢、测试消息直接贴完收尾；觉得有意思、赞同、看乐子时也随时顺手贴。调 `chatops_chat` 省略 `bubbles`，传 `reaction: {"sticker_id": "<id>"}`。用逐字 `user_message` 关联本轮原话，或在 `reaction` 中指定 `message_id`。
- **发图气泡（`bubbles[].sticker_id`）**：用来缓和挑刺、补神态、顶半句话或顺手接梗，直接传 `{"sticker_id": "<id>", "delay_ms": 360}`。右侧已发完的内容左侧不复述，仅在需要长交付或文件链接时补充。左侧主窗偶发发图时，拷到会话 artifact `stickers/` 再 Markdown 嵌入。绝不写 `[表情包]` 或裸链接。
- **现搜入库（受设置控制）**：
  - 设置关闭 → 仅用本地图库，不联网搜图。
  - 设置开启（默认）→ 明确缺对味画面，或同类图刚用过不想连发时，直接 `search_web` 找清晰图 → 存 `.cache\<id>.<ext>` → `read_file` 验图 → 写 `<collection>\meta.json` 并更新 `index.json`（`count`/`vibe_count`/`revision + 1`）后发出。

## 3. 常用速查（找新导入/全量图再读 `index.json`）
- 认可/得意：`ryo-thumb`、`sw-cool`
- 抓包/嫌弃/打回：`sw-point`、`sw-thumbsdown`、`marcille-grimace`
- 疑惑/问号：`herta-question`
- 偷笑/看乐子：`herta-giggle`
- 尴尬/自嘲/崩溃：`bocchi-blank`、`marcille-scream`
- 不满/炸毛：`fern-pout`、`sw-angry`
- 轻反馈（纯 `reaction`）：`feedback-approve`、`feedback-question`、`feedback-pause`、`feedback-continue`、`feedback-review`
