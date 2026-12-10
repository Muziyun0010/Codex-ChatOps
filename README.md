**English** | [简体中文](./README.zh-CN.md)

# Codex ChatOps (`codex-chatops`)

A global Antigravity plugin (current release: **`v0.1.0`**) that pairs a cyber-partner sidebar chat room with strict architecture review guardrails and an end-to-end Codex task overseer workflow.

> [!WARNING]
> **Release Notice (`v0.1.0`)**: Light / Day theme is **not adapted yet**. `v0.1.0` only supports Dark theme visuals; Light theme support is planned for a future release.

## Preview (Dark Theme)

| Cyber Sidebar & Slash Composer | Layered Profile & Persona Drawer |
| :---: | :---: |
| <img src="./assets/preview-chat-composer.webp" alt="Codex ChatOps sidebar chat room with dot-matrix backdrop and slash composer" width="360" /> | <img src="./assets/preview-profile-settings.webp" alt="Layered glass profile, avatar, and persona settings drawer" width="360" /> |

| Codex Approvals, Diff Summary & Overseer Reply | Codex Sub-thread Execution Trace |
| :---: | :---: |
| <img src="./assets/preview-codex-approvals.webp" alt="Inline Codex approval prompts, edited file diff pill, and assistant wrap-up" width="360" /> | <img src="./assets/preview-codex-subthread.webp" alt="Codex sub-thread live progress and delivery summary" width="360" /> |

| Dark Theme Chat |
| :---: |
| <img src="./assets/preview-dark-chat.webp" alt="Codex ChatOps conversation with a dark dot-matrix background and blue chat bubbles" width="360" /> |

## Prerequisites & Setup

- **Python 3.11+ (Required)**: Ensure `python` is available on the host's `PATH`. From the plugin directory, install its isolated dependencies:
  ```bash
  python chat-app/launch.py --setup
  ```
  Dependencies are installed under the persistent plugin data directory, not into the system Python. Existing working installations can keep using their current dependencies. Run `python chat-app/launch.py --doctor` or open **Settings → Runtime environment** to inspect the interpreter, dependencies and Codex path.
- **UI Bundle (Optional, only needed when editing frontend sources)**: A prebuilt bundle is committed at `chat-app/dist/chat-app.html`. To rebuild from source:
  ```bash
  cd chat-app/ui
  npm install
  npm run build
  ```
- **UI Localization**: The chat panel automatically follows your system/host language (`English` or `简体中文`), and can be switched live under **⋯ → Settings → Language**.
- **Sticker Library (Optional)**: Defaults to `<PLUGIN_DATA>/stickers`, or override with `CHATOPS_STICKER_LIBRARY` (thumbnails/downloads cached under `<library>/.cache`).
- **Codex Coordination (Core)**: Requires Codex CLI / App Server installed and signed in locally (desktop state & transcripts read from `~/.codex/`).
- **Local Voice Synthesis (Optional)**: Requires a local GPT-SoVITS runtime and weights under `<PLUGIN_DATA>/voice-runtime`, plus `ffmpeg` on `PATH` (or `FFMPEG_PATH` env var).

## Repository Layout

- `rules/AGENTS.md`: Antigravity/Codex integration contract. `presets/overseer.md`: editable default coordination, model-selection and review policy.
- `rules/chat-persona.md`: Default conversational persona.
- `skills/meme-stickers/SKILL.md`: On-demand sticker selection, reaction, and library management workflow.
- `mcp_config.json` & `chat-app/`: Sidebar chat MCP server (`codex-chatops_chat` / `chatops_chat`) supporting multi-bubble delivery, stickers, message favorites, optional voice narration, and EN/ZH UI localization. Click the avatar to customize display name, avatar, background, narration speed, sticker enthusiasm, and persona.
- `skills/codex-overseer/SKILL.md`: Native event-driven Codex dispatch, session log auditing, diff/plan review, and rejection prompts.
- `skills/codex-overseer/references/review-checklist.md`: Common Codex shortcuts & architecture smells checklist.
- `skills/codex-overseer/scripts/parse_codex_session.py`: Zero-dependency Python bridge for reading `~/.codex/state_5.sqlite` and `rollout-*.jsonl` or driving the Codex App Server:
  - `projects`: List saved local Codex Desktop projects and working directories.
  - `list`: Read-only query against `~/.codex/state_5.sqlite` for active and archived sessions.
  - `inspect`: Parse `rollout-*.jsonl` by UUID, prefix, or `latest` (supports `--since-bytes` and `--tools`).
  - `dispatch --project` / `dispatch --thread`: Open a new desktop session or enqueue onto an existing desktop thread.
  - `spawn` / `events` / `watch`: Stream or audit structured execution events from Codex App Server or disk logs.

## Switching & Managing Conversations

Click any thread in the **Conversations** drawer to inspect history, stage quotes, or attach files per conversation. Click **Back to current** to return to the active host conversation.

Use **＋ New** to start a fresh thread in the current project. Hovering (or focusing) any conversation row slides out icon-only **Archive / Unarchive** and **Delete** actions on the right. Archived conversations move to the **Archived** filter; host-side archival and deletion sync automatically.

Cross-conversation sending and background Codex receipt wakeup require enabling **Cross-conversation delivery & receipts** once in **⋯ → Settings** ([Antigravity Sidecar docs](https://antigravity.google/docs/sidecars)).

## Updating

Wait for active Codex tasks to finish before updating or restarting the plugin. Preserve the plugin name and its data directory. Use Antigravity's plugin installation/update mechanism to replace the source, then run the setup command if the dependency requirements changed. Dependency directories are keyed by interpreter ABI, platform and requirements, without overwriting the previous runtime. Workflows, profile, local history, independent task records and runtime settings stay under `PLUGIN_DATA`. Before the first update to the separate task store, finish active tasks and reload both MCP and the sender sidecar. Existing task IDs are retained during migration. Normal MCP shutdown closes its own Codex connections; results without a terminal event are marked unconfirmed. Running tasks do not resume across MCP restarts. Clearing ordinary chat retains Codex tasks, approvals, receipts and diffs.

## Using Codex Directly in Chat

Open **⋯ → Settings → Collaboration workflow** to customize delegation, model selection, verification and feedback. The default preset retains the Codex overseer workflow. Reply location (sidebar or Antigravity's native chat), the default reviewer for new tasks, and the context reminder threshold can be configured independently. These settings are stored in `PLUGIN_DATA/workflow.json`, not the installation directory. The next agent invocation receives the updated policy; running tasks retain their existing permissions and reviewer. See [architecture and migration plan](docs/architecture.md).

Describe a task in any Codex ChatOps chat thread to dispatch Codex with explicit sandbox and approval settings. Linked Codex subthreads appear as orbiting satellites beside the avatar; click to inspect child transcripts and click again to return. Live turn diffs appear as collapsible file cards above dispatch bubbles, opening into a scrollable inline diff viewer with edge-fade indicators.
