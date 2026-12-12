**English** | [简体中文](./README.zh-CN.md)

# Codex ChatOps (`codex-chatops`)

A global Antigravity plugin (current release: **`v0.1.0`**) that pairs a cyber-partner sidebar chat room with strict architecture review guardrails and an end-to-end Codex task overseer workflow.

> [!WARNING]
> **Release Notice (`v0.1.0`)**: Light / Day theme is **not adapted yet**. `v0.1.0` only supports Dark theme visuals; Light theme support is planned for a future release.

## Install and open the sidebar

Use **Antigravity App** for the sidebar and [background delivery](https://antigravity.google/docs/sidecars/). The host must be able to run `python` (3.11+ with pip) from its own PATH. A shell alias for `python3` won't reach MCP, hooks or the sender. Codex tasks require a local [Codex CLI](https://learn.chatgpt.com/docs/cli) with App Server. The UI is prebuilt.

1. From a trusted copy of this version, in the directory containing `plugin.json`, run these commands in PowerShell or a POSIX shell. Setup uses pip to install the plugin's dependencies in its persistent data directory.

   ```sh
   python -B chat-app/launch.py --setup
   agy plugin install "$PWD"
   agy plugin list --json
   ```

   Without `agy`, use the [manual installation](https://antigravity.google/docs/plugins/) instead. Place the plugin at `~/.gemini/config/plugins/codex-chatops/plugin.json` with its sibling files and folders. Run setup once from that directory. Use only one installation method.

2. In **Customizations → Installed**, enable **Codex ChatOps**. Ask Antigravity “Open Codex ChatOps and check my Codex connection and receipts. Don't start a task.” This uses `chatops_chat` and `chatops_codex_info`. In **⋯ → Settings → Runtime environment**, check the detected path or try the full path to your trusted executable. **Check connection** tests the current input. **Save path** applies it to future tasks. Save an empty field to restore discovery.
3. In **Collaboration workflow**, choose who reviews new requests. The assistant reviews within your authorization by default. Choose yourself for manual approvals. Enable **Cross-conversation delivery & receipts** if you want automatic wakeups. Until the sender is online, check approval cards and results in the sidebar. Try a first task asking Codex to read the project's README in `read-only` mode and summarize the build steps.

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

## Diagnostics and optional features

If the panel won't open, check the installed copy from any directory. For a different install location, use the `path` from `agy plugin list --json`.

```sh
python -B -S "$HOME/.gemini/config/plugins/codex-chatops/chat-app/launch.py" --doctor
```

- A nonzero exit means a check failed. Read `issues`, compare `python_on_path` with `python`, and use the printed `setup_command` for missing dependencies. Running the check with `python3` can diagnose a missing `python` command. The host still needs `python`. No task is dispatched and no packages are installed by this check.
- For sign-in, run the printed `login_command` in PowerShell on Windows or a terminal on macOS/Linux. Check again for actual model IDs and reasoning levels. The saved path overrides `CODEX_EXE` and automatic detection. On Windows select the native `codex.exe`. Compare `codex_home` with the account and history location you expect.
- An enabled, offline sender reports its `logs` directory under `sender`. Check the host's `codex-chatops/chat-sender` sidecar and its logs. Antigravity supplies `agentapi` and the host session. Don't launch the sender yourself. A disabled sender is optional.
- Permission mismatch or a busy native thread stops dispatch before the turn. Check project permissions or continue in the owning client. If an outcome or delivery is **unconfirmed**, inspect the original thread before retrying. An accepted delivery does not prove that someone read it.
- Windows with Python 3.13 is the primary environment. Only CLI diagnostics have been checked on Ubuntu under WSL. macOS and Linux app integration remain unverified. File dialogs need Tk and a graphical session. The desktop wake action for `dispatch --project` and notification sounds are Windows-only.

### Optional features
- **UI Bundle (Optional, only needed when editing frontend sources)**: A prebuilt bundle is committed at `chat-app/dist/chat-app.html`. To rebuild from source:
  ```bash
  cd chat-app/ui
  npm install
  npm run build
  ```
- **UI Localization**: The chat panel automatically follows your system/host language (`English` or `简体中文`), and can be switched live under **⋯ → Settings → Language**.
- **Sticker Library (Optional)**: Defaults to `<PLUGIN_DATA>/stickers`, or override with `CHATOPS_STICKER_LIBRARY` (thumbnails/downloads cached under `<library>/.cache`).
- **Local Voice Synthesis (Optional)**: Requires a local GPT-SoVITS runtime and weights under `<PLUGIN_DATA>/voice-runtime`, plus `ffmpeg` on `PATH` (or `FFMPEG_PATH` env var).

## Repository Layout

- `rules/AGENTS.md`: Antigravity/Codex integration contract. `presets/overseer.md`: editable default coordination, model-selection and review policy.
- `rules/chat-persona.md`: Default conversational persona.
- `skills/meme-stickers/SKILL.md`: On-demand sticker selection, reaction, and library management workflow.
- `mcp_config.json` & `chat-app/`: Sidebar chat MCP server (`codex-chatops_chat` / `chatops_chat`) supporting multi-bubble delivery, stickers, message favorites, optional voice narration, and EN/ZH UI localization. Click the avatar to customize display name, avatar, background, narration speed, sticker enthusiasm, and persona.
- `skills/codex-overseer/SKILL.md`: Native event-driven Codex dispatch, session log auditing, diff/plan review, and rejection prompts.
- `skills/codex-overseer/references/review-checklist.md`: Common Codex shortcuts & architecture smells checklist.
- `skills/codex-overseer/scripts/parse_codex_session.py` reads Codex history and drives App Server. It uses `CODEX_HOME` (default `~/.codex`) and honors `CODEX_SQLITE_HOME` for the index. For an index in a custom location set `CODEX_STATE_DB` to the full file path.
  - `projects`: List saved local Codex Desktop projects and working directories.
  - `list` queries the local `state_5.sqlite` index for active and archived sessions.
  - `inspect` reads plain and Zstandard-compressed rollouts. `--since-bytes` counts uncompressed JSONL bytes. Python below 3.14 uses `backports.zstd` from setup.
  - `dispatch --project` opens a new desktop session. `dispatch --thread` targets a UUID, unique prefix or `latest --cwd <exact-project-directory>`. Check the destination with `--dry-run`.
  - `spawn` / `events` / `watch`: Stream or audit structured execution events from Codex App Server or disk logs.

## Switching & Managing Conversations

Click any thread in the **Conversations** drawer to inspect history, stage quotes, or attach files per conversation. Click **Back to current** to return to the active host conversation.

Use **＋ New** to start a fresh thread in the current project. Hovering (or focusing) any conversation row slides out icon-only **Archive / Unarchive** and **Delete** actions on the right. Archived conversations move to the **Archived** filter; host-side archival and deletion sync automatically.

Cross-conversation sending and background Codex receipt wakeup require enabling **Cross-conversation delivery & receipts** once in **⋯ → Settings** ([Antigravity Sidecar docs](https://antigravity.google/docs/sidecars)).

## Updating

Finish active tasks before updating. Keep the name `codex-chatops` and back up the `data_dir` shown by the doctor. [Antigravity replaces the plugin source](https://antigravity.google/docs/build-plugins/) on update. The workflow, profile, history, tasks and runtime settings live in `PLUGIN_DATA`. Keep any external sticker library separately.

Update through the original installation method. Run `--setup` from the new version when Python or dependencies change **including this update for compressed history**. Runtimes are separated by Python ABI, platform and requirements. Reload MCP and the enabled sender together and rerun `--doctor`. Migration keeps task IDs. A restart closes owned connections. Recovery reads finished native turns where identifiable and marks other abandoned jobs unconfirmed. It never resubmits them. Clearing ordinary chat retains tasks, approvals, receipts and diffs.

## Using Codex Directly in Chat

Use **＋ → Reference project** to filter projects by name or path, or pick a local folder. Expand the workflow editor for long instructions. Switching settings tabs keeps your draft. Restoring the preset replaces the draft instructions and takes effect only after saving.

Click the delivery indicator or error icon on a task receipt to see the execution log. Expand **Task and thread IDs** to copy job, thread or turn IDs. Retry only rereads the log. After a service restart, the view shows the evidence saved with the receipt.

Open **⋯ → Settings → Collaboration workflow** to customize delegation, model selection, verification and feedback. The default preset retains the Codex overseer workflow. Reply location (sidebar or Antigravity's native chat), the default reviewer for new tasks, and the context reminder threshold can be configured independently. These settings are stored in `PLUGIN_DATA/workflow.json`, not the installation directory. The next agent invocation receives the updated policy; running tasks retain their existing permissions and reviewer. See [architecture and migration plan](docs/architecture.md).

Describe a task in any Codex ChatOps chat thread to dispatch Codex with explicit sandbox and approval settings. Linked Codex subthreads appear as orbiting satellites beside the avatar; click to inspect child transcripts and click again to return. Live turn diffs appear as collapsible file cards above dispatch bubbles, opening into a scrollable inline diff viewer with edge-fade indicators.
