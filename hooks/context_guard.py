"""Apply saved collaboration/profile changes and optional context reminders.

Context warnings use user-only markdown via
`systemMessage: ""` + `metadata.user_markdown`, and only checks on turn start
(`invocationNum == 1`).
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "chat-app"))
from runtime_paths import plugin_data_dir
from storage import atomic_write
from workflow_config import load_workflow, workflow_instruction

MAX_STATE_ENTRIES = 100
PROFILE_PREFIX = "[codex-chatops "
PERSONA_PREFIX = PROFILE_PREFIX + "chat-persona "
STICKER_SEARCH_PREFIX = PROFILE_PREFIX + "auto-search-stickers "
STICKER_ENTHUSIASM_PREFIX = PROFILE_PREFIX + "sticker-enthusiasm "
WORKFLOW_PREFIX = PROFILE_PREFIX + "workflow "
STICKER_PREFERENCES = {
    "low": "克制。默认用文字，简短确认也不主动贴图。只有用户明确要求或一张图能补足明显的情绪时才用。",
    "medium": "适中。遇到明显贴合的情绪、梗或轻反馈时自然用一张，其余回合用文字。",
    "high": "积极。每轮闲聊、吐槽、接梗或轻反馈都主动挑一张合适的图。找到就贴一次或发一条图片气泡，避免连发。",
}


def emit(steps: list[dict]) -> int:
    sys.stdout.write(json.dumps({"injectSteps": steps} if steps else {}))
    sys.stdout.flush()
    return 0


def resolve_transcript(hook_input: dict) -> Path | None:
    raw = str(hook_input.get("transcriptPath") or "").strip()
    if raw:
        p = Path(raw)
        if p.is_file():
            return p
    cid = str(hook_input.get("conversationId") or "").strip()
    if cid:
        p = Path.home() / ".gemini" / "antigravity" / "brain" / cid / ".system_generated" / "logs" / "transcript.jsonl"
        if p.is_file():
            return p
    return None


def reverse_steps(path: Path, kind: str, marker: bytes = b""):
    """Read matching complete transcript records, newest first, without loading the whole log."""
    kind_bytes = kind.encode("ascii")
    with path.open("rb") as stream:
        offset = stream.seek(0, os.SEEK_END)
        carry = b""
        while offset:
            size = min(131_072, offset)
            offset -= size
            stream.seek(offset)
            lines = (stream.read(size) + carry).split(b"\n")
            carry = lines.pop(0) if offset else b""
            for line in reversed(lines):
                if kind_bytes not in line or marker not in line:
                    continue
                try:
                    step = json.loads(line.decode("utf-8", errors="replace"))
                except ValueError:
                    continue
                if isinstance(step, dict) and step.get("type") == kind:
                    yield step


def latest_profile_markers(path: Path | None, prefixes: list[str]) -> dict[str, str]:
    markers = {}
    if path is not None:
        remaining = set(prefixes)
        for step in reverse_steps(path, "SYSTEM_MESSAGE", PROFILE_PREFIX.encode("ascii")):
            content = step.get("content", "")
            if not isinstance(content, str):
                continue
            prefix = next((key for key in remaining if content.startswith(key)), None)
            if prefix:
                markers[prefix] = content.split("\n", 1)[0]
                remaining.remove(prefix)
                if not remaining:
                    break
    return markers


def profile_updates(transcript: Path | None, conversation_id: str, workflow: dict) -> list[dict]:
    data_dir = plugin_data_dir()
    try:
        profile = json.loads((data_dir / "profile.json").read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        profile = {}
    if not isinstance(profile, dict):
        profile = {}
    steps = []
    level = profile.get("sticker_enthusiasm")
    if not isinstance(level, str) or level not in STICKER_PREFERENCES:
        level = "medium"
    preferences = [(STICKER_ENTHUSIASM_PREFIX, "sticker-enthusiasm", f"v1:{level}", (
        f"表情积极度：{STICKER_PREFERENCES[level]}\n"
        "用户在聊天资料里选择了这一档。用这一档决定贴表情（reaction）和发图片气泡的频率，"
        "优先于聊天人设和 meme-stickers 技能里的默认频率。仍遵循技能里的适用场景和用户的联网搜图开关。"
    ))]
    revision, instruction = workflow_instruction(workflow)
    preferences.append((WORKFLOW_PREFIX, "workflow", revision, instruction))
    search_revision = profile.get("auto_search_stickers_revision")
    if isinstance(search_revision, str) and search_revision and type(profile.get("auto_search_stickers")) is bool:
        preferences.append((STICKER_SEARCH_PREFIX, "auto-search-stickers", search_revision, (
            "允许在本地图库缺图时联网搜新图。" if profile["auto_search_stickers"]
            else "仅使用本地图库，不联网搜新图。"
        )))
    persona_revision = profile.get("persona_revision")
    prefixes = [pref[0] for pref in preferences]
    if persona_revision:
        prefixes.append(PERSONA_PREFIX)
    markers = latest_profile_markers(transcript, prefixes)
    if persona_revision:
        persona = profile.get("persona", "")
        previous = markers.get(PERSONA_PREFIX)
        marker = f"{PERSONA_PREFIX}{persona_revision}]"
        if previous != marker and (persona or previous):
            if persona:
                instruction = (
                    "用户更新了日常聊天人设。以下偏好优先于此前的人设，只用于直接面向用户的称呼、语气和短气泡。"
                    "工具权限、派单、工程操作和验收继续遵循既有规则。表情频率以用户单独设置的表情积极度为准。\n\n"
                    + persona
                )
            else:
                instruction = "用户已恢复插件默认聊天人设。请按当前聊天人设规则沟通，之前的自定义人设已替换。"
            steps.append({"systemMessage": {"systemMessage": marker + "\n" + instruction}})

    # Early invocations can arrive before the host creates a transcript.
    path = state_file_path() if transcript is None and conversation_id else None
    state = load_state(path) if path else {}
    changed = False
    for prefix, name, revision, instruction in preferences:
        marker = f"{prefix}{revision}]"
        previous = markers.get(prefix)
        if path:
            key = f"{name}:{conversation_id}"
            previous = state.get(key)
            if previous != marker:
                state[key] = marker
                changed = True
        if previous != marker:
            steps.append({"systemMessage": {"systemMessage": marker + "\n" + instruction}})
    if changed:
        save_state(path, state)
    return steps


def read_latest_context_tokens(path: Path) -> int | None:
    for step in reverse_steps(path, "PLANNER_RESPONSE"):
        total = sum(int(step.get(key) or 0) for key in ("input_tokens", "cache_read_tokens", "output_tokens"))
        if total > 0:
            return total
    return None


def state_file_path() -> Path:
    return plugin_data_dir() / "context_guard_state.json"


def load_state(path: Path) -> dict[str, str]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_state(path: Path, state: dict[str, str]) -> None:
    try:
        if len(state) > MAX_STATE_ENTRIES:
            keys = list(state.keys())[-MAX_STATE_ENTRIES:]
            state = {k: state[k] for k in keys}
        atomic_write(path, json.dumps(state, ensure_ascii=False).encode("utf-8"))
    except OSError as exc:
        print(f"Cannot save context reminder state: {exc}", file=sys.stderr)


def main() -> int:
    try:
        raw_stdin = sys.stdin.buffer.read()
        hook_input = json.loads(raw_stdin) if raw_stdin.strip() else {}
    except ValueError:
        return emit([])

    last_user = str(hook_input.get("lastUserInput") or "").strip()
    if last_user.startswith("/compact"):
        return emit([])

    transcript = resolve_transcript(hook_input)
    try:
        workflow = load_workflow(plugin_data_dir())
    except (OSError, ValueError) as exc:
        print(f"Cannot load Codex ChatOps workflow: {exc}", file=sys.stderr)
        return emit([{"systemMessage": {
            "systemMessage": "本次未能读取用户的 Codex ChatOps 工作流，不能依据旧配置自行派单或审批。",
            "metadata": {"user_markdown": "赛博监工无法读取协作配置。请运行 `--doctor` 检查 `workflow.json`。"},
        }}])
    steps = profile_updates(transcript, str(hook_input.get("conversationId") or "").strip(), workflow)
    limit = workflow["context_limit"]
    if not limit or not transcript or int(hook_input.get("invocationNum") or 1) != 1:
        return emit(steps)

    total = read_latest_context_tokens(transcript)
    if total is None:
        return emit(steps)

    cid = str(hook_input.get("conversationId") or transcript.parent.parent.parent.name)
    spath = state_file_path()
    state = load_state(spath)

    if total < limit * 0.875:
        if cid in state:
            state.pop(cid, None)
            save_state(spath, state)
        return emit(steps)

    k_str = f"{total / 1000:.1f}K"
    cliff_str = f"{limit / 1000:g}K"

    if total >= limit * 0.975:
        state[cid] = f"hard:{limit}"
        save_state(spath, state)
        msg = (
            f"> **上下文触红线（{k_str} / {cliff_str} 提醒阈值）**："
            "已接近或超过用户设定的阈值，建议压缩上下文或新开会话。"
        )
    else:
        if state.get(cid) == f"soft:{limit}":
            return emit(steps)
        state[cid] = f"soft:{limit}"
        save_state(spath, state)
        msg = (
            f"> **上下文预警（{k_str} / {cliff_str} 提醒阈值）**："
            "接近用户设定的阈值，收尾后可使用 `/compact` 或新开会话。"
        )

    steps.append({"systemMessage": {"systemMessage": "", "metadata": {"user_markdown": msg}}})
    return emit(steps)


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"Codex ChatOps invocation hook: {exc}", file=sys.stderr)
        sys.stdout.write("{}")
        sys.stdout.flush()
        raise SystemExit(0)
