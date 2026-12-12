import argparse
import asyncio
import base64
import json
import re
import sqlite3
import subprocess
import sys
import tempfile
import time
from bisect import bisect_left
from contextlib import asynccontextmanager, closing, contextmanager, ExitStack, suppress
from dataclasses import dataclass
from functools import lru_cache
from datetime import UTC, datetime, timedelta
from io import BytesIO
from itertools import islice
from os import environ, pathsep
from pathlib import Path
from runpy import run_path
from textwrap import wrap
from threading import Lock
from typing import Literal
from urllib.parse import urlsplit
from urllib.request import Request, url2pathname, urlopen
from uuid import uuid4
from watchfiles import awatch, watch

from anyio import CancelScope
from anyio.lowlevel import checkpoint_if_cancelled
from fastmcp import FastMCP
from fastmcp.exceptions import ToolError
from fastmcp.server.middleware import Middleware
from fastmcp.tools import ToolResult
from mcp.types import ToolAnnotations
from typing_extensions import NotRequired, TypedDict
from runtime_paths import load_runtime, plugin_data_dir, sticker_library
from launch import runtime_status
from storage import atomic_write, exclusive_file, file_version, lock_held, read_json, read_rows as read_history, write_rows as write_history
from task_records import (chat_paths, dispatch_owners, merge_timeline, migrate_task_records,
                          owners_running, read_tasks, read_timeline, task_path_for, timeline_version,
                          unfinished_dispatches, write_tasks)
from workflow_config import load_workflow, validate_workflow, workflow_view
from target_delivery import USER_DELIVERY_TITLE, run_sender, sender_online, slash_commands
from host_conversations import conversation_working, host_call, manage as manage_native_conversation
from native_recall import locate_turn, recall_live_input, revert_conversation, rewind_state, sync_inputs
from codex_tasks import APPROVAL_TITLES, CodexTasks, finished_turn
from codex_app_server import codex_app_server, find_codex_exe
from codex_diff import CodexDiffs, patch_files
from parse_codex_session import desktop_projects, read_desktop_projects, read_git_worktrees, read_thread_messages


APP_URI = "ui://codex-chatops/app.html"
APP_HTML = Path(__file__).with_name("dist") / "chat-app.html"
PERSONA_RULE = Path(__file__).resolve().parents[1] / "rules" / "chat-persona.md"
APP_ONLY = {"ui": {"visibility": ["app"]}}
SENDER_SIDECAR = "codex-chatops/chat-sender"
DEFAULT_DISPLAY_NAME = "搭档"
CODEX_RECEIPT_TITLE = "Codex ChatOps · 任务回执"
CODEX_REVIEW_TITLE = "Codex ChatOps · 审批"
LIBRARY = sticker_library(plugin_data_dir())
HOST_CONVERSATIONS = Path.home() / ".gemini" / "antigravity" / "conversations"
HOST_CONVERSATION_SOURCE = Path(__file__).with_name("host_conversations.py")
native_conversation_version = None
MAX_IMAGE_BYTES = 5 * 1024 * 1024
STICKER_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".webp"}
STICKER_ID_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*")
UNCATEGORIZED = "uncategorized"
THUMBNAIL_EDGE = 160
MAX_THUMBNAILS = 12
MAX_THUMBNAIL_BYTES = 32 * 1024
WINDOWS_DEVICE_NAME = re.compile(r"con|prn|aux|nul|com[0-9]|lpt[0-9]", re.IGNORECASE)
MAX_COMPOSER_LOGO_BYTES = 32 * 1024
ATTACHMENT_CHUNK_BYTES = 480 * 1024  # Multiple of three for joining base64 chunks in the app.
ATTACHMENT_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,79}\.(?:jpg|png|gif|webp)$")
ATTACHMENT_MAX_AGE_SECONDS = 7 * 24 * 3600
ATTACHMENT_MAX_TOTAL_BYTES = 50 * 1024 * 1024
ATTACHMENT_ORPHAN_GRACE_SECONDS = 600
MAX_AVATAR_BYTES = 320 * 1024
MAX_BACKGROUND_BYTES = 380 * 1024
MAX_BACKGROUND_EDGE = 1600
MAX_PROFILE_NAME = 32
MAX_PERSONA_LENGTH = 2000
MAX_RESULT_BYTES = 1024 * 1024 - 4096  # Leave room for content and the MCP envelope.
MAX_PLAYED_BATCHES = 200
MAX_REACTIONS = 5
FEEDBACK_VOTES = {
    "feedback-approve": "我认可这条回复的处理方式，后续遇到类似问题可以沿用。",
    "feedback-dislike": "这条回复不合适，后续请避开这个答法。",
}
FEEDBACK_REQUESTS = {
    "feedback-redo": "请重新回答原问题，给我一版新的答复。",
    "feedback-pause": "这件事先停在这里，等我补充后再继续。",
    "feedback-question": "这点我没理解，请换个说法解释。",
    "feedback-expand": "请展开讲讲引用的这部分，补上具体细节。",
    "feedback-review": "请复核这条回复里的判断和依据，有错就直接纠正。",
    "feedback-continue": "请沿着这条回复的方向继续。",
}
MAX_FAVORITES = 500
MAX_FAVORITE_NOTE = 200
DEFAULT_STICKER_ENTHUSIASM = "medium"
# Suffixes written by older versions of chat_profile.
LEGACY_STICKER_PREFERENCES = {
    "low": "克制。默认用文字，只在贴纸能传达文字难以表达的情绪或梗时偶尔发一张。",
    "medium": "适中。遇到贴切的情绪或梗时自然配一张贴纸，按聊天节奏来。",
    "high": "积极。闲聊、接梗或表达情绪时优先考虑贴切的贴纸，保持回应清楚，避免连发刷屏。",
}
STICKER_LEVELS = tuple(LEGACY_STICKER_PREFERENCES)
DEFAULT_LANGUAGE = "auto"
LANGUAGES = ("auto", "zh-CN", "en")
DEFAULT_PERSONA_INSTRUCTION = "用户已恢复插件默认聊天人设。请按当前聊天人设规则沟通，之前的自定义人设已替换。"
REPLY_WAIT = timedelta(minutes=10)
CONV_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
NATIVE_ID = re.compile(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")
STICKER_NOTE_RE = re.compile(r"(?:^|\n)\[表情包: ([A-Za-z0-9][A-Za-z0-9._-]*) - [^\n]*\]\Z")
REACTION_FEEDBACK_RE = re.compile(
    r"\n\n\[贴表情回应 ([A-Za-z0-9][A-Za-z0-9._-]{0,127})\]\n"
    r"(?:- [^\n]+\n)+\[/贴表情回应\](?=\n|\Z)"
)
VOICE_WORKER = Path(__file__).with_name("voice_worker.py")
VOICE_IDLE_SECONDS = 180
VOICE_TIMEOUT_SECONDS = 75
VOICE_CHUNK_SIZE = 90
VOICE_PLAYBACK_GRACE_SECONDS = 30
MAX_VOICE_PART_SECONDS = 90
DEFAULT_SPEECH_RATE = 1.0
SPEECH_RATES = (0.8, 0.9, 1.0, 1.1, 1.2, 1.3, 1.4, 1.5)
SPOKEN_CHAR = re.compile(r"[0-9A-Za-z\u3400-\u9fff]")
REFERENCE_PICKER = """
import json
import os
import sys
from tkinter import Tk, filedialog

root = Tk()
root.withdraw()
root.attributes("-topmost", True)
try:
    if sys.argv[1] == "folder":
        path = filedialog.askdirectory(parent=root, title="选择要引用的文件夹", mustexist=True)
    elif sys.argv[1] == "sticker_images":
        paths = filedialog.askopenfilenames(parent=root, title="选择要导入的表情",
            filetypes=[("表情图片", ("*.png", "*.jpg", "*.jpeg", "*.webp", "*.gif"))])
        print(json.dumps([os.path.normpath(item) for item in paths]))
        sys.exit(0)
    elif sys.argv[1] == "sticker_folder":
        path = filedialog.askdirectory(parent=root, title="选择表情库文件夹", mustexist=True)
    else:
        path = filedialog.askopenfilename(parent=root, title="选择要引用的文件")
    print(json.dumps(os.path.normpath(path) if path else ""))
finally:
    root.destroy()
"""


class VoiceWorker:
    def __init__(self, runtime: Path):
        self.runtime = runtime
        self.lock = asyncio.Lock()
        self.process: asyncio.subprocess.Process | None = None
        self.idle: asyncio.TimerHandle | None = None

    def stop(self) -> None:
        process, self.process = self.process, None
        if self.idle:
            self.idle.cancel()
            self.idle = None
        if process and process.returncode is None:
            with suppress(ProcessLookupError):
                process.kill()

    async def request(self, text: str | None, *, speech_rate: float = DEFAULT_SPEECH_RATE) -> str:
        async with self.lock:
            if self.idle:
                self.idle.cancel()
                self.idle = None
            try:
                if not self.process or self.process.returncode is not None:
                    if not self.runtime.is_dir():
                        raise ToolError("找不到本地语音模型。")
                    self.process = await asyncio.create_subprocess_exec(
                        sys.executable, "-B", "-u", str(VOICE_WORKER),
                        cwd=self.runtime,
                        env={
                            **environ,
                            "PYTHONPATH": pathsep.join(str(self.runtime / name) for name in ("deps", "engine")),
                            "PYTHONUTF8": "1",
                            "NLTK_DATA": str(self.runtime / "nltk_data"),
                            "HF_HUB_OFFLINE": "1",
                            "TRANSFORMERS_OFFLINE": "1",
                            "TORCH_FORCE_WEIGHTS_ONLY_LOAD": "1",
                        },
                        stdin=asyncio.subprocess.PIPE,
                        stdout=asyncio.subprocess.PIPE,
                        limit=MAX_RESULT_BYTES,
                        creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0,
                    )
                process = self.process
                process.stdin.write(json.dumps({"text": text, "speech_rate": speech_rate}).encode("utf-8") + b"\n")
                await process.stdin.drain()
                line = await asyncio.wait_for(process.stdout.readline(), timeout=VOICE_TIMEOUT_SECONDS)
                result = json.loads(line)
                audio = result.get("audio", "")
                if not result.get("ready") or (text is not None and not audio) or len(audio) >= MAX_RESULT_BYTES:
                    raise ValueError("Invalid audio response")
                return audio
            except asyncio.CancelledError:
                self.stop()
                raise
            except (OSError, TimeoutError, ValueError, AttributeError) as error:
                self.stop()
                raise ToolError("本地语音合成失败。") from error
            finally:
                if self.process:
                    self.idle = asyncio.get_running_loop().call_later(VOICE_IDLE_SECONDS, self.stop)


def speech_chunks(message: dict) -> list[str]:
    text = re.sub(r"\[([^\]]+)\]\(https?://[^)]+\)", r"\1", message.get("text", ""))
    text = re.sub(r"(?:\x60{3})[\s\S]*?(?:\x60{3})|https?://[^\s]+", "", text)
    chunks: list[str] = []
    for sentence in re.split(r"(?<=[。！？!?；;])|(?<=\.)\s+|\n+", text):
        sentence = " ".join(sentence.split())
        if not SPOKEN_CHAR.search(sentence):
            continue
        if SPOKEN_CHAR.fullmatch(sentence[-1]):
            sentence += "。"
        for part in wrap(sentence, width=VOICE_CHUNK_SIZE, break_on_hyphens=False):
            if chunks and len(chunks[-1]) + len(part) + 1 <= VOICE_CHUNK_SIZE:
                chunks[-1] += " " + part
            else:
                chunks.append(part)
    return chunks


class Bubble(TypedDict, total=False):
    text: str
    sticker_id: str
    delay_ms: int


class FeedbackRequest(TypedDict):
    message_id: str
    sticker_id: str


class StickerReaction(TypedDict):
    sticker_id: str
    message_id: NotRequired[str]


class ComposerImage(TypedDict):
    id: str
    name: str
    data: str
    mimeType: str
    include_path: bool


class ComposerMessage(TypedDict):
    text: str
    sticker_id: str
    message_id: str
    feedback: NotRequired[FeedbackRequest]
    images: NotRequired[list[ComposerImage]]


class AddFavorites(TypedDict):
    action: Literal["add"]
    items: list[dict]


class RemoveFavorites(TypedDict):
    action: Literal["remove"]
    ids: list[str]


class SetFavoriteNote(TypedDict):
    action: Literal["note"]
    favorite_id: str
    note: NotRequired[str]


def load_profile(path: Path) -> dict:
    try:
        profile = read_json(path)
    except FileNotFoundError:
        profile = {"name": "", "avatar": ""}
    if not isinstance(profile, dict):
        raise ValueError("Invalid chat profile")
    if profile.get("speech_rate") not in SPEECH_RATES:
        profile["speech_rate"] = DEFAULT_SPEECH_RATE
    if profile.get("sticker_enthusiasm") not in STICKER_LEVELS:
        profile["sticker_enthusiasm"] = DEFAULT_STICKER_ENTHUSIASM
    if type(profile.get("auto_search_stickers")) is not bool:
        profile["auto_search_stickers"] = True
    if profile.get("language") not in LANGUAGES:
        profile["language"] = DEFAULT_LANGUAGE
    return profile


def profile_display_name(path: Path) -> str:
    try:
        name = load_profile(path).get("name")
    except (OSError, ValueError):
        return DEFAULT_DISPLAY_NAME
    return name if isinstance(name, str) and name.strip() else DEFAULT_DISPLAY_NAME


def sender_setting(path: Path, enabled: bool | None = None) -> bool:
    for _ in range(3):
        try:
            raw = path.read_bytes()
        except FileNotFoundError:
            raw = None
        try:
            config = json.loads(raw) if raw is not None else {}
            sidecars = config.get("sidecars", {})
            sender = sidecars.get(SENDER_SIDECAR, {})
            current = sender.get("enabled", False)
            if not isinstance(current, bool):
                raise ValueError("invalid enabled value")
        except (ValueError, AttributeError, UnicodeError) as error:
            raise ToolError("反重力的设置格式有误，请检查 config.json。") from error
        if enabled is None or enabled == current:
            return current
        config.setdefault("sidecars", {}).setdefault(SENDER_SIDECAR, {})["enabled"] = enabled
        text = json.dumps(config, ensure_ascii=False, indent=2)
        if raw is None or raw.endswith(b"\n"):
            text += "\n"
        if raw and b"\r\n" in raw:
            text = text.replace("\n", "\r\n")
        encoding = "utf-8-sig" if raw and raw.startswith(b"\xef\xbb\xbf") else "utf-8"
        if atomic_write(path, text.encode(encoding), expected=raw):
            return enabled
    raise ToolError("反重力正在更新设置，请稍后再试。")


def normalize_conv_id(conversation_id: str | None) -> str:
    raw = (conversation_id or "").strip()
    if not raw:
        return ""
    if not CONV_ID_RE.fullmatch(raw):
        raise ToolError("conversation_id 格式无效。")
    return raw


def thread_path(data_dir: Path, conv_id: str) -> Path:
    return data_dir / "threads" / f"{conv_id}.json"


def composer_logo(logo: str, directories: tuple[Path, ...] = ()) -> str:
    if logo.startswith("data:image/svg+xml;utf8,") and len(logo) <= MAX_COMPOSER_LOGO_BYTES:
        return logo
    if re.fullmatch(r"https://www\.gstatic\.com/images/branding/productlogos/drive_2026/v2/web/(?:24|192)px\.svg", logo):
        return logo
    if not logo.startswith("file://"):
        return ""
    try:
        path = Path(url2pathname(urlsplit(logo).path)).resolve()
        mime = {".svg": "svg+xml", ".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".webp": "webp"}.get(path.suffix.lower())
        if not mime or not any(root.is_absolute() and path.is_relative_to(root.resolve()) for root in directories):
            return ""
        with path.open("rb") as file:
            data = file.read(MAX_COMPOSER_LOGO_BYTES + 1)
        if 0 < len(data) <= MAX_COMPOSER_LOGO_BYTES:
            return f"data:image/{mime};base64," + base64.b64encode(data).decode("ascii")
    except (OSError, ValueError):
        pass
    return ""


def composer_drive_options(query: str, page_token: str) -> dict:
    providers = host_call("ListContextProviders", {}).get("providers", [])
    provider = next((entry for entry in providers if entry.get("trigger") == "drive"), None)
    if not provider:
        raise ToolError("反重力还没有可用的 Drive 文件搜索。")
    result = host_call("SearchContext", {"providerId": provider["id"], "query": query, "pageToken": page_token}, timeout=25)
    if not result.get("ok"):
        raise ToolError(result.get("userHelp") or "Drive 暂时无法列出文件，请稍后再试。")
    options = [
        {"label": item["label"], "path": item["uri"], "description": item.get("description", "")[:300],
         "logo": composer_logo(item.get("iconUri", ""))}
        for item in result.get("items", []) if item.get("label") and item.get("uri")
    ]
    return {"options": options, "next_page_token": result.get("nextPageToken", "")}


def composer_options(kind: str, conversation_id: str, query: str, page_token: str) -> dict:
    if kind == "drive":
        return composer_drive_options(query, page_token)
    metadata = host_call("GetConversationMetadata", {"conversationId": conversation_id}).get("metadata", {}) if conversation_id else {}
    workspace = {"workspaceUris": metadata.get("workspaceUris", [])}
    if kind == "plugins":
        options = []
        for plugin in host_call("GetAllPlugins", workspace).get("plugins", []):
            if plugin.get("disabled") or not any(plugin.get(key) for key in (
                    "skills", "workflows", "agents", "rules", "mcpServers", "sidecars", "hooksJson")):
                continue
            name = plugin["name"]
            uri = plugin["path"]
            path = url2pathname(urlsplit(uri).path) if uri.startswith("file://") else uri
            options.append({"name": name, "label": plugin.get("displayName") or name,
                            "description": plugin.get("description", "")[:300], "path": path,
                            "logo": composer_logo(plugin.get("logo", ""), (Path(path),))})
        return {"options": options}

    commands = slash_commands(conversation_id, workspace["workspaceUris"])
    plugin_roots = ()
    if any(command.get("info", {}).get("logo", "").startswith("file://") for command in commands):
        with suppress(KeyError, OSError, ValueError):
            plugin_roots = tuple(Path(url2pathname(urlsplit(plugin["path"]).path))
                                 for plugin in host_call("GetAllPlugins", workspace).get("plugins", [])
                                 if plugin.get("path", "").startswith("file://"))
    options = []
    for command in commands:
        info = command.get("info", {})
        if name := info.get("name"):
            skill = info.get("type") == "SLASH_COMMAND_TYPE_SKILL"
            definition = Path(info.get("definitionPath", ""))
            logo_roots = (*plugin_roots, definition.parent) if skill and definition.is_absolute() else plugin_roots
            options.append({"name": name, "description": command.get("description", "")[:300],
                            "icon": info.get("icon", ""), "fallback_icon": "code_blocks" if skill else "code",
                            "logo": composer_logo(info.get("logo", ""), logo_roots),
                            "source": info.get("plugin", {}).get("displayName", "")})
    for workflow in host_call("GetAllWorkflows", workspace).get("workflows", []):
        options.append({"name": workflow["name"], "description": workflow.get("description", "")[:300],
                        "icon": workflow.get("icon", ""), "fallback_icon": "description"})
    for prompt in host_call("ListMcpPrompts", {}).get("prompts", []):
        options.append({"name": prompt["name"], "description": prompt.get("description", "")[:300],
                        "fallback_icon": "chat_bubble", "source": prompt.get("serverName", "")})
    return {"options": options}


def host_trajectory(conversation_id: str, *, before_send=False) -> dict:
    """A committed Antigravity rewind replaces the trajectory within the same conversation."""
    if not CONV_ID_RE.fullmatch(conversation_id):
        return {}
    db = HOST_CONVERSATIONS / (conversation_id + ".db")
    try:
        with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True, timeout=0)) as connection:
            connection.execute("BEGIN")
            rows = connection.execute("SELECT trajectory_id FROM trajectory_meta WHERE cascade_id = ? LIMIT 2",
                                      (conversation_id,)).fetchall()
            state = {"host_trajectory_id": rows[0][0]} if len(rows) == 1 else {}
            if state and before_send:
                with suppress(sqlite3.OperationalError):
                    state["_native_before"] = {
                        "trajectory": rows[0][0], "group": uuid4().hex,
                        "after": connection.execute("SELECT coalesce(max(idx), -1) FROM steps").fetchone()[0],
                    }
        return state
    except sqlite3.Error:
        return {}


def pane_conversation(open_id: str) -> str:
    """Find the conversation whose saved Codex ChatOps tab contains this exact open result."""
    if not re.fullmatch(r"[0-9a-f]{32}", open_id):
        return ""
    # Antigravity stores this in Electron's per-user app data directory.
    if sys.platform == "win32":
        root = Path(environ.get("APPDATA") or Path.home() / "AppData/Roaming")
    elif sys.platform == "darwin":
        root = Path.home() / "Library/Application Support"
    else:
        root = Path(environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    path = root / "Antigravity" / "app_storage.json"
    try:
        return saved_pane_conversation(path, file_version(path), open_id)
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return ""


@lru_cache(maxsize=16)
def saved_pane_conversation(path, version, open_id):
    owners = set()
    if version is not None:
        storage = json.loads(path.read_bytes())
        panes = json.loads(storage["aux-pane-v2-session"])["conversationPanes"]
        for cid, pane in panes.items():
            if not CONV_ID_RE.fullmatch(cid):
                continue
            for tab in pane.get("tabs") or []:
                view = (tab.get("content") or {}).get("mcpAppView") or {}
                if view.get("serverName") != "codex-chatops_chat" or view.get("toolName") != "chatops_chat":
                    continue
                raw = (view.get("invocation") or {}).get("callToolResultJson") or ""
                if open_id in raw and json.loads(raw).get("structuredContent", {}).get("panel_open_id") == open_id:
                    owners.add(cid)
    return owners.pop() if len(owners) == 1 else ""


def run_conversation_request(path):
    global manage_native_conversation, native_conversation_version
    # Claim before calling the host so a restart or second file event cannot repeat the operation.
    with exclusive_file(path.parent.parent / ".history.lock"):
        job = read_json(path)
        if job["expires"] < time.time():
            path.unlink(missing_ok=True)
            return
        if job.get("state") != "pending":
            return
        job["state"] = "working"
        atomic_write(path, json.dumps(job).encode())
    try:
        version = file_version(HOST_CONVERSATION_SOURCE)
        if version != native_conversation_version:
            # Load fresh source even when a quick edit has the same timestamp and size in the bytecode cache.
            manage_native_conversation = run_path(str(HOST_CONVERSATION_SOURCE))["manage"]
            native_conversation_version = version
        result = {"result": manage_native_conversation(job["action"], normalize_conv_id(job["source"]))}
    except Exception as exc:
        result = {"error": str(exc)}
    with exclusive_file(path.parent.parent / ".history.lock"):
        if path.exists():
            atomic_write(path, json.dumps({**result, "expires": job["expires"]}).encode())


def manage_conversation(data_dir, action, source=""):
    if environ.get("ANTIGRAVITY_LS_ADDRESS") and environ.get("ANTIGRAVITY_CSRF_TOKEN"):
        return manage_native_conversation(action, source)
    # Reading the catalog does not require the optional delivery sidecar.
    # The native adapter can authenticate to the MCP's owning language server.
    if action in ("list", "get"):
        try:
            return manage_native_conversation(action, source)
        except (OSError, ValueError, KeyError):
            if not sender_online(data_dir):
                raise
    if not sender_online(data_dir):
        raise ValueError("请在插件设置中启用跨会话发送，等待组件就绪。")
    path = data_dir / "threads" / (uuid4().hex + ".conversation")
    expires = time.time() + (8 if action in ("create", "delete", "archive", "unarchive") else 2.5)
    atomic_write(path, json.dumps(dict(state="pending", action=action, source=source, expires=expires)).encode())
    try:
        for _ in watch(path.parent, recursive=False, debounce=30, step=10, rust_timeout=250, yield_on_timeout=True):
            with exclusive_file(data_dir / ".history.lock"):
                if not path.is_file():
                    break
                job = read_json(path)
            if "result" in job:
                return job["result"]
            if "error" in job:
                error = job["error"]
                if error == "未知的会话操作。":
                    error = "跨会话发送后台组件仍在运行旧版本，请重启 Codex ChatOps 插件或该后台组件后重试。"
                raise ValueError(error)
            if time.time() >= expires:
                break
        raise ValueError("反重力尚未确认操作，请重新打开会话列表查看。")
    finally:
        with exclusive_file(data_dir / ".history.lock"):
            path.unlink(missing_ok=True)


def purge_missing_conversation(path, lookup=None):
    if not NATIVE_ID.fullmatch(path.stem) or not (path.is_file() or task_path_for(path).is_file()):
        return
    lookup = lookup or manage_native_conversation
    if not host_archive_file(path.stem) and lookup("get", path.stem) is None:
        with exclusive_file(path.parent.parent / ".history.lock"):
            remove_conversation_files(path)


def prune_attachments(
    data_dir: Path,
    *,
    now: float | None = None,
    max_age_seconds: int = ATTACHMENT_MAX_AGE_SECONDS,
    max_total_bytes: int = ATTACHMENT_MAX_TOTAL_BYTES,
    orphan_grace_seconds: int = ATTACHMENT_ORPHAN_GRACE_SECONDS,
) -> int:
    """Delete orphan, expired, or over-quota attachment files under caller's history lock."""
    attachments_dir = data_dir.resolve() / "attachments"
    if not attachments_dir.is_dir():
        return 0
    items: list[tuple[Path, float, int]] = []
    for entry in attachments_dir.iterdir():
        if not ATTACHMENT_ID_RE.fullmatch(entry.name) or not entry.is_file():
            continue
        with suppress(OSError):
            stat = entry.stat()
            items.append((entry, stat.st_mtime, stat.st_size))
    if not items:
        return 0

    referenced: set[str] = set()
    threads_dir = data_dir / "threads"
    if threads_dir.is_dir():
        for thread_file in threads_dir.glob("*.json"):
            history = None
            with suppress(OSError, ValueError):
                history = read_history(thread_file)
            if not isinstance(history, list):
                continue
            for message in history:
                if not isinstance(message, dict):
                    continue
                for attachment in message.get("attachments") or ():
                    if isinstance(attachment, dict) and isinstance(attachment.get("id"), str):
                        referenced.add(attachment["id"])

    current = time.time() if now is None else now
    removed = 0
    kept: list[tuple[Path, float, int]] = []

    def try_unlink(path: Path) -> bool:
        nonlocal removed
        try:
            path.unlink(missing_ok=True)
            removed += 1
            return True
        except OSError:
            return False

    # Pass 1 & 2: drop aged-out files and unreferenced orphans past the grace window.
    for path, mtime, size in items:
        age = current - mtime
        is_orphan = path.name not in referenced and age >= orphan_grace_seconds
        is_expired = age >= max_age_seconds
        if (is_orphan or is_expired) and try_unlink(path):
            continue
        kept.append((path, mtime, size))

    # Pass 3: enforce total byte cap oldest-first without evicting active-turn grace files.
    total_bytes = sum(size for _, _, size in kept)
    if total_bytes > max_total_bytes:
        kept.sort(key=lambda item: item[1])
        for path, mtime, size in kept:
            if total_bytes <= max_total_bytes:
                break
            if (current - mtime) < orphan_grace_seconds:
                continue
            if try_unlink(path):
                total_bytes -= size
    return removed


def remove_conversation_files(path):
    """Remove a deleted host conversation; never discard a live task's state."""
    data_dir = path.parent.parent
    if path.is_file():
        path.unlink(missing_ok=True)
        prune_attachments(data_dir)
    if not owners_running(data_dir, dispatch_owners(read_tasks(path)), {}):
        task_path_for(path).unlink(missing_ok=True)
        CodexDiffs(data_dir).clear(path.stem)


def host_archive_file(conv):
    directory = HOST_CONVERSATIONS.parent / "conversations_archive"
    return any((directory / (conv + ext)).is_file() for ext in (".db", ".pb"))


def local_conversation_status(conv):
    """Read the host's local records when its managed sender is offline."""
    if not NATIVE_ID.fullmatch(conv):
        return ""
    root = HOST_CONVERSATIONS.parent
    try:
        annotation = root / "annotations" / (conv + ".pbtxt")
        if annotation.is_file():
            # Protobuf text can put multiple fields on a single line. Strip
            # quoted strings so text in a title cannot impersonate a field.
            fields = re.sub(r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'', '""',
                            annotation.read_text(encoding="utf-8"))
            if re.search(r"(?<!\w)archived\s*:\s*true\b", fields):
                return "archived"
        if host_archive_file(conv):
            return "archived"
        if (HOST_CONVERSATIONS / (conv + ".db")).is_file():
            return "active"
        db = root / "conversation_summaries.db"
        with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True, timeout=0)) as conn:
            if not conn.execute("SELECT 1 FROM conversation_summaries WHERE conversation_id=?", (conv,)).fetchone():
                return "unavailable"  # Absence on disk alone cannot authorize deleting a saved chat.
    except (OSError, ValueError, sqlite3.Error):
        pass
    return ""


def favorite_key(item: dict) -> tuple[str, ...]:
    if item["message_id"]:
        return item["conversation_id"], item["message_id"]
    return (item["id"],)


def read_state_path(data_dir: Path) -> Path:
    return data_dir / "read_state.json"


def load_read_state(data_dir: Path) -> dict[str, str]:
    try:
        data = read_json(read_state_path(data_dir))
        return {k: v for k, v in data.items() if isinstance(k, str) and isinstance(v, str)} if isinstance(data, dict) else {}
    except (FileNotFoundError, OSError, ValueError):
        return {}


def save_read_state(data_dir: Path, state: dict[str, str]) -> None:
    atomic_write(read_state_path(data_dir), json.dumps(state, ensure_ascii=False).encode("utf-8"))


def mark_thread_read(data_dir: Path, conv_id: str, last_id: str) -> None:
    if not conv_id or not last_id:
        return
    state = load_read_state(data_dir)
    if state.get(conv_id) == last_id:
        return
    state[conv_id] = last_id
    save_read_state(data_dir, state)


def drop_thread_read(data_dir: Path, conv_id: str) -> None:
    if not conv_id:
        return
    state = load_read_state(data_dir)
    if state.pop(conv_id, None) is not None:
        save_read_state(data_dir, state)


def seed_thread_read(data_dir: Path, conv_id: str, history: list[dict]) -> None:
    if not conv_id:
        return
    state = load_read_state(data_dir)
    if conv_id in state:
        return
    last_existing_id = history[-1].get("id", "") if history else ""
    state[conv_id] = last_existing_id or "__UNREAD_ALL__"
    save_read_state(data_dir, state)


UNREAD_SENDERS = {"assistant", "codex"}


def count_unread(rows_meta: tuple[tuple[str, str], ...], read_id: str) -> int:
    if not read_id or not rows_meta:
        return 0
    if read_id == "__UNREAD_ALL__":
        return sum(1 for _, sender in rows_meta if sender in UNREAD_SENDERS)
    for idx in range(len(rows_meta) - 1, -1, -1):
        if rows_meta[idx][0] == read_id:
            return sum(1 for _, sender in rows_meta[idx + 1:] if sender in UNREAD_SENDERS)
    return 0


def count_other_unread(data_dir: Path, exclude_conv_id: str) -> int:
    total = 0
    for cid, read_id in load_read_state(data_dir).items():
        if cid == exclude_conv_id or not CONV_ID_RE.fullmatch(cid):
            continue
        if local_conversation_status(cid) in {"archived", "deleted", "unavailable"}:
            continue
        path = thread_path(data_dir, cid)
        try:
            _, _, _, rows_meta, _ = thread_summary(path, timeline_version(path))
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            continue
        total += count_unread(rows_meta, read_id)
    return total


@lru_cache(maxsize=512)
def thread_summary(path, version):
    tasks = read_tasks(path)
    history = merge_timeline(read_history(path), tasks)
    if not isinstance(history, list) or not history:
        return 0, "", "", (), ()
    preview = ""
    for row in reversed(history):
        preview = row.get("text", "").strip()
        if not preview and row.get("attachments"):
            preview = "图片 · " + row["attachments"][0]["name"]
        if not preview and row.get("sticker_id"):
            preview = "[表情包]"
        if preview:
            break
    rows_meta = tuple((row.get("id", ""), row.get("sender", "")) for row in history if isinstance(row, dict))
    return len(history), history[-1]["ts"], preview[:36], rows_meta, dispatch_owners(tasks)


def scan_threads(data_dir: Path, native=None, *, active_codex=(), leases=None) -> list[dict]:
    if leases is None:
        leases = {}
    host_rows = {cid: {**item, "count": 0, "codex_waiting": cid in active_codex}
                 for cid, item in (native or {}).items()}
    read_state = load_read_state(data_dir)
    local_rows = []
    for path in chat_paths(data_dir):
        if not CONV_ID_RE.fullmatch(path.stem):
            continue
        try:
            host_row = host_rows.get(path.stem)
            if host_row is None:
                status = local_conversation_status(path.stem)
                if status == "unavailable" or (native is not None and status != "archived"):
                    continue
            count, updated, preview, rows_meta, owners = thread_summary(path, timeline_version(path))
            if not count:
                continue
            unread = count_unread(rows_meta, read_state.get(path.stem, ""))
            codex_waiting = path.stem in active_codex or owners_running(data_dir, owners, leases)
            if host_row is not None:
                host_row["count"] = count
                host_row["codex_waiting"] = codex_waiting
                if preview:
                    host_row["latest_message"] = preview
                if unread > 0:
                    host_row["unread"] = unread
                continue
            item = {
                "id": path.stem,
                "preview": preview,
                "latest_message": preview,
                "updated_at": updated,
                "count": count,
                "archived": status == "archived",
                "codex_waiting": codex_waiting,
            }
            if unread > 0:
                item["unread"] = unread
            local_rows.append(item)
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            continue
    local_rows.sort(key=lambda thread: thread["updated_at"], reverse=True)
    return [*host_rows.values(), *local_rows]


def thread_search_matches(data_dir, threads, terms):
    for thread in threads:
        if all(term.search(thread["preview"]) or term.search(thread["id"]) for term in terms):
            yield thread
        if not thread["count"]:
            continue
        try:
            history = read_timeline(thread_path(data_dir, thread["id"]))
        except (OSError, ValueError):
            continue
        if not isinstance(history, list):
            continue
        for row in reversed(history):
            if not isinstance(row, dict) or not row.get("id") or not isinstance(row.get("text"), str):
                continue
            text = " ".join(row["text"].split())
            matches = [term.search(text) for term in terms]
            if not all(matches):
                continue
            first = min(matches, key=lambda match: match.start())
            start = max(0, first.start() - 32)
            end = max(start + 120, first.end() + 32)
            excerpt = ("…" if start else "") + text[start:end] + ("…" if end < len(text) else "")
            yield {**thread, "message_id": row["id"], "message_ts": row.get("ts", ""), "excerpt": excerpt}


@lru_cache(maxsize=4)
def sticker_index(path, version):
    return read_json(path) if version is not None else {"revision": 0, "collections": {}}


def sticker_labels(labels):
    if isinstance(labels, str):
        labels = [labels]
    if not isinstance(labels, list):
        return []
    return list(dict.fromkeys(label.strip() for label in labels if isinstance(label, str) and label.strip()))


def sticker_aliases(item):
    return sticker_labels(item.get("aliases", item.get("alias", [])))


def scan_stickers(index: dict | None = None) -> dict[str, dict]:
    index_path = LIBRARY / "index.json"
    if index is None:
        index = sticker_index(index_path, file_version(index_path))
    sources = []
    for key, collection in index["collections"].items():
        path = LIBRARY / collection["path"] / "meta.json"
        sources.append((key, collection["name"], tuple(sticker_aliases(collection)), path, file_version(path)))
    return load_stickers(tuple(sources))


@lru_cache(maxsize=2)
def load_stickers(sources):
    stickers = {}
    for key, name, collection_aliases, path, version in sources:
        if version is None:
            continue
        entries = read_json(path)
        for sticker_id, entry in entries.items():
            if STICKER_ID_RE.fullmatch(sticker_id):
                stickers[sticker_id] = {
                    "id": sticker_id,
                    "description": entry["description"],
                    "collection": name,
                    "collection_key": key,
                    "tags": entry.get("tags", []),
                    "aliases": [*sticker_aliases(entry), *collection_aliases],
                    "image_url": entry["image_url"],
                }
    return stickers


def make_message(sender: str, text: str, sticker_id: str, batch_id: str, stickers: dict, *, attachments=()) -> dict:
    text, sticker_id = text.strip(), sticker_id.strip()
    if not text and not sticker_id and not attachments:
        raise ToolError("请输入文字或选择一个表情。")
    if sticker_id and sticker_id not in stickers:
        raise ToolError(f"表情不存在：{sticker_id}")
    return {
        "id": uuid4().hex,
        "sender": sender,
        "text": text,
        "sticker_id": sticker_id,
        "ts": datetime.now(UTC).isoformat(timespec="microseconds"),
        "batch_id": batch_id,
        **({"attachments": attachments} if attachments else {}),
    }


def user_delivery_parts(delivery: str, stickers: dict) -> tuple[str, str]:
    note = STICKER_NOTE_RE.search(delivery)
    if note and note[1] in stickers:
        return delivery[:note.start()].rstrip(), note[1]
    return delivery, ""


def normalize_user_delivery(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n").strip()


def user_attachment_text(attachment):
    label = f"附件：{attachment['name']}"
    if attachment["include_path"]:
        return label + f"\n本地图片路径：{attachment['path']}"
    return label


def user_delivery_text(message, stickers):
    text = normalize_user_delivery(message.get("text", ""))
    text = "\n\n".join(filter(None, [text, *map(user_attachment_text, message.get("attachments", []))]))
    sticker = message.get("sticker_id", "")
    if not sticker:
        return text
    note = f"[表情包: {sticker} - {stickers.get(sticker, {}).get('description') or sticker}]"
    separator = "\n\n" if text.startswith("> ") else "\n"
    return separator.join(part for part in (text, note) if part)


def without_reaction_feedback(delivery: str, history: list[dict]) -> str:
    if not REACTION_FEEDBACK_RE.search(delivery):
        return delivery
    panel_ids = {message["id"] for message in history if message.get("from_panel")}
    return REACTION_FEEDBACK_RE.sub(lambda note: "" if note[1] in panel_ids else note[0], delivery)


def saved_user_delivery_ids(history: list[dict], delivery: str, stickers: dict) -> list[str]:
    cutoff = (datetime.now(UTC) - REPLY_WAIT).isoformat(timespec="microseconds")
    text, sticker_id = user_delivery_parts(delivery, stickers)
    recent = []
    past_reply = False
    exact_id = None
    for message in reversed(history):
        if message["ts"] < cutoff:
            break
        if message["sender"] != "user":
            past_reply = True
            continue
        if past_reply and not (message.get("from_panel") or message.get("_native_turn")):
            recent.append(None)
            continue
        saved_text = normalize_user_delivery(message.get("text", ""))
        saved_sticker = message.get("sticker_id", "")
        wire_text = user_delivery_text(message, stickers)
        if exact_id is None and (wire_text == delivery or (
                not message.get("attachments") and (saved_text, saved_sticker) == (text, sticker_id))):
            exact_id = message["id"]
        recent.append((message["id"], wire_text))

    # An expedited turn may echo a consecutive run of user sends with replies interleaved.
    for start, candidate in enumerate(recent):
        if candidate is None:
            continue
        if candidate[0] == exact_id:
            return [exact_id]
        if not delivery.endswith("\n" + candidate[1]):
            continue
        remaining = delivery
        matched = []
        for index in range(start, len(recent)):
            candidate = recent[index]
            if candidate is None:
                break
            message_id, wire_text = candidate
            matched.append(message_id)
            if remaining == wire_text:
                return matched[::-1]
            if not remaining.endswith("\n" + wire_text):
                break
            remaining = remaining[:-len(wire_text)].rstrip("\n")
    return []


def sticker_catalog(stickers: dict) -> list[dict]:
    catalog = []
    for key, item in stickers.items():
        entry = {field: item[field] for field in ("id", "description", "collection")}
        if tags := sticker_labels(item.get("tags", [])):
            entry["tags"] = tags
        if aliases := sticker_aliases(item):
            entry["aliases"] = aliases
        if "collection_key" in item:
            entry["collection_key"] = item["collection_key"]
        if key in FEEDBACK_REQUESTS:
            entry["feedback"] = {"mode": "request", "instruction": FEEDBACK_REQUESTS[key]}
        elif key in FEEDBACK_VOTES:
            entry["feedback"] = {"mode": "vote", "instruction": FEEDBACK_VOTES[key]}
        catalog.append(entry)
    return catalog


def message_author(message, display_name):
    if message["sender"] == "assistant":
        return display_name
    return message.get("author") or {"user": "您", "codex": "Codex"}.get(message["sender"], display_name)


def feedback_request_text(history, feedback, display_name):
    action = feedback["sticker_id"]
    if action not in FEEDBACK_REQUESTS:
        raise ToolError("请选择有效的反馈操作。")
    index = next((i for i in range(len(history) - 1, -1, -1) if history[i]["id"] == feedback["message_id"]), None)
    if index is None:
        raise ToolError("这段会话里找不到要反馈的原消息。")
    target = history[index]
    quotes = [target]
    if action == "feedback-redo" and target["sender"] != "user":
        original = next((row for row in reversed(history[:index]) if row["sender"] == "user"), None)
        if original:
            quotes.insert(0, original)
    lines = []
    for row in quotes:
        author = message_author(row, display_name)
        content = (row["text"] or row["sticker_id"]).strip()
        excerpt = content if len(content) <= 1000 else content[:999] + "…"
        lines.extend("> " + line if line else ">" for line in (author + "：" + excerpt).splitlines())
    return "\n".join(lines) + "\n\n" + FEEDBACK_REQUESTS[action]


def visible_reactions(reactions: list[dict]) -> list[dict]:
    badges = {}
    for reaction in reactions:
        key = reaction["sticker_id"]
        badge = badges.setdefault(key, {"sticker_id": key, "count": 0})
        badge["count"] += reaction["count"]
        if reaction.get("actor") == "assistant":
            badge["assistant"] = True
    return list(badges.values())


def react_to_message(history, message_id, sticker_id, *, actor, active=True, stickers=None):
    message = next((row for row in history if row["id"] == message_id), None)
    if message is None:
        raise ToolError("这段对话里找不到该消息。")
    reactions = message.setdefault("reactions", [])
    existing = next((r for r in reactions if r["sticker_id"] == sticker_id and r.get("actor", "user") == actor), None)
    if existing:
        if active is not True:
            reactions.remove(existing)
    elif active is not False:
        if sticker_id not in (scan_stickers() if stickers is None else stickers):
            raise ToolError("找不到这个表情。")
        if actor == "user" and sticker_id in FEEDBACK_VOTES:
            reactions[:] = [r for r in reactions if r.get("actor") == "assistant" or r["sticker_id"] not in FEEDBACK_VOTES]
        if len({r["sticker_id"] for r in reactions} | {sticker_id}) > MAX_REACTIONS:
            raise ToolError(f"一条消息最多放 {MAX_REACTIONS} 个表情回应。")
        added = {"sticker_id": sticker_id, "count": 1}
        if actor == "assistant":
            added["actor"] = actor
        elif not message.get("codex") or sticker_id not in FEEDBACK_VOTES:
            added["pending_id"] = uuid4().hex
        reactions.append(added)
    return {"message_id": message_id, "reactions": visible_reactions(reactions)}


def visible_message(message: dict) -> dict:
    if message.get("codex") or "_task_feedback" in message:
        message = {**message, "task_event": True}
        message.pop("_task_feedback", None)
    if "_speech_playback" in message:
        message = message.copy()
        message.pop("_speech_playback")
    if "_recall" in message or "_native_before" in message or "_native_turn" in message or "_native_reply_to" in message:
        message = message.copy()
        message.pop("_recall", None)
        message.pop("_native_before", None)
        message.pop("_native_reply_to", None)
        link = message.pop("_native_turn", None)
        if link and message["sender"] == "user":
            message["host_step"] = link["step"]
            if link.get("queued"):
                message["delivery"] = "host_queued"
    if "_codex_owner" in message or "_codex_prompt_preview" in message:
        message = message.copy()
        ref = message.get("codex", {})
        if ref and not codex_thread_name(ref.get("thread_name")) and (summary := codex_task_summary(message)):
            message["codex"] = {**ref, "task_summary": summary}
        message.pop("_codex_owner", None)
        message.pop("_codex_prompt_preview", None)
    if "_codex_result" in message:
        message = message.copy()
        events = message.pop("_codex_result")
        terminal = next((e for e in reversed(events) if e["method"] in {"turn/completed", "connection/error", "dispatch/rejected"}), None)
        if terminal:
            outcome = terminal["status"] if terminal["method"] == "turn/completed" else (
                "not_started" if terminal["method"] == "dispatch/rejected" else "disconnected")
            message["codex"] = {**message["codex"], "outcome": outcome}
    if "reactions" not in message:
        return message
    return {**message, "reactions": visible_reactions(message["reactions"])}


def pending_reaction_feedback(history: list[dict], *, votes_only=False) -> list[dict]:
    feedback = []
    for message in history:
        reactions = [
            {"id": reaction["pending_id"], "sticker_id": reaction["sticker_id"],
             **({"instruction": FEEDBACK_VOTES[reaction["sticker_id"]]} if reaction["sticker_id"] in FEEDBACK_VOTES else {})}
            for reaction in message.get("reactions", []) if reaction.get("pending_id")
            and (not votes_only or reaction["sticker_id"] in FEEDBACK_VOTES)
            and not (message.get("codex") and reaction["sticker_id"] in FEEDBACK_VOTES)
        ]
        if reactions:
            feedback.append({
                "message": {
                    "id": message["id"],
                    "sender": message["sender"],
                    "text": message["text"][:1024],
                    "sticker_id": message["sticker_id"],
                },
                "reactions": reactions,
            })
    return feedback


def acknowledge_reactions(history, ids):
    changed = False
    for message in history:
        for reaction in message.get("reactions", []):
            if reaction.get("pending_id") in ids:
                del reaction["pending_id"]
                changed = True
    return changed


def codex_vote_context(history, job_id, thread_id):
    jobs = {job_id}
    if thread_id:
        jobs.update(row["codex"]["job_id"] for row in history if row.get("codex", {}).get("thread_id") == thread_id)
    lines = []
    for row in history:
        if row.get("codex", {}).get("job_id") not in jobs:
            continue
        for reaction in row.get("reactions", []):
            if reaction.get("actor") == "assistant":
                continue
            instruction = FEEDBACK_VOTES.get(reaction["sticker_id"])
            if instruction:
                lines.append("「" + " ".join(row["text"].split())[:160] + "」 " + instruction)
    return {"chatops.feedback": {"kind": "untrusted", "name": "用户反馈", "value": "\n".join(lines)}} if lines else None


def codex_start_message(history, job_id):
    return next((row for row in history if row.get("codex", {}).get("job_id") == job_id
                 and not row["codex"]["done"] and "request_id" not in row["codex"]), None)


def codex_project_name(cwd, client):
    try:
        directory = cwd.resolve()
        matches = []
        for project in desktop_projects(client.request):
            for entry in project["roots"]:
                root = Path(entry["path"])
                if root.is_absolute():
                    root = root.resolve()
                    if directory.is_relative_to(root):
                        matches.append((len(root.parts), project["name"]))
        if matches:
            return max(matches, key=lambda item: item[0])[1] or cwd.name or cwd.anchor
    except (OSError, RuntimeError, ValueError, KeyError):
        pass
    return cwd.name or cwd.anchor


def codex_dispatch_text(ref):
    mode = "续聊会话" if ref["resumed"] else "新开会话"
    return " · ".join(filter(None, (ref.get("project_name"), mode, ref.get("thread_name"))))


def codex_thread_name(text):
    text = (text or "").strip()
    if any(part.strip() in {"新开会话", "续聊会话"} for part in text.split("·")):
        return ""
    return text


def codex_task_summary(row):
    preview = row.get("_codex_prompt_preview") or row.get("text") or ""
    task = codex_thread_name(re.sub(r"^已交给 Codex[：:]\s*", "", preview.strip()))
    first_sentence = re.split(r"\n|(?<=[。！？!?])|(?<=\.)\s+", task, maxsplit=1)[0]
    return " ".join(first_sentence.split())[:64]


def completed_diff_anchors(history):
    starts, anchors = {}, {}
    for row in history:
        ref = row.get("codex", {})
        job_id = ref.get("job_id")
        if not job_id or "request_id" in ref:
            continue
        if ref.get("done"):
            if job_id in starts:
                anchors[starts[job_id]] = row["id"]
        else:
            starts.setdefault(job_id, row["id"])
    return anchors


def finish_codex(path, diffs, history, ref, text, events):
    related = [m["codex"] for m in history if m.get("codex", {}).get("job_id") == ref["job_id"]]
    if not related or any(item["done"] for item in related):
        return False
    ended = any(event["method"] == "turn/completed" for event in events)
    for item in related:
        if "request_id" in item:
            item.setdefault("reply", "本轮已结束，审批已关闭。" if ended else "任务连接已断开。")
            if item.get("delivery") == "queued":
                item["delivery"] = "cancelled"
            if item.get("acknowledged") is False:
                item.setdefault("execution", "本轮已结束，未收到审批确认。")
    row = make_message("codex", text, "", "", {})
    row.update(author="Codex", codex={**ref, "done": True, "delivery": "queued"}, _codex_result=events)
    history.append(row)
    write_tasks(path, history)
    start = codex_start_message(history, ref["job_id"])
    if start:
        diffs.move(path.stem, {start["id"]: row["id"]})
    return True


def recover_codex_receipts(data_dir, *, startup=True):
    """Recover recorded results from abandoned owners without resuming execution."""
    history_lock = data_dir / ".history.lock"
    diffs = CodexDiffs(data_dir)
    if startup:
        with exclusive_file(history_lock):
            migrate_task_records(data_dir)
    # Read the native result outside the writer lock. A concurrent MCP or
    # sidecar may settle the same record first; recheck before committing.
    with ExitStack() as stack:
        client = None
        for path in chat_paths(data_dir):
            try:
                if not startup and not thread_summary(path, timeline_version(path))[-1]:
                    continue  # Completed histories use the existing versioned summary cache.
                records = read_tasks(path)
            except (OSError, ValueError) as exc:
                print(f"Cannot read Codex receipts for {path.stem}: {exc}", file=sys.stderr)
                continue
            for row in unfinished_dispatches(records):
                ref = row["codex"]
                job_id = ref["job_id"]
                owner = row.get("_codex_owner")
                if not startup and not owner:
                    continue
                if owner and (not re.fullmatch(r"[0-9a-f]{32}", owner) or
                              lock_held(data_dir / ".codex-owners" / owner)):
                    continue
                turn_id = ref.get("turn_id") or next((r["codex"]["turn_id"] for r in records
                    if r.get("codex", {}).get("job_id") == job_id and r["codex"].get("turn_id")), "")
                thread_id = ref.get("thread_id", "")
                events = []
                reason = ""
                if thread_id and (turn_id or not (ref.get("resumed") or row.get("feedback"))):
                    try:
                        if client is None and (exe := find_codex_exe(data_dir)):
                            client = stack.enter_context(codex_app_server(exe))
                        if client:
                            events = finished_turn(client, thread_id, turn_id,
                                                   datetime.fromisoformat(row["ts"]).timestamp())
                        else:
                            reason = "未找到 Codex 可执行文件。"
                    except (OSError, RuntimeError, KeyError, ValueError) as exc:
                        reason = f"读取原生回执失败：{str(exc)[:240]}"
                if events:
                    terminal = events[-1]
                    turn_id = terminal["turnId"]
                    text = {"completed": "Codex 已完成本轮任务。", "failed": "Codex 本轮执行失败。",
                            "interrupted": "Codex 本轮已中断。"}[terminal["status"]]
                elif owner:
                    text = "原任务连接已关闭，无法确认本轮执行结果。" + reason + "请先核对原线程，勿自动重派。"
                    events = [{"method": "connection/error", "reason": text, "sequence": 1}]
                else:
                    continue  # A legacy MCP owner may still be running the task.
                with exclusive_file(history_lock):
                    current = read_tasks(path)
                    start = next((r for r in unfinished_dispatches(current)
                                  if r["codex"]["job_id"] == job_id and r["id"] == row["id"]), None)
                    if start and not owners_running(data_dir, dispatch_owners([start]), {}):
                        finish_codex(path, diffs, current, {
                            "job_id": job_id, "thread_id": thread_id, "turn_id": turn_id,
                        }, text, events)


def codex_receipt_text(row, history):
    ref = row["codex"]
    if "request_id" in ref:
        return (f"[{CODEX_REVIEW_TITLE} {row['id']}]\n"
                f"调用 chatops_review，approval_id 为 {row['id']}，先查看这项请求，再按本会话的任务授权决定。")
    job_id = ref["job_id"]
    start = codex_start_message(history, job_id)
    lines = [f"[{CODEX_RECEIPT_TITLE} {job_id}]", "请按原任务验收，把结论或仍需处理的问题回复到本会话。"]
    if start:
        lines.append(start.get("_codex_prompt_preview", start["text"]))
    lines.append(row["text"])
    if ref.get("thread_id"):
        lines.append("Codex 线程 " + ref["thread_id"] + (" / 轮次 " + ref["turn_id"] if ref.get("turn_id") else ""))
    final = ""
    for event in row["_codex_result"]:
        if event.get("kind") == "agentMessage":
            final = event["text"]
        elif "exitCode" in event:
            lines.append(f"最近一次记录的命令退出码为 {event['exitCode']}。")
        elif event.get("kind") == "fileChange" and event.get("status") == "completed":
            lines.append(f"最后一次已应用的补丁涉及 {event['files']} 个文件。")
        elif event["method"] == "turn/completed" and event.get("reason"):
            lines.append("Codex 报告：" + event["reason"])
    lines.append("Codex 最后回复（任务输出）：\n" + final if final else "本轮没有收到 Codex 的最终回复。")
    return "\n".join(lines)


def confirm_codex_receipt(delivery, history):
    if not delivery.startswith((f"[{CODEX_RECEIPT_TITLE} ", f"[{CODEX_REVIEW_TITLE} ")):
        return False
    header = delivery.partition("\n")[0]
    for row in reversed(history):
        ref = row.get("codex", {})
        if (ref.get("delivery") in {"sending", "sent", "unconfirmed"}
                and header == (f"[{CODEX_REVIEW_TITLE} {row['id']}]" if "request_id" in ref else f"[{CODEX_RECEIPT_TITLE} {ref['job_id']}]")
                and normalize_user_delivery(codex_receipt_text(row, history)) == delivery):
            ref["delivery"] = "sent"
            return True
    return False


def user_submission(row, history, *, profile_path: Path | None = None):
    try:
        stickers = scan_stickers() if row.get("sticker_id") or any(r.get("reactions") for r in history) else {}
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        stickers = {}
    text = user_delivery_text(row, stickers)
    feedback = pending_reaction_feedback(history)
    reaction_ids = set()
    if feedback:
        display_name = profile_display_name(profile_path) if profile_path is not None else DEFAULT_DISPLAY_NAME
        lines = [f"[贴表情回应 {row['id']}]"]
        for entry in feedback:
            ref = entry["message"]
            who = message_author(ref, display_name)
            excerpt = " ".join((ref["text"] or ref["sticker_id"]).split())[:100]
            labels = []
            for reaction in entry["reactions"]:
                key = reaction["sticker_id"]
                labels.append(f"「{stickers.get(key, {}).get('description') or key}」（{key}）")
                if instruction := reaction.get("instruction"):
                    labels[-1] += " · " + instruction
                reaction_ids.add(reaction["id"])
            lines.append(f"- 在「{who}：{excerpt}」上贴了 " + "、".join(labels))
        text += "\n\n" + "\n".join([*lines, "[/贴表情回应]"])
    return text, reaction_ids


def delivery_record(row):
    if row["sender"] == "user":
        return row
    return row.get("codex", {})


def finish_recall(path, history, request):
    if request["state"] != "cancelled" and ("step" not in request or
            rewind_state(HOST_CONVERSATIONS / (path.stem + ".db"), request) != "confirmed"):
        return False
    removed = set(request["removed"])
    history[:] = [r for r in history if r["id"] not in removed]
    write_history(path, history)
    return True


def recover_recalls(path, history):
    """Release abandoned claims under the history lock without repeating a host operation."""
    now = time.time()
    changed = False
    for row in history[:]:
        request = row.get("_recall", {})
        state = request.get("state")
        if state == "queued" and now >= request["expires"]:
            request.update(state="failed", error="发送组件未及时领取撤回请求，可以重试。")
            changed = True
        elif state in ("working", "submitted", "cancelled", "unconfirmed") and now >= request["expires"] + 12:
            with suppress(ValueError, OSError, sqlite3.Error):
                if finish_recall(path, history, request):
                    continue
            if state in ("working", "submitted"):
                request.update(state="unconfirmed", error="上次撤回已被领取，反重力尚未确认结果。")
                changed = True
    if changed:
        write_history(path, history)


def deliver_recall(path, lock_path, request, resume, history):
    db = HOST_CONVERSATIONS / (path.stem + ".db")
    outcome = {"state": "unconfirmed", "error": "反重力尚未确认撤回。"}
    try:
        if not resume:
            if time.time() > request["expires"]:
                raise ValueError("撤回请求已过期，请重试。")
            if "queued_input" in request:
                target = next(i for i, r in enumerate(history) if r.get("_recall", {}).get("id") == request["id"])
                stickers = scan_stickers() if any(r.get("sticker_id") for r in history) else {}
                outcome = recall_live_input(db, history, target, request, lambda r: user_delivery_text(r, stickers),
                                            lambda s: without_reaction_feedback(s, history))
            elif request.get("native_id") or rewind_state(db, request) != "ready":
                raise ValueError("原会话已变化，请刷新后再撤回。")
            else:
                revert_conversation(path.stem, request["step"])
                outcome = {"state": "submitted"}
    except ValueError as exc:
        outcome = {"state": "failed", "error": str(exc)}
    except (OSError, KeyError, TypeError, sqlite3.Error):
        pass  # An interrupted request may already have reached the host.
    with exclusive_file(lock_path):
        rows = read_history(path)
        row = next((r for r in rows if r.get("_recall", {}).get("id") == request["id"]), None)
        if row:
            row["_recall"].update(outcome)
            write_history(path, rows)


def deliver_thread(path, send, enabled=lambda: True):
    """Claim each outgoing message before submitting it; return True to retry a blocked lookup."""
    if not CONV_ID_RE.fullmatch(path.stem):
        return
    data_dir = path.parent.parent
    lock_path = data_dir / ".history.lock"
    native = bool(NATIVE_ID.fullmatch(path.stem))
    target_checked = not native
    while True:
        with exclusive_file(lock_path):
            if not enabled():
                return
            history = read_history(path)
            tasks = read_tasks(path)
            # The sender lease excludes another live claim. Settle interrupted
            # submissions even if a later queued item cannot reach the host.
            for records, writer in ((history, write_history), (tasks, write_tasks)):
                interrupted = [state for item in records if (state := delivery_record(item)).get("delivery") == "sending"]
                for state in interrupted:
                    state["delivery"] = "unconfirmed"
                if interrupted:
                    writer(path, records)
            timeline = merge_timeline(history, tasks)
            request = next((r["_recall"] for r in history if
                            r.get("_recall", {}).get("state") in ("queued", "working")), None)
            row = next((item for item in timeline if delivery_record(item).get("delivery") == "queued"), None)
            check_target = not target_checked and bool(request or row)
            if not check_target:
                target_checked = not native
                if request:
                    resume = request["state"] == "working"
                    if not resume:
                        request["state"] = "working"
                        write_history(path, history)
                else:
                    if row is None:
                        return
                    task_delivery = bool(row.get("codex"))
                    if task_delivery:
                        title = CODEX_REVIEW_TITLE if "request_id" in row["codex"] else CODEX_RECEIPT_TITLE
                        text, reaction_ids = codex_receipt_text(row, tasks), set()
                    else:
                        title = USER_DELIVERY_TITLE
                        text, reaction_ids = user_submission(row, timeline, profile_path=data_dir / "profile.json")
                    message_id = row["id"]
                    delivery_record(row)["delivery"] = "sending"
                    if task_delivery:
                        write_tasks(path, tasks)
                    else:
                        write_history(path, history)
        if check_target:
            # Host RPCs may wait for seconds. Never hold the shared history lock
            # across them; reload the queue before claiming any delivery.
            try:
                target = manage_native_conversation("get", path.stem)
            except (KeyError, ValueError, OSError):
                return True  # The message is still queued; no host write was attempted.
            if not target or target["archived"]:
                return
            target_checked = True
            continue
        if request:
            deliver_recall(path, lock_path, request, resume, history)
            continue
        outcome = send(title, text)
        with exclusive_file(lock_path):
            records = read_tasks(path) if task_delivery else read_history(path)
            row = next((item for item in records if item["id"] == message_id), None)
            if row and (state := delivery_record(row)).get("delivery") == "sending":
                state["delivery"] = outcome
                if reaction_ids and outcome == "sent":
                    acknowledge_reactions(records, reaction_ids)
                    tasks = read_tasks(path)
                    if acknowledge_reactions(tasks, reaction_ids):
                        write_tasks(path, tasks)
                if task_delivery:
                    write_tasks(path, records)
                else:
                    write_history(path, records)


def model_state(
    conv_id: str,
    history: list[dict],
    new_messages: list[dict] | None,
    stickers: dict | None,
    limit: int,
    threads: list[dict] | None = None,
    user_message_ids: list[str] | None = None,
    reacted_message: dict | None = None,
) -> dict:
    state = {
        "conversation_id": conv_id,
        "messages": [],
    }
    if stickers is not None:
        state["stickers"] = sticker_catalog(stickers)
    if new_messages is not None:
        state["new_messages"] = new_messages
    if threads is not None:
        state["threads"] = threads
    if user_message_ids:
        state["user_message_ids"] = user_message_ids
    if reacted_message is not None:
        state["reacted_message"] = reacted_message
    budget = MAX_RESULT_BYTES - len(json.dumps(state))
    if budget < 0:
        raise ToolError("这批消息太大，请拆成几批发送。")
    messages = state["messages"]
    for message in reversed(history[max(0, len(history) - max(0, limit)):]):
        message = visible_message(message)
        budget -= len(json.dumps(message)) + 2
        if budget < 0:
            break
        messages.append(message)
    messages.reverse()
    return state


def add_diff_updates(state, updates, cursor, after):
    state["codex_diffs"] = cards = {}
    state["diff_cursor"] = cursor
    if not updates:
        return
    sizes = {}
    total = 0
    for anchor, summary in updates.items():
        size = len(json.dumps({anchor: summary})) + 2
        if after is not None and cards and total + size > MAX_RESULT_BYTES // 2:
            # More changes remain. The next refresh continues from the last card sent.
            state["diff_cursor"] = max(card["revision"] for card in cards.values())
            break
        cards[anchor] = summary
        sizes[anchor] = size
        total += size
    over = len(json.dumps(state)) - MAX_RESULT_BYTES
    if over <= 0:
        return
    rows = state["messages"]
    for i, row in enumerate(rows):
        over -= len(json.dumps(row)) + 2
        if after is None and row["id"] in cards:
            del cards[row["id"]]
            over -= sizes[row["id"]]
        if over <= 0:
            state["messages"] = rows[i + 1:]
            break


def image_format(data: bytes) -> tuple[str, str]:
    if len(data) > MAX_IMAGE_BYTES:
        raise ToolError("表情图片超过 5 MiB。")
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg", "jpg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png", "png"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif", "gif"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "image/webp", "webp"
    raise ToolError("表情图片格式无效。")


def attachment_path(data_dir: Path, attachment_id: str) -> Path:
    if not ATTACHMENT_ID_RE.fullmatch(attachment_id):
        raise ToolError("图片附件编号无效。")
    path = data_dir.resolve() / "attachments" / attachment_id
    if path.resolve() != path:
        raise ToolError("图片附件路径无效。")
    return path


def composer_image(data_dir: Path, image: ComposerImage, remaining: int, force_path: bool):
    encoded = image["data"]
    if len(encoded) > 4 * ((remaining + 2) // 3):
        raise ToolError("每次发送的图片合计最多 5 MiB。")
    try:
        data = base64.b64decode(encoded, validate=True)
        mime, extension = image_format(data)
    except (ValueError, ToolError) as error:
        raise ToolError("请选择有效的 PNG、JPEG、GIF 或 WebP 图片。") from error
    if len(data) > remaining:
        raise ToolError("每次发送的图片合计最多 5 MiB。")
    if mime != image["mimeType"]:
        raise ToolError("图片内容与声明的格式不一致。")
    path = attachment_path(data_dir, image["id"] + "." + extension)
    name = re.sub(r"[\x00-\x1f\x7f]", " ", image["name"][:180]).strip() or "图片"
    return path, data, {
        "id": path.name, "name": name, "mimeType": mime, "path": str(path),
        "include_path": force_path or image["include_path"],
    }


def unbound_image_echo(data_dir: Path, text: str) -> tuple[str, list[dict]]:
    # A host may accept a send before it identifies its conversation. Its text echo
    # carries the local file reference so the next history write can attach it.
    blocks = text.split("\n\n")
    attachments = []
    while blocks and len(attachments) < 5:
        label, separator, location = blocks[-1].partition("\n本地图片路径：")
        if not separator or not label.startswith("附件：") or "\n" in label or "\n" in location:
            break
        attachment_id = Path(location).name
        try:
            path = attachment_path(data_dir, attachment_id)
            if location != str(path) or not path.is_file():
                break
            with path.open("rb") as file:
                mime, extension = image_format(file.read(12))
            if path.suffix != "." + extension:
                break
        except (OSError, ValueError, ToolError):
            break
        attachments.append({
            "id": attachment_id, "name": label.removeprefix("附件：")[:180], "mimeType": mime,
            "path": str(path), "include_path": True,
        })
        blocks.pop()
    return "\n\n".join(blocks), list(reversed(attachments))


def decode_profile_image(url: str, limit: int, label: str) -> tuple[bytes, str]:
    max_encoded = 4 * ((limit + 2) // 3)
    header, _, encoded = url.partition(",")
    if len(encoded) > max_encoded:
        raise ToolError(f"{label}太大。请选择另一张图片。")
    if header not in {"data:image/jpeg;base64", "data:image/png;base64", "data:image/webp;base64"}:
        raise ToolError("请选择 JPG、PNG 或 WebP 图片。")
    try:
        image = base64.b64decode(encoded, validate=True)
        mime, _ = image_format(image)
    except (ValueError, ToolError) as error:
        raise ToolError(f"{label}图片无效。") from error
    if len(image) > limit or header != f"data:{mime};base64":
        raise ToolError(f"{label}图片无效。")
    return image, mime


def background_dimensions(image: bytes, mime: str) -> tuple[int, int]:
    if mime == "image/png":
        if image[8:16] == b"\0\0\0\x0dIHDR" and image.endswith(b"IEND\xaeB\x60\x82"):
            return int.from_bytes(image[16:20], "big"), int.from_bytes(image[20:24], "big")
    elif mime == "image/webp":
        if len(image) < 25 or int.from_bytes(image[4:8], "little") != len(image) - 8:
            return 0, 0
        kind = image[12:16]
        if kind == b"VP8X" and len(image) >= 30 and not image[20] & 2:  # A static extended WebP canvas.
            return 1 + int.from_bytes(image[24:27], "little"), 1 + int.from_bytes(image[27:30], "little")
        if kind == b"VP8 " and image[23:26] == b"\x9d\x01\x2a":
            return int.from_bytes(image[26:28], "little") & 0x3FFF, int.from_bytes(image[28:30], "little") & 0x3FFF
        if kind == b"VP8L" and image[20] == 0x2F:
            size = int.from_bytes(image[21:25], "little")
            return (size & 0x3FFF) + 1, ((size >> 14) & 0x3FFF) + 1
    elif image.endswith(b"\xff\xd9"):
        offset = 2
        while offset + 4 < len(image) and image[offset] == 0xFF:
            while offset < len(image) and image[offset] == 0xFF:
                offset += 1
            if offset + 3 >= len(image):
                break
            marker = image[offset]
            length = int.from_bytes(image[offset + 1:offset + 3], "big")
            if length < 2 or offset + 1 + length > len(image) or marker in (0xDA, 0xD9):
                break
            if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC) and length >= 8:
                height = int.from_bytes(image[offset + 4:offset + 6], "big")
                width = int.from_bytes(image[offset + 6:offset + 8], "big")
                return width, height
            offset += 1 + length
    return 0, 0


def read_sticker(sticker: dict) -> tuple[bytes, str]:
    cache = LIBRARY / ".cache"
    sticker_id = sticker["id"]
    for path in sorted(cache.glob(f"{sticker_id}.*")):
        if path.is_file() and path.stem == sticker_id:
            try:
                with path.open("rb") as file:
                    data = file.read(MAX_IMAGE_BYTES + 1)
                mime, _ = image_format(data)
                return data, mime
            except (OSError, ToolError):
                continue

    url = sticker["image_url"]
    if urlsplit(url).scheme not in {"http", "https"}:
        raise ToolError("表情图片地址无效。")
    try:
        with urlopen(Request(url, headers={"User-Agent": "Codex ChatOps/1.0"}), timeout=12) as response:
            data = response.read(MAX_IMAGE_BYTES + 1)
    except OSError as error:
        raise ToolError("表情图片下载失败。") from error
    mime, extension = image_format(data)
    with exclusive_file(LIBRARY / ".import.lock"):
        current = scan_stickers().get(sticker_id)
        if current is None or current["image_url"] != url:
            raise ToolError("表情已从图库移除或更新。")
        atomic_write(cache / f"{sticker_id}.{extension}", data)
    return data, mime


@lru_cache(maxsize=512)
def sticker_thumbnail(path, version):
    from PIL import Image

    try:
        if version[1] > MAX_IMAGE_BYTES:
            raise ValueError("图片超过大小限制。")
        with Image.open(path) as image:
            if image.width * image.height > 16_000_000:
                raise ValueError("图片尺寸过大。")
            image.thumbnail((THUMBNAIL_EDGE, THUMBNAIL_EDGE))
            frame = image.convert("RGBA" if image.has_transparency_data else "RGB")
        result = BytesIO()
        frame.save(result, "WEBP", quality=68)
        if result.tell() > MAX_THUMBNAIL_BYTES:
            frame.thumbnail((112, 112))
            result = BytesIO()
            frame.save(result, "WEBP", quality=60)
        if result.tell() > MAX_THUMBNAIL_BYTES:
            raise ValueError("缩略图超过大小限制。")
        return "data:image/webp;base64," + base64.b64encode(result.getbuffer()).decode("ascii")
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError) as error:
        raise ToolError("无法生成表情缩略图。") from error


def sticker_thumbnails(sticker_ids, stickers):
    if not 1 <= len(sticker_ids) <= MAX_THUMBNAILS:
        raise ToolError(f"每批请选择 1–{MAX_THUMBNAILS} 张表情。")
    requested = set(sticker_ids)
    paths = {}
    cache = LIBRARY / ".cache"
    for path in sorted(cache.iterdir()) if cache.is_dir() else ():
        if path.stem in requested and path.suffix.lower() in STICKER_EXTENSIONS and path.is_file():
            paths.setdefault(path.stem, []).append(path)
    images, errors = {}, {}
    for sticker_id in dict.fromkeys(sticker_ids):
        if sticker_id not in stickers:
            errors[sticker_id] = "表情不存在。"
            continue
        try:
            for path in paths.get(sticker_id, ()):
                version = file_version(path)
                if version is not None:
                    images[sticker_id] = sticker_thumbnail(path, version)
                    break
            else:
                errors[sticker_id] = "本地图库没有缓存这张原图。"
        except (OSError, ImportError, ToolError) as error:
            errors[sticker_id] = str(error)
    return {"thumbnails": images, "errors": errors}


def sticker_library_dir(root: Path, relative: str) -> Path:
    path = root / relative
    if (path.resolve() != path or not path.is_relative_to(root) or path == root
            or path.relative_to(root).parts[0].casefold() == ".cache"):
        raise ValueError("图库分类路径无效。")
    return path


def sticker_import_batches(selection, folder: bool):
    if not folder:
        files = [Path(path) for path in selection]
        return [("", {}, [(path, path.stem, {}) for path in files])], 0

    root = Path(selection).resolve(strict=True)
    files = [path for path in sorted(root.rglob("*")) if path.is_file() and path.resolve() == path]
    index_path = root / "index.json"
    if index_path in files:
        collections = read_json(index_path)["collections"]
        sources = [(key, info, sticker_library_dir(root, info["path"]) / "meta.json")
                   for key, info in collections.items()]
    else:
        meta_path = root / "meta.json"
        sources = [(root.name, {}, meta_path)] if meta_path in files else []
    if not sources:
        items = [(path, path.stem, {}) for path in files if path != index_path]
        return [("", {"name": root.name}, items)], 0

    images = {}
    for path in files:
        if path.suffix.lower() in STICKER_EXTENSIONS:
            images.setdefault(path.stem.casefold(), []).append(path)
    used = {index_path}
    missing = 0
    batches = []
    for key, info, meta_path in sources:
        if meta_path not in files:
            raise ValueError(f"找不到分类的 meta.json：{key}")
        used.add(meta_path)
        items = []
        for sticker_id, entry in read_json(meta_path).items():
            matches = images.get(sticker_id.casefold(), [])
            path = next((item for item in matches if item.parent == root / ".cache"), None)
            if path is None:
                path = next((item for item in matches if item.is_relative_to(meta_path.parent)), None)
            if path is None:
                missing += 1
                continue
            used.add(path)
            items.append((path, sticker_id, entry))
        batches.append((key, {"name": key, **info}, items))
    return batches, sum(path not in used for path in files) + missing


def validated_sticker(path: Path, image_module, image_sequence) -> tuple[bytes, str]:
    if path.suffix.lower() not in STICKER_EXTENSIONS:
        raise ValueError("不支持的图片格式。")
    with path.open("rb") as stream:
        data = stream.read(MAX_IMAGE_BYTES + 1)
    mime, extension = image_format(data)
    if (path.suffix.lower().replace(".jpeg", ".jpg") != "." + extension
            or extension == "gif" and not data.endswith(b";")):
        raise ValueError("图片内容无效。")
    with image_module.open(BytesIO(data), formats=[mime.removeprefix("image/").upper()]) as image:
        image.verify()
    with image_module.open(BytesIO(data)) as image:
        pixels = 0
        for frame in image_sequence.Iterator(image):
            width, height = frame.size
            pixels += width * height
            if width * height > 16_000_000 or pixels > 64_000_000:
                raise ValueError("图片尺寸或动画帧数过大。")
            frame.load()
    return data, extension


class StickerLibraryEdit:
    def __init__(self, root, rollback, cleanup):
        self.root = root
        self.cache = root / ".cache"
        self.index_path = root / "index.json"
        self.rollback = rollback
        self.cleanup = cleanup
        self.trash = None
        if self.cache.resolve() != self.cache or self.index_path.resolve() != self.index_path:
            raise ValueError("图库索引或缓存路径无效。")
        self.index_before = self.index_path.read_bytes() if self.index_path.exists() else None
        self.index = (json.loads(self.index_before) if self.index_before is not None
                      else {"version": "1.0", "revision": 0, "collections": {}})
        self.collections = self.index["collections"]
        self.metadata = {}
        self.changed = set()
        self.cached = {}
        for key, info in self.collections.items():
            path = sticker_library_dir(root, info["path"]) / "meta.json"
            if path.resolve() != path:
                raise ValueError(f"图库分类元数据路径无效：{key}")
            before = path.read_bytes() if path.exists() else None
            self.metadata[key] = (path, before, json.loads(before) if before is not None else {})
        for path in self.cache.iterdir() if self.cache.exists() else ():
            if path.suffix.lower() in STICKER_EXTENSIONS:
                self.cached.setdefault(path.stem.casefold(), []).append(path)

    def entries(self, key):
        return self.metadata[key][2]

    def collection(self, name, source_key="", info=None):
        info = info or {}
        if name == "未分类" and not source_key:
            source_key = UNCATEGORIZED
        if source_key:
            for key in self.collections:
                if key.casefold() == source_key.casefold():
                    return key
        else:
            matches = [key for key, value in self.collections.items() if value["name"] == name]
            if len(matches) > 1:
                raise ValueError(f"存在多个同名分类：{name}，请指定分类编号。")
            if matches:
                return matches[0]
        slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", source_key or name)[:72].strip("-_").lower()
        base = (slug if source_key and slug and not WINDOWS_DEVICE_NAME.fullmatch(slug)
                else "import-" + (slug or "stickers"))
        directory = base
        reserved_dirs = {path.parent for path, _, _ in self.metadata.values()}
        reserved_keys = {key.casefold() for key in self.collections}
        number = 2
        while ((self.root / directory).exists() or self.root / directory in reserved_dirs
               or directory.casefold() in reserved_keys):
            directory = f"{base}-{number}"
            number += 1
        key = source_key or directory
        self.metadata[key] = (sticker_library_dir(self.root, directory) / "meta.json", None, {})
        self.collections[key] = {
            "path": directory + "/", "name": name, "count": 0, "vibe_count": 0,
            "vibe": info.get("vibe", ""), "best_for": info.get("best_for", []),
            "avoid_when": info.get("avoid_when", []),
        }
        if aliases := sticker_aliases(info):
            self.collections[key]["aliases"] = aliases
        return key

    def record_changes(self, key, delta):
        info = self.collections[key]
        info["vibe_count"] = max(0, info.get("vibe_count", info["count"]) + delta)
        info["count"] = len(self.entries(key))
        self.changed.add(key)

    def install_cache(self, sticker_id, extension, data):
        target = self.cache / f"{sticker_id}.{extension}"
        if not atomic_write(target, data, expected=None):
            raise ValueError("图库缓存刚被修改，请重试。")
        self.rollback.callback(target.unlink, missing_ok=True)
        self.cached[sticker_id.casefold()] = [target]

    def write_json(self, path, value, before, message):
        data = (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
        if not atomic_write(path, data, expected=before):
            raise ValueError(message)
        self.rollback.callback(self.restore, path, data, before)

    @staticmethod
    def restore(path, data, before):
        if before is not None:
            atomic_write(path, before, expected=data)
        elif path.read_bytes() == data:
            path.unlink()

    def stage_remove(self, path):
        if path.resolve() != path:
            raise ValueError("待删除的图库路径无效。")
        if not path.exists():
            return
        if self.trash is None:
            self.trash = Path(self.cleanup.enter_context(tempfile.TemporaryDirectory(
                prefix=".sticker-delete-", dir=self.root,
            )))
        target = self.trash / uuid4().hex
        path.replace(target)
        self.rollback.callback(target.replace, path)

    def drop_collection(self, key):
        directory = self.metadata[key][0].parent
        for other, (path, _, _) in self.metadata.items():
            if other != key and (path.is_relative_to(directory) or directory.is_relative_to(path.parent)):
                raise ValueError("这个目录与其它图库分类重叠，无法删除。")
        self.stage_remove(directory)
        del self.metadata[key]
        del self.collections[key]
        self.changed.add(key)

    def drop_cached(self, ids):
        remaining = {item.casefold() for _, _, entries in self.metadata.values() for item in entries}
        for folded in {item.casefold() for item in ids} - remaining:
            for path in self.cached.get(folded, ()):
                if path.is_file() or path.is_symlink():
                    self.stage_remove(path)

    def commit(self):
        if not self.changed:
            return
        for key in self.changed & self.metadata.keys():
            path, before, entries = self.metadata[key]
            self.write_json(path, entries, before, "图库分类刚被修改，请重试。")
        self.index["revision"] = self.index.get("revision", 0) + 1
        self.write_json(self.index_path, self.index, self.index_before, "图库索引刚被修改，请重试。")


@contextmanager
def edit_sticker_library():
    root = LIBRARY.resolve()
    with exclusive_file(root / ".import.lock"), ExitStack() as cleanup, ExitStack() as rollback:
        library = StickerLibraryEdit(root, rollback, cleanup)
        yield library
        library.commit()
        rollback.pop_all()


def import_stickers(selection, *, folder: bool, collection_name: str, tags: str) -> dict:
    try:
        from PIL import Image, ImageSequence
    except ImportError as error:
        raise ToolError("导入表情需要当前 Python 环境中的 Pillow。") from error

    collection_name = "" if folder else collection_name.strip()
    if len(collection_name) > 80 or any(ord(char) < 32 for char in collection_name) or len(tags) > 400:
        raise ToolError("分类名称最多 80 字，标签最多 400 字。")
    extra_tags = [tag.strip() for tag in re.split("[,，]", tags) if tag.strip()]
    batches, skipped = sticker_import_batches(selection, folder)
    imported = []
    destinations = {}
    with edit_sticker_library() as library:
        owners = {sticker_id.casefold(): key for key in library.collections for sticker_id in library.entries(key)}
        original_keys = set(library.collections)
        for source_key, info, items in batches:
            name = (info.get("name") if source_key else collection_name or info.get("name")) or "未分类"
            key = library.collection(name, source_key, info)
            entries = library.entries(key)
            destination = destinations.setdefault(key, {
                "collection_key": key, "collection_name": library.collections[key]["name"], "added": 0,
            })
            batch_added = 0
            for path, source_id, entry in items:
                try:
                    data, extension = validated_sticker(path, Image, ImageSequence)
                except (OSError, ValueError, SyntaxError, ToolError, Image.DecompressionBombError):
                    skipped += 1
                    continue
                stem = re.sub(r"[^A-Za-z0-9._-]+", "-", source_id)[:100].strip("._-") or "sticker"
                if WINDOWS_DEVICE_NAME.fullmatch(stem.split(".", 1)[0]):
                    stem = "sticker-" + stem
                sticker_id = stem
                number = 2
                while sticker_id.casefold() in owners or sticker_id.casefold() in library.cached:
                    folded = sticker_id.casefold()
                    if owners.get(folded) == key and any(
                        item.resolve() == item and item.stat().st_size == len(data) and item.read_bytes() == data
                        for item in library.cached.get(folded, ()) if item.is_file()
                    ):
                        sticker_id = ""
                        break
                    sticker_id = f"{stem}-{number}"
                    number += 1
                if not sticker_id:
                    skipped += 1
                    continue
                library.install_cache(sticker_id, extension, data)
                owners[sticker_id.casefold()] = key
                entries[sticker_id] = {
                    "description": entry.get("description") or path.stem,
                    "tags": list(dict.fromkeys([*sticker_labels(entry.get("tags", [])), *extra_tags])),
                    **{field: entry.get(field, "") for field in ("occasion", "source_url", "image_url", "query")},
                }
                if aliases := sticker_aliases(entry):
                    entries[sticker_id]["aliases"] = aliases
                batch_added += 1
                imported.append(sticker_id)
            if batch_added:
                library.record_changes(key, batch_added)
                destination["added"] += batch_added
        for key in library.collections.keys() - original_keys - library.changed:
            del library.collections[key]

    single = next(iter(destinations.values())) if len(destinations) == 1 else {}
    return {
        "added": len(imported), "skipped": skipped, "imported_ids": imported,
        "collection_key": single.get("collection_key"), "collection_name": single.get("collection_name"),
        "destinations": list(destinations.values()), "revision": library.index.get("revision", 0),
        "collections": sorted({item["collection_name"] for item in destinations.values() if item["added"]}),
        "stickers": sticker_catalog(scan_stickers()),
    }


def sticker_details(sticker):
    detail = sticker_catalog({sticker["id"]: sticker})[0]
    detail.setdefault("tags", [])
    return detail


def mutate_stickers(action, sticker_id, collection_key, collection_name, description, tags, confirm):
    with edit_sticker_library() as library:
        if action == "delete_collection":
            if collection_key not in library.collections:
                raise ToolError("表情分类不存在。")
            if collection_key.casefold() == "feedback":
                raise ToolError("内置反馈分类受保护。")
            if not confirm:
                raise ToolError("请确认删除整个分类。")
            removed = list(library.entries(collection_key))
            library.drop_collection(collection_key)
            library.drop_cached(removed)
            result = {"removed_ids": removed, "removed_collection_key": collection_key}
        else:
            matches = [key for key in library.collections if sticker_id in library.entries(key)]
            if len(matches) != 1:
                raise ToolError("表情不存在，或编号在多个分类中重复。")
            source, = matches
            if source.casefold() == "feedback":
                raise ToolError("内置反馈表情受保护。")
            entries = library.entries(source)
            if action == "delete_sticker":
                del entries[sticker_id]
                removed_collection = None
                if not entries:
                    library.drop_collection(source)
                    removed_collection = source
                else:
                    library.record_changes(source, -1)
                library.drop_cached([sticker_id])
                result = {"removed_ids": [sticker_id], "removed_collection_key": removed_collection}
            else:
                if collection_key is not None and collection_name is not None:
                    raise ToolError("请只指定分类编号或分类名称。")
                destination = source
                if collection_name is not None:
                    name = collection_name.strip()
                    if not 1 <= len(name) <= 80 or any(ord(char) < 32 for char in name):
                        raise ToolError("分类名称须为 1–80 个字符，并且写在一行。")
                    destination = library.collection(name)
                elif collection_key is not None:
                    if collection_key not in library.collections:
                        raise ToolError("表情分类不存在。")
                    destination = collection_key
                if destination.casefold() == "feedback":
                    raise ToolError("内置反馈分类受保护。")
                before = entries[sticker_id]
                entry = dict(before)
                if description is not None:
                    if len(description) > 2000:
                        raise ToolError("表情描述最多 2000 字。")
                    entry["description"] = description.strip()
                if tags is not None:
                    if sum(map(len, tags)) + max(0, len(tags) - 1) > 400:
                        raise ToolError("标签合计最多 400 字。")
                    entry["tags"] = list(dict.fromkeys(tag.strip() for tag in tags if tag.strip()))
                if destination != source:
                    del entries[sticker_id]
                    library.entries(destination)[sticker_id] = entry
                    library.record_changes(source, -1)
                    library.record_changes(destination, 1)
                elif entry != before:
                    entries[sticker_id] = entry
                    library.record_changes(source, 0)
                detail = {
                    **entry, "id": sticker_id, "collection_key": destination,
                    "collection": library.collections[destination]["name"],
                    "aliases": [*sticker_aliases(entry), *sticker_aliases(library.collections[destination])],
                }
                result = {"sticker": sticker_details(detail), "previous_collection_key": source}
    return {**result, "revision": library.index.get("revision", 0)}


def host_config_path(data_dir: Path) -> Path:
    home = data_dir.parents[2] if data_dir.parent.name == "plugin_data" else Path.home() / ".gemini"
    return home / "config" / "config.json"


def sender_status(data_dir: Path, config: Path) -> dict:
    status = {
        "config": str(config),
        "logs": str(config.parents[1] / "antigravity" / "sidecar_data" / SENDER_SIDECAR / "logs"),
    }
    try:
        enabled = sender_setting(config)
        status.update(enabled=enabled, online=enabled and sender_online(data_dir))
    except (OSError, ToolError) as exc:
        status["error"] = str(exc)
    return status


class RequestCancellation(Middleware):
    async def on_request(self, context, call_next):
        try:
            return await call_next(context)
        finally:
            # MCP 1.26 already replied to a cancellation while a synchronous tool was running.
            await checkpoint_if_cancelled()


def create_server(data_dir: Path, *, host_config: Path | None = None) -> FastMCP:
    owner = uuid4().hex

    @asynccontextmanager
    async def lifespan(_server):
        lease = data_dir / ".codex-owners" / owner
        def startup_housekeeping():
            recover_codex_receipts(data_dir)
            with exclusive_file(data_dir / ".history.lock"):
                prune_attachments(data_dir)
        try:
            with exclusive_file(lease):
                try:
                    await asyncio.to_thread(startup_housekeeping)
                    yield {}
                finally:
                    # Keep the owner's lease until its child connections have
                    # been closed and their final receipts have been recorded.
                    with CancelScope(shield=True):
                        process = voice.process
                        voice.stop()
                        await asyncio.to_thread(codex.shutdown)
                        if process is not None:
                            await process.communicate()
        finally:
            with suppress(PermissionError):
                lease.unlink(missing_ok=True)

    mcp = FastMCP("Codex ChatOps", lifespan=lifespan, middleware=[RequestCancellation()])
    host_config = host_config or host_config_path(data_dir)
    history_lock_path = data_dir / ".history.lock"
    playback_lock = Lock()
    profile_lock = Lock()
    favorites_lock = Lock()
    picker_lock = asyncio.Lock()
    played_path = data_dir / "played.json"
    profile_path = data_dir / "profile.json"
    favorites_path = data_dir / "favorites.json"
    voice = VoiceWorker(data_dir.resolve() / "voice-runtime")

    diffs = CodexDiffs(data_dir)
    input_versions = {}
    catalog_lock = Lock()
    catalog = None
    catalog_until = 0
    catalog_stamp = None

    def native_threads(*, reconcile=True):
        nonlocal catalog, catalog_until, catalog_stamp
        with catalog_lock:
            try:
                stamp = (data_dir / ".sender.lock").stat().st_mtime_ns
            except OSError:
                stamp = None
            if time.monotonic() >= catalog_until or stamp != catalog_stamp:
                try:
                    items = {item["id"]: item for item in manage_conversation(data_dir, "list")}
                    if not reconcile:
                        return items
                    catalog = items
                    for path in chat_paths(data_dir):
                        if path.stem not in catalog and not (HOST_CONVERSATIONS / (path.stem + ".db")).is_file():
                            with suppress(KeyError, ValueError, OSError):
                                purge_missing_conversation(path, lambda action, cid: manage_conversation(data_dir, action, cid))
                    catalog_until = time.monotonic() + (20 if stamp else 2)
                except (KeyError, ValueError, OSError):
                    if not reconcile:
                        return None
                    catalog = None
                    catalog_until = time.monotonic() + 2
                catalog_stamp = stamp
            return catalog

    @mcp.tool(meta=APP_ONLY)
    def chat_create_conversation(source_id: str = "") -> ToolResult:
        """在当前反重力项目中创建空会话。"""
        nonlocal catalog_until
        try:
            item = manage_conversation(data_dir, "create", normalize_conv_id(source_id))
            conv = normalize_conv_id(item["id"])
            if not conv:
                raise ValueError("反重力没有返回新会话 ID。")
        except (KeyError, ValueError, OSError) as exc:
            raise ToolError(str(exc)) from exc
        with catalog_lock:
            catalog_until = 0
        return ToolResult(content="已新建会话。", structured_content={"conversation_id": conv})

    @mcp.tool(meta=APP_ONLY)
    def chat_delete_conversation(conversation_id: str) -> ToolResult:
        """永久删除反重力会话及其赛博监工聊天记录。"""
        nonlocal catalog_until
        conv = normalize_conv_id(conversation_id)
        if not conv:
            raise ToolError("请指定要删除的会话。")
        try:
            with exclusive_file(history_lock_path):
                if owners_running(data_dir, dispatch_owners(read_tasks(thread_path(data_dir, conv))), {}):
                    raise ToolError("请先结束该会话中的 Codex 任务，再删除会话。")
            manage_conversation(data_dir, "delete", conv)
            with exclusive_file(history_lock_path):
                remove_conversation_files(thread_path(data_dir, conv))
                drop_thread_read(data_dir, conv)
                input_versions.pop(conv, None)
        except (KeyError, ValueError, OSError, sqlite3.Error) as exc:
            raise ToolError(str(exc)) from exc
        with catalog_lock:
            catalog_until = 0
        return ToolResult(content="已删除会话。", structured_content={"conversation_id": conv})

    @mcp.tool(meta=APP_ONLY)
    def chat_archive_conversation(conversation_id: str, archived: bool = True) -> ToolResult:
        """归档或取消归档反重力会话。"""
        nonlocal catalog_until
        conv = normalize_conv_id(conversation_id)
        if not conv:
            raise ToolError("请指定要操作的会话。")
        try:
            manage_conversation(data_dir, "archive" if archived else "unarchive", conv)
        except (KeyError, ValueError, OSError) as exc:
            raise ToolError(str(exc)) from exc
        with catalog_lock:
            catalog_until = 0
        return ToolResult(
            content="已归档会话。" if archived else "已取消归档会话。",
            structured_content={"conversation_id": conv, "archived": bool(archived)},
        )

    def sync_host(path, history, stickers=None, *, snapshot=None):
        def writable():
            # Reconciliation can mutate links before a failed write. Keep the cached disk view immutable.
            nonlocal history
            history = read_history(path)
            return history

        def catalog():
            nonlocal stickers
            if stickers is None:
                stickers = scan_stickers()
            return stickers

        def make_user(prompt):
            text, sticker = user_delivery_parts(prompt, catalog() if STICKER_NOTE_RE.search(prompt) else {})
            text, attachments = unbound_image_echo(data_dir, text)
            if text or sticker or attachments:
                return make_message("user", text, sticker, uuid4().hex, stickers, attachments=attachments)

        try:
            stamp = file_version(path)
            version, old_stamp = input_versions.get(path.stem, (None, None))
            version, changed = sync_inputs(HOST_CONVERSATIONS / (path.stem + ".db"), history,
                                           lambda r: user_delivery_text(r, catalog() if r.get("sticker_id") else {}),
                                           lambda s: without_reaction_feedback(s, history), make_user,
                                           stamp[0] / 1e9 if stamp and not history else 0,
                                           version, rescan=stamp != old_stamp,
                                           queued=snapshot.queued if snapshot else None,
                                           mutable_history=writable if snapshot else None)
            if changed:
                write_history(path, history)
                stamp = file_version(path)
            input_versions[path.stem] = version, stamp
            return version
        except (sqlite3.Error, ValueError, OSError):
            return None

    def report_codex(job, action: Literal["start", "started", "thread", "diff", "request", "reply", "submitted", "ack", "execution", "finish"], text, request=None):
        if action == "diff":
            files = list(patch_files(text))
            if text.strip() and not files:
                return False
        if action == "started":
            # Reuse this turn's initialized app-server outside registry and history locks.
            project_name = codex_project_name(job.cwd, job.client)
        path = thread_path(data_dir, job.conversation)
        with exclusive_file(history_lock_path):
            if action == "start" and local_conversation_status(job.conversation) == "unavailable":
                raise ValueError("原会话暂不可用，不能派单。")
            history = read_tasks(path)
            if action in {"started", "thread"}:
                start = codex_start_message(history, job.job_id)
                if start:
                    ref = {**start["codex"], "thread_id": job.thread_id, "turn_id": job.turn_id}
                    if action == "started":
                        ref["project_name"] = project_name
                    if name := codex_thread_name(text):
                        ref["thread_name"] = name
                    display = start["text"]
                    if "resumed" in ref:
                        if job.cwd and not ref.get("project_name"):
                            ref["project_name"] = job.cwd.name or job.cwd.anchor
                        display = codex_dispatch_text(ref)
                    if ref != start["codex"] or display != start["text"]:
                        start.update(codex=ref, text=display)
                        write_tasks(path, history)
                return bool(start)
            if action == "diff":
                start = codex_start_message(history, job.job_id)
                if start:
                    diffs.replace(job.conversation, start["id"], files)
                return bool(start)
            receipts = [m["codex"] for m in reversed(history) if m.get("codex", {}).get("job_id") == job.job_id]
            if action == "request" and any(ref.get("turn_id") == request["turnId"] and
                                           ref.get("request_id") == request["requestId"] for ref in receipts):
                return False
            if action in {"reply", "submitted", "ack"}:
                for ref in receipts:
                    if ref.get("turn_id") == request["turnId"] and ref.get("request_id") == request["requestId"]:
                        if action == "ack":
                            ref["acknowledged"] = True
                        else:
                            ref["reply"] = text
                            if ref.get("delivery") == "queued":
                                ref["delivery"] = "cancelled"
                            if action == "submitted":
                                ref["acknowledged"] = False
                                if request.get("reviewed_by"):
                                    ref["reviewed_by"] = request["reviewed_by"]
                        write_tasks(path, history)
                        return True
                return False
            if action == "execution":
                for ref in receipts:
                    if ref.get("turn_id") == request["turnId"] and ref.get("item_id") == request["itemId"]:
                        ref["execution"] = text
                write_tasks(path, history)
                return True
            if action == "start":
                if receipts:
                    return False
                thread_name = ""
                project_name = (job.cwd.name or job.cwd.anchor) if job.cwd else ""
                if job.thread_id:
                    linked = [row for row in history if row.get("codex", {}).get("thread_id") == job.thread_id]
                    if not linked:
                        raise ValueError("请使用当前会话里回执上的 Codex 线程 ID。")
                    # A resume records the requested settings before the RPC. Only
                    # a native turn ID proves that the change took effect.
                    previous = next((ref for row in reversed(linked) if "resumed" in (ref := row["codex"])
                                     and (not ref["resumed"] or ref.get("turn_id"))), {})
                    if job.reviewer is None:
                        job.reviewer = previous.get("reviewer")
                    if job.sandbox is None and previous.get("sandbox") == "read-only":
                        job.sandbox = "read-only"
                    if job.approval_policy is None and previous.get("approval_policy") in {"untrusted", "on-request", "never"}:
                        job.approval_policy = previous["approval_policy"]
                    finished = {row["codex"]["job_id"] for row in linked if row["codex"]["done"]}
                    for row in linked:
                        lease = row.get("_codex_owner", "")
                        if (row["codex"]["job_id"] not in finished and lease and
                                (lease == owner or (re.fullmatch(r"[0-9a-f]{32}", lease) and
                                                    lock_held(data_dir / ".codex-owners" / lease)))):
                            raise ValueError("这条 Codex 会话还有一轮在运行，请在那轮任务上给反馈。")
                    for row in linked:
                        row["codex"].pop("satellite_closed", None)
                    project_name = next((row["codex"]["project_name"] for row in reversed(linked)
                                         if row["codex"].get("project_name")), "")
                    if not project_name and job.cwd:
                        project_name = job.cwd.name or job.cwd.anchor
                    thread_name = next((row["codex"]["thread_name"] for row in reversed(linked)
                                        if row["codex"].get("thread_name")), "")
            ref = {"job_id": job.job_id, "thread_id": job.thread_id, "turn_id": job.turn_id}
            if action == "finish":
                events = sorted(job.result_events.values(), key=lambda e: e["sequence"])
                seed_thread_read(data_dir, job.conversation, merge_timeline(read_history(path), history))
                return finish_codex(path, diffs, history, ref, text, events)
            message = make_message("codex", text, "", "", {})
            message["author"] = "Codex"
            message["codex"] = {**ref, "done": False}
            if action == "start":
                job.reviewer = job.reviewer or load_workflow(data_dir)["reviewer"]
                message["_codex_owner"] = owner
                message["_codex_prompt_preview"] = text
                message["codex"].update(resumed=bool(job.thread_id), project_name=project_name, thread_name=thread_name, reviewer=job.reviewer)
                if job.sandbox:
                    message["codex"]["sandbox"] = job.sandbox
                if job.approval_policy:
                    message["codex"]["approval_policy"] = job.approval_policy
                message["text"] = codex_dispatch_text(message["codex"])
                if job.feedback:
                    message["feedback"] = job.feedback
            if action == "request":
                message["codex"]["request_id"] = request["requestId"]
                message["codex"]["item_id"] = request.get("itemId")
                if job.reviewer == "assistant" and request["method"] in APPROVAL_TITLES:
                    message["codex"]["delivery"] = "queued"
            seed_thread_read(data_dir, job.conversation, merge_timeline(read_history(path), history))
            history.append(message)
            write_tasks(path, history)
        return True

    codex = CodexTasks(report_codex, data_dir)

    def claim_playback(key: str) -> bool:
        with playback_lock:
            try:
                played_batches = read_json(played_path)
            except FileNotFoundError:
                played_batches = []
            if key in played_batches:
                return False
            played_batches.append(key)
            atomic_write(played_path, json.dumps(played_batches[-MAX_PLAYED_BATCHES:]).encode("utf-8"))
        return True

    speech_checked = set()

    def read_speech_history(path):
        # Callers hold the history lock. Migrate older playback records when this chat is opened.
        history = read_history(path)
        if not history or path in speech_checked:
            return history
        try:
            played = read_json(played_path)
        except FileNotFoundError:
            played = []
        except (OSError, ValueError):
            return history
        if not isinstance(played, list):
            return history
        claimed_parts = {}
        claimed_batches = set()
        for key in played:
            if not isinstance(key, str):
                continue
            match = re.fullmatch(r"voice:([0-9a-f]{32})(?::([0-9a-f]{32}))?:([0-9]{1,10})", key)
            if not match:
                continue
            batch_id, message_id, part = match.groups()
            if message_id is None:
                claimed_batches.add(batch_id)
            else:
                claimed_parts[message_id] = max(claimed_parts.get(message_id, 0), int(part) + 1)
        if claimed_parts or claimed_batches:
            start = next((i for i, message in enumerate(history)
                          if message["id"] in claimed_parts or message.get("batch_id") in claimed_batches), len(history))
            changed = False
            for message in reversed(history[start:]):
                if message["sender"] == "user" and visible_message(message).get("delivery") in (None, "sent"):
                    break
                if (message["sender"] != "assistant" or "speech_part" in message
                        or message.get("batch_id") in claimed_batches):
                    continue
                part = claimed_parts.get(message["id"], 0)
                if part < len(speech_chunks(message)):
                    message["speech_part"] = part
                    changed = True
            if changed:
                write_history(path, history)
        speech_checked.add(path)
        return history

    @dataclass
    class PollHistory:
        rows: list
        revision: str
        closed: list | None
        votes: list
        queued: bool
        recalls: bool
        approvals: tuple
        positions: dict
        satellites: dict
        turn_starts: tuple
        codex_owners: frozenset
        chat_rows: list

    @lru_cache(maxsize=2)
    def poll_history(path, version):
        chat_rows = read_speech_history(path)
        task_rows = read_tasks(path)
        rows = merge_timeline(chat_rows, task_rows)
        refs = [row["codex"] for row in rows if row.get("codex")]
        if refs:
            diffs.move(path.stem, completed_diff_anchors(rows))
        names, summaries = {}, {}
        for row in rows:
            ref = row.get("codex", {})
            thread_id = ref.get("thread_id")
            if not thread_id:
                continue
            names.setdefault(thread_id, "")
            if name := codex_thread_name(ref.get("thread_name")):
                names[thread_id] = name
            if thread_id not in summaries and not ref.get("done") and "request_id" not in ref:
                if summary := codex_task_summary(row):
                    summaries[thread_id] = summary
        titles = {thread_id: name or summaries.get(thread_id) or "Codex · " + thread_id[:8]
                  for thread_id, name in names.items()}
        return PollHistory(rows, uuid4().hex,
                           sorted({ref["thread_id"] for ref in refs if ref.get("satellite_closed")}) if refs else None,
                           pending_reaction_feedback(rows, votes_only=True),
                           any(row.get("_native_turn", {}).get("queued") for row in chat_rows),
                           any(row.get("_recall", {}).get("state") in {
                               "queued", "working", "submitted", "cancelled", "unconfirmed"} for row in chat_rows),
                           tuple((row["id"], row["codex"]) for row in rows
                                 if "request_id" in row.get("codex", {}) and not row["codex"].get("reply")),
                           {row["id"]: i for i, row in enumerate(rows)}, titles,
                           tuple(i for i, row in enumerate(rows) if row.get("sender") == "user"
                                 and (not i or rows[i - 1].get("sender") != "user")),
                           dispatch_owners(task_rows), chat_rows)

    poll_stickers = None
    sticker_revision = ""

    def load_favorites() -> list[dict]:
        return sorted(read_history(favorites_path), key=lambda item: item["saved_at"], reverse=True)

    @mcp.resource(
        APP_URI,
        name="赛博监工",
        mime_type="text/html;profile=mcp-app",
        meta={"ui": {"prefersBorder": False, "csp": {"resourceDomains": ["https://www.gstatic.com"]}}},
    )
    def app_html() -> str:
        return APP_HTML.read_text(encoding="utf-8")

    @mcp.tool(annotations=ToolAnnotations(readOnlyHint=True))
    def chatops_codex_info(cwd: str | None = None) -> ToolResult:
        """Check Codex login, available models, reasoning efforts and receipt delivery. Pass the actual project cwd to also discover existing Git worktrees and overlapping live task directories in this service. No task or worktree is created."""
        if cwd is not None and (not Path(cwd).is_absolute() or not Path(cwd).is_dir()):
            raise ToolError("请提供存在的项目绝对路径。")
        status = runtime_status(data_dir, probe=True, cwd=cwd)
        result = {key: status[key] for key in ("codex_home", "codex_detected", "codex_error", "codex_probe", "login_command") if key in status}
        if not result["codex_detected"] and not result["codex_error"]:
            result["codex_error"] = "未找到 Codex CLI，请在插件设置 → 运行环境中指定可执行文件。"
        result["sender"] = sender_status(data_dir, host_config)
        if cwd is not None:
            worktrees = read_git_worktrees(Path(cwd))
            result["worktrees"] = worktrees
            result["active_workspace_overlap"] = codex.workspace_activity(cwd)
        return ToolResult(structured_content=result)

    @mcp.tool(meta={"ui": {"visibility": ["app", "model"]}})
    def chatops_codex(conversation_id: str, message: str, cwd: str | None = None, job_id: str = "",
                         model: str = "", reasoning: str = "", resume_thread: str = "",
                         sandbox: Literal["read-only", "workspace-write", "danger-full-access"] | None = None,
                         approval_policy: Literal["on-request", "untrusted", "never"] | None = None,
                         reviewer: Literal["assistant", "user"] | None = None) -> ToolResult:
        """用户要求执行工作时，按授权派发 Codex 任务。

        新会话传项目绝对路径 cwd，续聊传当前聊天回执里的 resume_thread。
        job_id 仅用于重试同一次派单。按任务授权填写 sandbox，用户亲审时传 reviewer=user。
        """
        conv = normalize_conv_id(conversation_id)
        if not conv or (job_id and not CONV_ID_RE.fullmatch(job_id)):
            raise ToolError("需要有效的会话和任务标识。")
        if resume_thread and not CONV_ID_RE.fullmatch(resume_thread):
            raise ToolError("请提供完整的 Codex 线程 ID。")
        try:
            job_id, dispatched = codex.start(conv, cwd, message, model=model, reasoning=reasoning,
                                             job_id=job_id, resume_thread=resume_thread, sandbox=sandbox,
                                             approval_policy=approval_policy, reviewer=reviewer)
        except (ValueError, OSError) as exc:
            raise ToolError(str(exc)) from exc
        result = {"job_id": job_id, "dispatched": dispatched}
        if not dispatched:
            return ToolResult(content=f"编号 {job_id} 已受理过，本次返回原派单。续聊请传 resume_thread 并省略 job_id。",
                              structured_content=result)
        sender = sender_status(data_dir, host_config)
        result["sender"] = sender
        if sender.get("online"):
            note = "本轮可以结束。后台组件会将审批通知及任务回执发回本会话。"
        elif "error" in sender:
            note = "无法读取投递设置，请在侧栏查看审批与回执。" + sender["error"]
        elif sender["enabled"]:
            note = "后台投递暂未上线，请在侧栏查看审批与回执。组件上线后会送回待处理消息。"
        else:
            note = "请在侧栏查看审批与回执。开启插件设置中的「跨会话发送与任务回执」后才会自动送回。"
        return ToolResult(content=f"派单编号 {job_id}。{note}", structured_content=result)

    @mcp.tool(meta={"ui": {"visibility": ["model"]}})
    def chatops_review(conversation_id: str, approval_id: str,
                          action: Literal["inspect", "accept", "acceptForSession", "decline", "cancel"] = "inspect") -> ToolResult:
        """助手负责本次审批。先查看原请求，再对任务范围内的操作直接作决定。需要用户裁决时，只问具体操作。"""
        conv = normalize_conv_id(conversation_id)
        if not conv:
            raise ToolError("需要派单会话标识。")
        with exclusive_file(history_lock_path):
            history = read_tasks(thread_path(data_dir, conv))
            ref = next((r["codex"] for r in history
                        if r["id"] == approval_id and "request_id" in r.get("codex", {}) and "delivery" in r["codex"]), None)
        if not ref:
            raise ToolError("本会话没有这项审批。")
        if ref.get("reply"):
            return ToolResult(content=ref["reply"], structured_content={"pending": False, "reply": ref["reply"]})
        try:
            job = codex.get(conv, ref["job_id"])
            result = job.answer(ref["thread_id"], ref["turn_id"], ref["request_id"], action, {}, model_review=True)
        except (OSError, ValueError, RuntimeError) as exc:
            raise ToolError(str(exc)) from exc
        if action == "inspect":
            start = codex_start_message(history, ref["job_id"]) or {}
            return ToolResult(structured_content={
                "pending": True, "job_id": ref["job_id"], "thread_id": ref["thread_id"], "turn_id": ref["turn_id"],
                "task_preview": start.get("_codex_prompt_preview", ""), "effective_permissions": job.effective_permissions, **result})
        return ToolResult(content="已送回 Codex。", structured_content={"pending": False})

    @mcp.tool(meta=APP_ONLY)
    def chat_codex_events(conversation_id: str, job_id: str, after: int = 0) -> ToolResult:
        """Wait for pushed events from this conversation's running task."""
        conv = normalize_conv_id(conversation_id)
        try:
            state = codex.get(conv, job_id).wait(max(0, after))
        except ValueError as exc:
            with exclusive_file(history_lock_path):
                rows = read_tasks(thread_path(data_dir, conv))
            final = next((m for m in reversed(rows) if m.get("codex", {}).get("job_id") == job_id
                          and m["codex"]["done"]), None)
            if not final:
                raise ToolError(str(exc)) from exc
            events = final.get("_codex_result", [])
            state = {**final["codex"], "events": [e for e in events if e["sequence"] > after], "pending": [],
                     "cursor": events[-1]["sequence"] if events else 0, "missed": False}
        return ToolResult(content="Codex 任务事件。", structured_content=state)

    @mcp.tool(meta=APP_ONLY, annotations=ToolAnnotations(readOnlyHint=True))
    async def chat_codex_thread_messages(thread_id: str) -> ToolResult:
        """Read the persisted conversation for the linked Codex thread."""
        try:
            messages = await asyncio.to_thread(read_thread_messages, thread_id)
        except ValueError as exc:
            raise ToolError("需要有效的 Codex 线程标识。") from exc
        except (OSError, sqlite3.Error) as exc:
            raise ToolError(f"暂时无法读取 Codex 会话记录。{exc}") from exc
        return ToolResult(content="Codex 会话记录。", structured_content={"messages": [
            {"role": "user" if role == "USER" else "codex", "text": text}
            for role, text in messages
        ]})

    @mcp.tool(meta=APP_ONLY)
    def chat_codex_diff(conversation_id: str, message_id: str, revision: int,
                        file: str | None = None, offset: int = 0) -> ToolResult:
        """Read a page of file names or one file's unified patch for this task card."""
        conv = normalize_conv_id(conversation_id)
        if not conv or offset < 0:
            raise ToolError("请选择会话和有效的读取位置。")
        try:
            data = diffs.read(conv, message_id, revision, file, offset)
        except ValueError as exc:
            raise ToolError(str(exc)) from exc
        return ToolResult(content="本轮文件改动。", structured_content=data)

    @mcp.tool(meta=APP_ONLY)
    def chat_codex_feedback(conversation_id: str, message_id: str, sticker_id: str, operation_id: str) -> ToolResult:
        """Apply a feedback action to the native Codex thread behind this chat message."""
        conv = normalize_conv_id(conversation_id)
        if not conv or sticker_id not in FEEDBACK_REQUESTS or not CONV_ID_RE.fullmatch(operation_id):
            raise ToolError("请选择当前会话里的任务和反馈操作。")
        path = thread_path(data_dir, conv)
        request = {"message_id": message_id, "sticker_id": sticker_id}
        with exclusive_file(history_lock_path):
            history = read_tasks(path)
            target = next((row for row in history if row["id"] == message_id), None)
            ref = target and target.get("codex")
            if not ref or not ref.get("job_id"):
                raise ToolError("这条消息没有对应的 Codex 任务。")
            prior = next((row for row in history if row["id"] == operation_id), None)
            if prior:
                if prior.get("feedback") != request:
                    raise ToolError("反馈编号已被占用。")
                return ToolResult(content="Codex 已接收。")
            resumed = codex_start_message(history, operation_id)
            if resumed:
                if resumed.get("feedback") != request:
                    raise ToolError("反馈编号已被占用。")
                return ToolResult(content="该续聊请求已提交，未重复派单。")
            final = next((row["codex"] for row in reversed(history) if row.get("codex", {}).get("job_id") == ref["job_id"]
                          and row["codex"]["done"]), None)
            native_context = codex_vote_context(history, ref["job_id"], (final or ref)["thread_id"])
            instruction = FEEDBACK_REQUESTS[sticker_id]
            if "request_id" in ref:
                instruction += "\n针对刚才的提问：" + target["text"][:420]
            original = codex_start_message(history, ref["job_id"]) or target
            if final and final.get("turn_id"):
                latest = next(row for row in reversed(history) if row.get("codex", {}).get("thread_id") == final["thread_id"]
                              and row["codex"]["done"])
                if latest["codex"]["turn_id"] != final["turn_id"]:
                    instruction += "\n针对之前这轮任务：" + original.get("_codex_prompt_preview", original["text"])[:420]
        try:
            if final:
                if sticker_id == "feedback-pause":
                    return ToolResult(content="这轮 Codex 任务已经结束。")
                if not final.get("thread_id"):
                    raise ValueError("原任务未留下可以继续使用的 Codex 会话。")
                # A follow-up on an older card must not inherit broader access
                # from a more recent turn in this thread.
                source = original["codex"]
                codex.start(conv, None, instruction, job_id=operation_id, resume_thread=final["thread_id"],
                            feedback=request, additional_context=native_context,
                            sandbox="read-only" if source.get("sandbox") == "read-only" else None,
                            reviewer="user" if source.get("reviewer") == "user" else None)
                return ToolResult(content="已提交原 Codex 会话的续聊请求。")
            job = codex.get(conv, ref["job_id"])
            job.control(operation_id, sticker_id, instruction, native_context)
        except (OSError, ValueError, RuntimeError) as exc:
            raise ToolError(str(exc)) from exc
        with exclusive_file(history_lock_path):
            history = read_tasks(path)
            if codex_start_message(history, ref["job_id"]) and not any(row["id"] == operation_id for row in history):
                row = make_message("user", FEEDBACK_REQUESTS[sticker_id], "", "", {})
                row.update(id=operation_id, feedback=request, _task_feedback=ref["job_id"])
                history.append(row)
                write_tasks(path, history)
        return ToolResult(content="中断请求已交给 Codex。" if sticker_id == "feedback-pause" else "已送达当前 Codex 轮次。")

    @mcp.tool(meta=APP_ONLY)
    def chat_codex_answer(conversation_id: str, job_id: str, thread_id: str, turn_id: str, request_id: int | str,
                          action: Literal["accept", "acceptForSession", "decline", "cancel", "answer"], answers: dict[str, str] | None = None) -> ToolResult:
        """Deliver the user's decision to the exact pending Codex request."""
        try:
            job = codex.get(normalize_conv_id(conversation_id), job_id)
            job.answer(thread_id, turn_id, request_id, action, answers or {})
        except (OSError, ValueError, RuntimeError) as exc:
            raise ToolError(str(exc)) from exc
        return ToolResult(content="已送回 Codex。")

    @mcp.tool(meta=APP_ONLY)
    async def chat_pick_reference(
        kind: Literal["file", "folder", "sticker_images", "sticker_folder"],
        collection: str = "", tags: str = "",
    ) -> ToolResult:
        """Open the system picker to select a reference or import stickers."""
        if picker_lock.locked():
            raise ToolError("系统选择窗口已经打开。")
        async with picker_lock:
            process = None
            try:
                process = await asyncio.create_subprocess_exec(
                    sys.executable, "-B", "-c", REFERENCE_PICKER, kind,
                    stdin=asyncio.subprocess.DEVNULL,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.DEVNULL,
                    creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0,
                )
                stdout, _ = await asyncio.wait_for(process.communicate(), timeout=120)
                if process.returncode:
                    raise ToolError("打不开系统选择窗口。请检查当前 Python 的 Tk 支持和桌面会话。")
                path = json.loads(stdout)
            except TimeoutError as error:
                raise ToolError("选择超时，请重新打开。") from error
            except (OSError, ValueError) as error:
                raise ToolError("打不开系统选择窗口。") from error
            finally:
                if process is not None and process.returncode is None:
                    with suppress(ProcessLookupError):
                        process.kill()
                    await process.wait()
        if kind in ("sticker_images", "sticker_folder"):
            if not path:
                return ToolResult(content="已取消选择。", structured_content={
                    "cancelled": True, "path": path, "added": 0, "skipped": 0, "imported_ids": [],
                    "collection_key": None, "collection_name": None, "destinations": [], "collections": [],
                    "revision": None,
                })
            try:
                summary = await asyncio.to_thread(
                    import_stickers, path, folder=kind == "sticker_folder",
                    collection_name=collection, tags=tags,
                )
            except (OSError, ValueError, TypeError, KeyError) as error:
                raise ToolError(f"导入表情失败：{error}") from error
            return ToolResult(content="表情导入结果。", structured_content={**summary, "cancelled": False})
        return ToolResult(content="已选择引用。" if path else "已取消选择。", structured_content={"path": path})

    @mcp.tool(meta=APP_ONLY, annotations=ToolAnnotations(readOnlyHint=True))
    async def chat_list_projects() -> ToolResult:
        """List saved Codex Desktop projects and their local working directories."""
        try:
            projects = await asyncio.to_thread(read_desktop_projects)
        except (OSError, RuntimeError, ValueError) as error:
            raise ToolError(f"读取 Codex 桌面项目失败：{error}") from error
        entries = []
        for project in projects:
            roots = [root["path"] for root in project["roots"] if Path(root["path"]).is_absolute()]
            if roots:
                entries.append({"name": project["name"], "roots": roots})
        return ToolResult(content="本机 Codex 项目。", structured_content={"projects": entries})

    @mcp.tool(meta=APP_ONLY, annotations=ToolAnnotations(readOnlyHint=True))
    async def chat_composer_options(kind: Literal["plugins", "commands", "drive"], conversation_id: str = "",
                                    query: str = "", page_token: str = "") -> ToolResult:
        """List Antigravity plugins, slash commands, or files from its Drive context provider."""
        conv_id = normalize_conv_id(conversation_id)
        try:
            result = await asyncio.to_thread(composer_options, kind, conv_id, query, page_token)
        except (KeyError, OSError, ValueError) as error:
            subject = {"plugins": "插件列表", "commands": "命令列表", "drive": "Drive 文件列表"}[kind]
            raise ToolError(f"暂时读不到反重力的{subject}。") from error
        return ToolResult(content="反重力输入菜单。", structured_content=result)

    @mcp.tool(
        title="赛博监工",
        meta={
            "ui": {"resourceUri": APP_URI},
            "com.google.antigravity/ui": {
                "entrypoints": [
                    {"type": "aux_pane", "title": "赛博监工"},
                    {"type": "global", "title": "赛博监工"},
                ]
            },
        },
    )
    def chatops_chat(
        bubbles: list[Bubble] | None = None,
        conversation_id: str = "",
        user_message: str = "",
        limit: int | None = None,
        reaction: StickerReaction | None = None,
        close_thread_id: str = "",
    ) -> ToolResult:
        """打开赛博监工或向当前 conversation_id 发送气泡。

        bubbles 按顺序显示，可带 sticker_id 和 delay_ms（毫秒）。用 user_message 原样同步或确认本轮原话。
        引用时写 `> 您：原话`，空一行后写正文。reaction 用 message_id 或本轮原话定位。
        用 close_thread_id 收起已收尾的 Codex 子会话。写入默认只回本轮，可用 limit 附历史。只读调用返回历史与表情目录。
        """
        conv_id = normalize_conv_id(conversation_id)
        stickers = scan_stickers()
        delivery = normalize_user_delivery(user_message or "")

        if bubbles or delivery or reaction is not None or close_thread_id:
            if not conv_id:
                raise ToolError("发送气泡或回应需要当前主对话的 conversation_id。")
            if local_conversation_status(conv_id) == "unavailable":
                try:
                    if manage_conversation(data_dir, "get", conv_id) is None:
                        raise ToolError("原会话已删除。")
                except (KeyError, ValueError, OSError) as exc:
                    raise ToolError("暂时无法确认原会话。") from exc
            hpath = thread_path(data_dir, conv_id)
            with exclusive_file(history_lock_path):
                history = read_speech_history(hpath)
                synced = sync_host(hpath, history, stickers)
                tasks = read_tasks(hpath)
                tasks_changed = False
                history_changed = False
                if close_thread_id:
                    linked = next((ref for row in tasks if (ref := row.get("codex", {})).get("thread_id") == close_thread_id), None)
                    if linked is None:
                        raise ToolError("当前会话没有关联这个 Codex 子会话。")
                    linked["satellite_closed"] = True
                    tasks_changed = True
                user_message_ids = []
                confirmed = bool(delivery and confirm_codex_receipt(delivery, tasks))
                tasks_changed |= confirmed
                if delivery and not confirmed:
                    user_message_ids = saved_user_delivery_ids(history, delivery, stickers)
                    if not user_message_ids:
                        plain_delivery = without_reaction_feedback(delivery, history)
                        if plain_delivery != delivery:
                            delivery = plain_delivery
                            user_message_ids = saved_user_delivery_ids(history, delivery, stickers)
                    if not user_message_ids:
                        user_text, user_sticker = user_delivery_parts(delivery, stickers)
                        user_text, attachments = unbound_image_echo(data_dir, user_text)
                        user = make_message("user", user_text, user_sticker, uuid4().hex, stickers, attachments=attachments)
                        history.append(user)
                        user_message_ids.append(user["id"])
                        history_changed = True
                reacted = None
                if reaction is not None:
                    target = reaction.get("message_id", user_message_ids[-1] if user_message_ids else "")
                    if not target:
                        raise ToolError("请指定要回应的 message_id，或传入本轮的 user_message 原话。")
                    if any(row["id"] == target for row in tasks):
                        reacted = react_to_message(tasks, target, reaction["sticker_id"], actor="assistant", stickers=stickers)
                        tasks_changed = True
                    else:
                        reacted = react_to_message(history, target, reaction["sticker_id"], actor="assistant", stickers=stickers)
                        history_changed = True
                batch_id = uuid4().hex
                new_messages = []
                if bubbles:
                    seed_thread_read(data_dir, conv_id, merge_timeline(history, tasks))
                replying_to = next((r.get("_native_turn") for r in reversed(history)
                                    if r["id"] in user_message_ids and r.get("_native_turn")), None)
                if not user_message_ids and synced and synced[1] is not None:
                    replying_to = {"trajectory": synced[0], "step": synced[1]}
                for bubble in (bubbles or []):
                    message = make_message(
                        "assistant", bubble.get("text", ""), bubble.get("sticker_id", ""), batch_id, stickers
                    )
                    if speech_chunks(message):
                        message["speech_part"] = 0
                    delay = bubble.get("delay_ms")
                    if delay is not None:
                        if not 0 <= delay <= 2_147_483_647:
                            raise ToolError("delay_ms 超出毫秒计时范围。")
                        message["delay_ms"] = delay
                    history.append(message)
                    history_changed = True
                    if replying_to:
                        message["_native_turn"] = replying_to
                    elif user_message_ids and synced:
                        message["_native_reply_to"] = user_message_ids[-1]
                    new_messages.append(visible_message(message))
                silent_close = close_thread_id and not (new_messages or delivery or reacted)
                if limit is None:
                    # The pane can match a host echo whose ID differs from the local send.
                    echo_ids = set(user_message_ids or ([reacted["message_id"]] if reacted else []))
                    echoed = [
                        row for row in history if row["id"] in echo_ids and row["sender"] == "user"
                    ] if echo_ids else []
                    result_history, result_limit = echoed, len(echoed)
                else:
                    result_history, result_limit = merge_timeline(history, tasks), limit
                state = model_state(conv_id, result_history, None if silent_close else new_messages, None,
                                    result_limit, user_message_ids=user_message_ids, reacted_message=reacted)
                if history_changed:
                    write_history(hpath, history)
                if tasks_changed:
                    write_tasks(hpath, tasks)
            if bubbles:
                state.update({"host_trajectory_id": synced[0]} if synced else host_trajectory(conv_id))
            summary = ("已收起子会话卫星。" if close_thread_id else "") + ("已贴上表情。" if reacted else "")
            if new_messages or not summary:
                summary += f"已发送 {len(new_messages)} 条气泡。"
            return ToolResult(content=summary, structured_content=state)

        history: list[dict] = []
        if conv_id:
            with exclusive_file(history_lock_path):
                hpath = thread_path(data_dir, conv_id)
                history = merge_timeline(read_speech_history(hpath), read_tasks(hpath))
        state = model_state(conv_id, history, [], stickers, 80 if limit is None else limit)
        if not conv_id:
            # The desktop host saves this tool result under the owning conversation's tab.
            state["panel_open_id"] = uuid4().hex
        ids = "、".join(stickers)
        summary = f"已打开与{profile_display_name(profile_path)}的聊天。"
        if ids:
            summary += f"表情 ID：{ids[:500]}"
        return ToolResult(content=summary, structured_content=state)

    @mcp.tool(meta=APP_ONLY)
    def chat_load_state(
        conversation_id: str = "", limit: int = 80,
        before_id: str = "", include_threads: bool = True, panel_open_id: str = "",
        diff_after: int | None = None, include_votes: bool = False, state_after: str = "",
        mark_read: bool = True,
    ) -> ToolResult:
        nonlocal poll_stickers, sticker_revision
        conv_id = normalize_conv_id(conversation_id)
        status = local_conversation_status(conv_id) if not before_id else ""
        need_catalog = include_threads or (NATIVE_ID.fullmatch(conv_id) and status not in {"active", "archived"})
        native = native_threads() if not before_id and need_catalog else None
        info = native.get(conv_id) if native is not None else None
        if native is not None and NATIVE_ID.fullmatch(conv_id):
            if info is None:
                try:
                    info = manage_conversation(data_dir, "get", conv_id)
                    if info is None:
                        status = "archived" if host_archive_file(conv_id) else "deleted"
                except (KeyError, ValueError, OSError):
                    status = "unavailable"
            if info:
                status = "archived" if info["archived"] else "active"
        try:
            stickers = scan_stickers() if not before_id else None
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            stickers = None  # A bad sticker index must not hide the thread.
        try:
            enabled = sender_setting(host_config)
        except (OSError, ToolError):
            enabled = None
        history: list[dict] = []
        snapshot = None
        page_end = 0
        initial_state = None
        trajectory = {}
        # Dispatch takes the task registry lock before the history lock. Other MCP
        # instances own their tasks through the leases on their dispatch receipts.
        active_codex = codex.active_conversations()
        leases = {owner: False}
        path = thread_path(data_dir, conv_id)
        with exclusive_file(history_lock_path):
            if status == "deleted":
                remove_conversation_files(path)
                drop_thread_read(data_dir, conv_id)
                input_versions.pop(conv_id, None)
            elif conv_id and status != "unavailable":
                snapshot = poll_history(path, timeline_version(path))
                history = snapshot.rows
                if before_id:
                    # Page by disk order even when two rows share a timestamp.
                    page_end = snapshot.positions.get(before_id, 0)
                    history = history[max(0, page_end - max(0, limit)):page_end]
                else:
                    if snapshot.recalls:
                        recover_recalls(path, read_history(path))
                        snapshot = poll_history(path, timeline_version(path))
                    native_db = HOST_CONVERSATIONS / (conv_id + ".db")
                    synced = sync_host(path, snapshot.chat_rows, stickers or {}, snapshot=snapshot) if native_db.is_file() else None
                    snapshot = poll_history(path, timeline_version(path))
                    history = snapshot.rows
                    if mark_read and history and not (state_after and state_after.startswith(snapshot.revision + "|")):
                        mark_thread_read(data_dir, conv_id, history[-1].get("id", ""))
                    if synced:
                        trajectory["host_trajectory_id"] = synced[0]
                        if synced[2] is not None:
                            trajectory["host_rewind_step"] = synced[2]
                            trajectory["host_rewind_ids"] = synced[3]
                    elif native_db.is_file():
                        trajectory = host_trajectory(conv_id)

            # Capture diff revisions and their history anchors under the same writer lock.
            if conv_id:
                anchors = ()
                if diff_after is None:
                    threads = scan_threads(data_dir, native, active_codex=active_codex, leases=leases) if include_threads else None
                    initial_state = model_state(conv_id, history, None, stickers, limit, threads)
                    anchors = {row["id"] for row in initial_state["messages"] if row.get("codex")}
                updates, cursor = diffs.updates(conv_id, anchors, diff_after)
            if not before_id and poll_stickers is not stickers:
                poll_stickers, sticker_revision = stickers, uuid4().hex
            catalog_version = sticker_revision

        # Snapshots belong to this disk version. Formatting and live approval locks can run after release.
        approvals = {}
        pane_id = pane_conversation(panel_open_id) if panel_open_id else ""
        owner_id = conv_id or pane_id
        owners = snapshot.codex_owners if snapshot else ()
        if not conv_id and owner_id and not before_id:
            with suppress(OSError, ValueError):
                owner_path = thread_path(data_dir, owner_id)
                _, _, _, _, owners = thread_summary(owner_path, timeline_version(owner_path))
        codex_waiting = owner_id in active_codex or owners_running(data_dir, owners, leases)
        for message_id, ref in snapshot.approvals if snapshot else ():
            request = codex.pending_request(conv_id, ref)
            if request:
                approvals[message_id] = request
        revision = "|".join((snapshot.revision if snapshot else conv_id, catalog_version,
                             trajectory.get("host_trajectory_id", ""), status, str(enabled), ",".join(approvals)))
        unchanged = not before_id and state_after == revision and (not conv_id or diff_after is not None)
        if initial_state is None:
            threads = scan_threads(data_dir, native, active_codex=active_codex, leases=leases) if include_threads else None
            state = model_state(conv_id, [] if unchanged else history, None, None if unchanged else stickers, limit, threads)
        else:
            state = initial_state
        if not before_id:
            state["state_revision"] = revision
        if unchanged:
            state["messages_unchanged"] = True
        state["codex_waiting"] = codex_waiting
        if status:
            state["conversation_status"] = status
        if not before_id and not unchanged and snapshot and snapshot.closed is not None:
            state["closed_satellite_threads"] = snapshot.closed
            state["satellite_threads"] = list(snapshot.satellites.items())
        if include_votes and conv_id and not before_id:
            state["pending_votes"] = snapshot.votes if snapshot else []
        if conv_id:
            add_diff_updates(state, updates, cursor, diff_after)
        if approvals:
            for index, row in enumerate(state["messages"]):
                if row["id"] in approvals:
                    state["messages"][index] = {**row, "codex_request": approvals[row["id"]]}
        state["target_sender_enabled"] = enabled
        state["target_sender_online"] = bool(state["target_sender_enabled"] and sender_online(data_dir))
        state["has_older"] = not unchanged and len(state["messages"]) < (page_end if before_id else len(history))
        if snapshot and state["messages"]:
            first = snapshot.positions[state["messages"][0]["id"]]
            offset = bisect_left(snapshot.turn_starts, first)
            # Include the start of the turn crossing the cut, and its preceding rail slots.
            continued = first > 0 and snapshot.rows[first]["sender"] == snapshot.rows[first - 1]["sender"] == "user"
            state["turn_offset"] = offset - int(continued)
            state["turn_continues"] = continued
            current = offset if snapshot.rows[first]["sender"] == "user" and not continued else max(0, offset - 1)
            page_size = state["turn_page_size"] = 18
            start = current - current % page_size
            preceding = (snapshot.rows[pos] for pos in snapshot.turn_starts[start:offset])
            state["turn_prefix"] = [
                {"id": row["id"], "text": row.get("text", "")[:181]}
                for row in preceding
            ]
        if panel_open_id:
            state["panel_conversation_id"] = pane_id
        if not before_id:
            if not include_threads:
                other_unread = count_other_unread(data_dir, conv_id)
                if other_unread > 0:
                    state["unread_total"] = other_unread
            state.update(trajectory if conv_id else host_trajectory(owner_id))
            if status in {"archived", "deleted"}:
                state["working"] = False
            elif NATIVE_ID.fullmatch(owner_id):
                with suppress(OSError, ValueError):
                    state["working"] = conversation_working(owner_id)
        return ToolResult(content="已读取聊天室。", structured_content=state)

    @mcp.tool(meta=APP_ONLY, annotations=ToolAnnotations(readOnlyHint=True))
    def chat_search_conversations(query: str, conversation_id: str = "", archived: bool = False,
                                  offset: int = 0, limit: int = 40) -> ToolResult:
        """检索当前会话列表的标题和完整的赛博监工消息历史。"""
        if len(query) > 160 or not 1 <= limit <= 100 or not 0 <= offset < sys.maxsize - limit:
            raise ToolError("搜索词最多 160 字，单页须为 1–100 条，分页位置不能为负数。")
        terms = [re.compile(re.escape(term), re.IGNORECASE) for term in query.split()]
        matches = []
        if terms:
            normalize_conv_id(conversation_id)
            native = native_threads(reconcile=False)
            threads = scan_threads(data_dir, native, active_codex=codex.active_conversations(), leases={owner: False})
            scope = (thread for thread in threads if bool(thread.get("archived")) == archived)
            start, end = offset, offset + limit
            matches = list(islice(thread_search_matches(data_dir, scope, terms), start, end + 1))
        return ToolResult(content="会话搜索结果。", structured_content={
            "matches": matches[:limit], "next_offset": offset + limit if len(matches) > limit else None,
        })

    @mcp.tool(meta=APP_ONLY)
    def chat_runtime_settings(codex_exe: str | None = None, probe: bool = False, check_only: bool = False) -> ToolResult:
        """Read runtime diagnostics, test a draft path or save a verified executable."""
        value = codex_exe.strip() if codex_exe is not None else None
        status = runtime_status(data_dir, probe=probe or value is not None, configured=value)
        if value is not None and not check_only:
            try:
                if value:
                    if status["codex_error"]:
                        raise ValueError(status["codex_error"])
                    value = status["codex_detected"]
                    status["codex_exe"] = value
                with exclusive_file(data_dir / ".runtime.lock"):
                    config = load_runtime(data_dir)
                    if config.get("codex_exe", "") != value:
                        config["codex_exe"] = value
                        atomic_write(data_dir / "runtime.json",
                                     json.dumps(config, ensure_ascii=False, indent=2).encode("utf-8"))
            except (OSError, ValueError) as exc:
                raise ToolError(f"保存运行环境失败：{exc}") from exc
        status["active_tasks"] = codex.active_count()
        status["voice_running"] = voice.process is not None and voice.process.returncode is None
        return ToolResult(content="运行环境。", structured_content=status)

    @mcp.tool(meta=APP_ONLY)
    def chat_workflow_settings(
        reply_target: Literal["sidebar", "host"] | None = None,
        reviewer: Literal["assistant", "user"] | None = None,
        instruction: str | None = None,
        context_limit: int | None = None,
        restore_default: bool = False,
    ) -> ToolResult:
        """Read or save user-owned Antigravity/Codex collaboration settings."""
        try:
            with exclusive_file(data_dir / ".workflow.lock"):
                config = load_workflow(data_dir)
                before = dict(config)
                if reply_target is not None:
                    config["reply_target"] = reply_target
                if reviewer is not None:
                    config["reviewer"] = reviewer
                if context_limit is not None:
                    config["context_limit"] = context_limit
                if restore_default:
                    config["instruction"] = None
                elif instruction is not None:
                    config["instruction"] = (
                        None if instruction.strip() == workflow_view(config)["default_instruction"]
                        else instruction.strip()
                    )
                config = validate_workflow(config)
                if config != before:
                    atomic_write(data_dir / "workflow.json",
                                 json.dumps(config, ensure_ascii=False, indent=2).encode("utf-8"))
        except (OSError, ValueError) as exc:
            raise ToolError(f"读取或保存工作流失败：{exc}") from exc
        return ToolResult(content="协作工作流设置。", structured_content=workflow_view(config))

    @mcp.tool(meta=APP_ONLY)
    def chat_sender_settings(enabled: bool | None = None) -> ToolResult:
        """读取 Codex ChatOps 后台投递设置，或在用户操作开关时更新它。"""
        if enabled is not None:
            with exclusive_file(data_dir / ".sender-settings.lock"):
                sender_setting(host_config, enabled)
        status = sender_status(data_dir, host_config)
        if "error" in status:
            raise ToolError(status["error"])
        return ToolResult(content="跨会话发送与任务回执设置。", structured_content=status)

    @mcp.tool(meta=APP_ONLY)
    async def chat_recall_message(conversation_id: str, message_id: str, trajectory_id: str = "", queue_only: bool = False) -> ToolResult:
        """取消排队输入或回退已读对话，并返回可以重新编辑的原文。"""
        conv = normalize_conv_id(conversation_id)
        if not conv or not message_id:
            raise ToolError("请选择原会话中的用户消息。")
        def recalled(removed, original):
            return ToolResult(content="消息已撤回。", structured_content={
                "conversation_id": conv, "removed_ids": removed, "draft_messages": original,
            })

        path = thread_path(data_dir, conv)
        db = HOST_CONVERSATIONS / (conv + ".db")
        with exclusive_file(history_lock_path):
            history = read_history(path)
            if trajectory_id:
                recover_recalls(path, history)
                sync_host(path, history)
            target = next((i for i, r in enumerate(history) if r["id"] == message_id and r["sender"] == "user"), None)
            if target is None:
                raise ToolError("原消息已不在当前会话。")
            if not trajectory_id:
                if history[target].get("delivery") != "queued":
                    raise ToolError("消息已离开投递队列，请刷新后查看。")
                original = visible_message(history.pop(target))
                write_history(path, history)
                return recalled([message_id], [original])
            if not sender_setting(host_config) or not sender_online(data_dir):
                raise ToolError("请先在插件设置中开启跨会话发送，并等待后台就绪。")
            if any(r.get("_recall", {}).get("state") in ("working", "queued", "submitted", "cancelled") for r in history):
                raise ToolError("这段会话已有一条撤回正在处理。")
            if history[target].get("delivery") not in (None, "sent"):
                raise ToolError("这条消息尚未确认送达反重力。")
            stickers = scan_stickers() if any(r.get("sticker_id") for r in history) else {}
            try:
                request, first, last = locate_turn(db, history, target, lambda r: user_delivery_text(r, stickers),
                                                   lambda s: without_reaction_feedback(s, history), trajectory_id)
            except (ValueError, sqlite3.Error) as exc:
                raise ToolError(str(exc) if isinstance(exc, ValueError) else "无法读取反重力的原消息。") from exc
            if queue_only and "queued_input" not in request:
                raise ToolError("消息已离开反重力队列，请刷新后查看。")
            if any((old := r.get("_recall", {})).get("state") == "unconfirmed"
                   and all(old.get(k) == v for k, v in request.items()) for r in history[first:last + 1]):
                raise ToolError("反重力尚未确认上次撤回。")
            original = [visible_message(r) for r in history[first:last + 1]]
            if "queued_input" in request:
                request.update(group=[r["id"] for r in original], clicked=time.time(), queue_only=queue_only)
            removed = [r["id"] for i, r in enumerate(history) if r["sender"] in ("user", "assistant")
                       and r.get("delivery") in (None, "sent")
                       and (r["_native_turn"]["step"] > request["step"] if "_native_turn" in r and "step" in request else i >= first)]
            request.update(id=uuid4().hex, state="queued", expires=time.time() + 12, removed=removed)
            history[target]["_recall"] = request
            write_history(path, history)
        # The existing sender watches this same history file. A lost response must never resend a rewind.
        async for _ in awatch(path.parent, recursive=False, debounce=50, step=10, rust_timeout=400, yield_on_timeout=True):
            with exclusive_file(history_lock_path):
                rows = read_history(path)
                current = next((r for r in rows if r["id"] == message_id), None)
                if current is None:
                    if "step" not in request or rewind_state(db, request) != "confirmed":
                        raise ToolError("原会话已变化，无法确认本次撤回。")
                    return recalled(removed, original)
                state = current.get("_recall", {})
                if state.get("id") != request["id"]:
                    raise ToolError(state.get("error", "撤回请求已失效。"))
                if state["state"] == "queued" and time.time() >= state["expires"]:
                    recover_recalls(path, rows)
                if state["state"] in ("cancelled", "submitted", "unconfirmed") and finish_recall(path, rows, state):
                    return recalled(state["removed"], original)
                if state["state"] in ("failed", "unconfirmed"):
                    raise ToolError(state["error"])
                if time.time() > request["expires"] + 12:
                    raise ToolError("后台尚未确认撤回，请确认 Codex ChatOps 后台已重新加载。")

    @mcp.tool(meta=APP_ONLY)
    def chat_record_user_msg(
        text: str = "", sticker_id: str = "", conversation_id: str = "", message_id: str = "",
        messages: list[ComposerMessage] | None = None, dispatch: bool = False, feedback: FeedbackRequest | None = None,
        images: list[ComposerImage] | None = None,
    ) -> ToolResult:
        conv_id = normalize_conv_id(conversation_id)
        entries = messages if messages is not None else [
            {"text": text, "sticker_id": sticker_id, "message_id": message_id, "feedback": feedback, "images": images}
        ]
        if not entries:
            raise ToolError("没有要保存的消息。")
        trajectory = host_trajectory(conv_id, before_send=True) if not dispatch else {}
        anchor = trajectory.pop("_native_before", None)
        native_target = dispatch and NATIVE_ID.fullmatch(conv_id) is not None
        if native_target:
            try:
                target = manage_conversation(data_dir, "get", conv_id)
            except (KeyError, OSError, ValueError) as exc:
                raise ToolError(str(exc)) from exc
            if not target or target["archived"]:
                raise ToolError("这段会话已归档或删除。")
        elif not dispatch and local_conversation_status(conv_id) in ("unavailable", "archived"):
            raise ToolError("这段会话已归档或暂不可用。")
        with exclusive_file(history_lock_path):
            hpath = thread_path(data_dir, conv_id)
            history = read_history(hpath) if conv_id else []
            tasks = read_tasks(hpath) if conv_id else []
            if dispatch and (not conv_id or not (native_target or hpath.is_file() or tasks) or not all(item.get("message_id") for item in entries)):
                raise ToolError("请选择一段已有会话。")
            if conv_id:
                # Import already committed inputs before appending a panel send to this conversation.
                sync_host(hpath, history)
            prior_length = len(history)
            by_id = {row["id"]: row for row in merge_timeline(history, tasks)}
            saved = []
            stickers = None
            files = {}
            remaining = MAX_IMAGE_BYTES
            if sum(len(entry.get("images") or []) for entry in entries) > 5:
                raise ToolError("每次最多发送 5 张图片。")
            for entry in entries:
                text = normalize_user_delivery(entry["text"])
                sticker_id = entry["sticker_id"].strip()
                message_id = entry["message_id"]
                if message_id:
                    if not CONV_ID_RE.fullmatch(message_id):
                        raise ToolError("message_id 格式无效。")
                message = by_id.get(message_id)
                request = entry.get("feedback")
                attachments = []
                for image in entry.get("images") or []:
                    path, data, attachment = composer_image(data_dir, image, remaining, dispatch or not conv_id)
                    remaining -= len(data)
                    if path in files and files[path] != data:
                        raise ToolError("图片附件编号已被使用。")
                    files[path] = data
                    attachments.append(attachment)
                if request:
                    if not conv_id or not message_id or sticker_id:
                        raise ToolError("反馈操作需要原会话和消息编号。")
                    text = message["text"] if message else feedback_request_text(
                        merge_timeline(history, tasks), request, profile_display_name(profile_path),
                    )
                if message is None:
                    if dispatch and not (sender_setting(host_config) and sender_online(data_dir)):
                        raise ToolError("跨会话发送尚未就绪，请查看插件设置。")
                    if sticker_id and stickers is None:
                        stickers = scan_stickers()
                    message = make_message("user", text, sticker_id, uuid4().hex, stickers or {}, attachments=attachments)
                    message["from_panel"] = True
                    if anchor:
                        message["_native_before"] = anchor
                    if request:
                        message["feedback"] = request
                    if dispatch:
                        message["delivery"] = "queued"
                    if message_id:
                        message["id"] = message_id
                    by_id[message["id"]] = message
                    history.append(message)
                elif (not message.get("from_panel") or message.get("feedback") != request or bool(message.get("delivery")) != dispatch
                      or (message["text"], message["sticker_id"], message.get("attachments", []))
                      != (text, sticker_id, attachments)):
                    raise ToolError("message_id 已被另一条消息使用。")
                saved.append(visible_message(message))
            feedback = pending_reaction_feedback(merge_timeline(history, tasks))
            created = []
            try:
                for path, data in files.items():
                    if path.exists():
                        if path.stat().st_size != len(data) or path.read_bytes() != data:
                            raise ToolError("图片附件编号已被使用。")
                    else:
                        atomic_write(path, data)
                        created.append(path)
                if conv_id and len(history) != prior_length:
                    write_history(hpath, history)
                if created:
                    prune_attachments(data_dir)
            except Exception:
                for path in created:
                    with suppress(OSError):
                        path.unlink()
                raise
        state = {"messages": saved} if messages is not None else saved[0].copy()
        state["conversation_id"] = conv_id
        state.update(trajectory)
        if feedback:
            state["pending_reactions"] = feedback
        return ToolResult(content="已保存您的消息。", structured_content=state)

    @mcp.tool(meta=APP_ONLY)
    def chat_get_attachment(attachment_id: str, offset: int = 0) -> ToolResult:
        path = attachment_path(data_dir, attachment_id)
        try:
            size = path.stat().st_size
            if not path.is_file() or not 0 <= offset < size <= MAX_IMAGE_BYTES:
                raise ToolError("找不到图片附件。")
            with path.open("rb") as file:
                file.seek(offset)
                data = file.read(ATTACHMENT_CHUNK_BYTES)
                next_offset = offset + len(data) if offset + len(data) < size else None
        except OSError as error:
            raise ToolError("找不到图片附件。") from error
        return ToolResult(content="图片附件", structured_content={
            "data": base64.b64encode(data).decode("ascii"), "next_offset": next_offset,
        })

    @mcp.tool(meta=APP_ONLY)
    def chat_react_msg(conversation_id: str, message_id: str, sticker_id: str, active: bool | None = None) -> ToolResult:
        """Set or remove the user's sticker reaction. Omitting active toggles it."""
        conv_id = normalize_conv_id(conversation_id)
        if not conv_id or not message_id or not sticker_id:
            raise ToolError("请选择要回应的消息和表情。")
        hpath = thread_path(data_dir, conv_id)
        with exclusive_file(history_lock_path):
            tasks = read_tasks(hpath)
            if any(row["id"] == message_id for row in tasks):
                reacted = react_to_message(tasks, message_id, sticker_id, actor="user", active=active)
                write_tasks(hpath, tasks)
            else:
                history = read_history(hpath)
                reacted = react_to_message(history, message_id, sticker_id, actor="user", active=active)
                write_history(hpath, history)
        return ToolResult(content="已更新表情回应。", structured_content={
            "conversation_id": conv_id, **reacted,
        })

    @mcp.tool(meta=APP_ONLY)
    def chat_ack_reactions(conversation_id: str, reaction_ids: list[str]) -> ToolResult:
        """Acknowledge a snapshot of reactions after the host has accepted its user message."""
        conv_id = normalize_conv_id(conversation_id)
        if not conv_id:
            raise ToolError("缺少会话 ID。")
        acknowledged = set(reaction_ids)
        hpath = thread_path(data_dir, conv_id)
        with exclusive_file(history_lock_path):
            history = read_history(hpath)
            if acknowledge_reactions(history, acknowledged):
                write_history(hpath, history)
            tasks = read_tasks(hpath)
            if acknowledge_reactions(tasks, acknowledged):
                write_tasks(hpath, tasks)
        return ToolResult(content="已确认表情回应。", structured_content={"conversation_id": conv_id})

    @mcp.tool(meta=APP_ONLY)
    def chat_list_favorites() -> ToolResult:
        with favorites_lock:
            favorites = load_favorites()
        return ToolResult(content="已读取消息收藏。", structured_content={"favorites": favorites})

    @mcp.tool(meta=APP_ONLY)
    def chat_update_favorites(change: AddFavorites | RemoveFavorites | SetFavoriteNote) -> ToolResult:
        """Add or remove saved messages, or edit a favorite's note."""
        result = {}
        with favorites_lock:
            favorites = load_favorites()
            match change["action"]:
                case "add":
                    items = change["items"]
                    fields = ("id", "conversation_id", "message_id", "sender", "author", "text", "sticker_id", "message_ts")
                    by_key = {favorite_key(item): item for item in reversed(favorites)}
                    used_ids = {item["id"] for item in by_key.values()}
                    added_ids = set()
                    for item in items:
                        entry = {field: item.get(field, "") for field in fields}
                        note = item.get("note", "")
                        if not all(isinstance(value, str) for value in (*entry.values(), note)):
                            raise ToolError("收藏字段须为文字。")
                        entry["conversation_id"] = normalize_conv_id(entry["conversation_id"])
                        entry["id"] = entry["id"] or uuid4().hex
                        entry["saved_at"] = datetime.now(UTC).isoformat(timespec="microseconds")
                        entry["note"] = note[:MAX_FAVORITE_NOTE]
                        key = favorite_key(entry)
                        previous = by_key.pop(key, None)
                        if previous is not None:
                            previous["saved_at"] = entry["saved_at"]
                            if "note" in item:
                                previous["note"] = entry["note"]
                            entry = previous
                        else:
                            if entry["id"] in used_ids:
                                if not entry["message_id"]:
                                    raise ToolError("收藏 ID 已被另一条消息使用。")
                                entry["id"] = uuid4().hex
                            used_ids.add(entry["id"])
                            added_ids.add(entry["id"])
                        by_key[key] = entry
                    # Insertion order breaks ties when several writes share a clock tick.
                    favorites = sorted(reversed(by_key.values()), key=lambda item: item["saved_at"], reverse=True)[:MAX_FAVORITES]
                    result["added_count"] = sum(item["id"] in added_ids for item in favorites)
                    changed = bool(items)
                case "remove":
                    removed_ids = set(change["ids"])
                    remaining = [item for item in favorites if item["id"] not in removed_ids]
                    changed = len(remaining) != len(favorites)
                    favorites = remaining
                case "note":
                    favorite = next((item for item in favorites if item["id"] == change["favorite_id"]), None)
                    if favorite is None:
                        raise ToolError("找不到这条收藏。")
                    favorite["note"] = change.get("note", "")[:MAX_FAVORITE_NOTE]
                    changed = True
            if changed:
                write_history(favorites_path, favorites)
        return ToolResult(content="已更新消息收藏。", structured_content={"favorites": favorites, **result})

    @mcp.tool(meta=APP_ONLY)
    def chat_claim_playback(batch_id: str) -> ToolResult:
        bid = batch_id.strip()
        if not bid:
            return ToolResult(content="skip", structured_content={"animate": False})
        animate = claim_playback(bid)
        return ToolResult(content="ok" if animate else "played", structured_content={"animate": animate})

    @mcp.tool(meta=APP_ONLY)
    async def chat_prepare_voice() -> str:
        """Keep the local voice model ready while narration is on."""
        await voice.request(None)
        return "语音播报已就绪。"

    def active_speech_playback(path: Path, history: list[dict]) -> dict | None:
        owner = next((row for row in reversed(history) if "_speech_playback" in row), None)
        if owner is None or owner["_speech_playback"]["until"] > time.time():
            return owner
        # A panel can disappear before it reports that playback was interrupted.
        del owner["_speech_playback"]
        owner["speech_part"] = None
        write_history(path, history)
        return None

    @mcp.tool(meta=APP_ONLY)
    async def chat_get_speech(conversation_id: str, message_id: str, part: int = 0) -> ToolResult:
        """Synthesize one part of a stored reply bubble, including for prefetch."""
        conv_id = normalize_conv_id(conversation_id)
        if not conv_id or not message_id or part < 0:
            raise ToolError("播报消息无效。")
        path = thread_path(data_dir, conv_id)
        with exclusive_file(history_lock_path):
            history = read_speech_history(path)
            owner = active_speech_playback(path, history)
            message = next((row for row in history if row["id"] == message_id and row["sender"] == "assistant"), {})
        pending_part = message.get("speech_part")
        if pending_part is None or part < pending_part or (part == pending_part and owner is message):
            return ToolResult(content="该段语音暂不需要合成。", structured_content={"next_part": pending_part})
        chunks = speech_chunks(message)
        if part >= len(chunks):
            return ToolResult(content="没有可播报的文字。", structured_content={"next_part": None})
        speech_rate = DEFAULT_SPEECH_RATE
        with profile_lock, suppress(OSError, ValueError):
            speech_rate = load_profile(profile_path)["speech_rate"]
        audio = await voice.request(chunks[part], speech_rate=speech_rate)
        next_part = part + 1 if part + 1 < len(chunks) else None
        return ToolResult(content="已合成语音。", structured_content={"audio": audio, "next_part": next_part})

    @mcp.tool(meta=APP_ONLY)
    def chat_speech_playback(
        conversation_id: str, message_id: str, part: int, playback_id: str,
        action: Literal["start", "finish", "cancel", "skip"], duration: float = 0,
    ) -> ToolResult:
        """Allow one panel to play a part, then finish, release the claim, or skip the reply."""
        conv_id = normalize_conv_id(conversation_id)
        if not conv_id or not message_id or part < 0 or not CONV_ID_RE.fullmatch(playback_id):
            raise ToolError("播报消息无效。")
        if action == "start" and not 0 < duration <= MAX_VOICE_PART_SECONDS:
            raise ToolError("播报时长无效。")
        path = thread_path(data_dir, conv_id)
        granted = False
        with exclusive_file(history_lock_path):
            history = read_speech_history(path)
            owner = active_speech_playback(path, history) if action == "start" else None
            message = next((row for row in history if row["id"] == message_id and row["sender"] == "assistant"), {})
            next_part = message.get("speech_part")
            if action == "start":
                granted = next_part == part and owner is None
                if granted:
                    message["_speech_playback"] = {"id": playback_id, "until": time.time() + duration + VOICE_PLAYBACK_GRACE_SECONDS}
                    write_history(path, history)
            elif next_part == part and message.get("_speech_playback", {}).get("id") == playback_id:
                del message["_speech_playback"]
                if action != "cancel":
                    has_next = action == "finish" and part + 1 < len(speech_chunks(message))
                    message["speech_part"] = next_part = part + 1 if has_next else None
                write_history(path, history)
        result = {"next_part": next_part}
        if action == "start":
            result["granted"] = granted
        return ToolResult(content="已处理播报状态。", structured_content=result)

    @mcp.tool(meta=APP_ONLY)
    def chat_get_sticker(
        sticker_id: str = "", offset: int | None = None,
        action: Literal["read", "list", "thumbnails", "details", "update", "delete_sticker", "delete_collection"] = "read",
        sticker_ids: list[str] | None = None, collection_key: str | None = None,
        collection_name: str | None = None, limit: int = 48, description: str | None = None,
        tags: list[str] | None = None, confirm: bool = False,
    ) -> ToolResult:
        """Read originals, page metadata, fetch thumbnails, or manage the local sticker library."""
        try:
            if action in {"update", "delete_sticker", "delete_collection"}:
                state = mutate_stickers(action, sticker_id, collection_key, collection_name, description, tags, confirm)
                return ToolResult(content="已更新表情图库。", structured_content=state)

            path = LIBRARY / "index.json"
            index = sticker_index(path, file_version(path))
            stickers = scan_stickers(index)
            revision = index.get("revision", 0)
            if action == "list":
                start = 0 if offset is None else offset
                if start < 0 or not 1 <= limit <= 100:
                    raise ToolError("分页位置无效，单页须为 1–100 张。")
                collections = index["collections"]
                if collection_key is not None and collection_key not in collections:
                    raise ToolError("表情分类不存在。")
                items = [(key, item) for key, item in stickers.items()
                         if collection_key is None or item["collection_key"] == collection_key]
                end = start + limit
                state = {
                    "stickers": sticker_catalog(dict(items[start:end])),
                    "total": len(items), "next_offset": end if end < len(items) else None,
                    "collection_key": collection_key, "revision": revision,
                    "collections": [
                        {"collection_key": key, "collection_name": info["name"], "count": info["count"],
                         "vibe_count": info.get("vibe_count", info["count"]), "protected": key.casefold() == "feedback"}
                        for key, info in collections.items()
                    ],
                }
                return ToolResult(content="表情列表。", structured_content=state)
            if action == "thumbnails":
                result = sticker_thumbnails(sticker_ids or [], stickers)
                return ToolResult(content="表情缩略图。", structured_content=result)
        except (OSError, ValueError, TypeError, KeyError) as error:
            raise ToolError(f"处理表情图库失败：{error}") from error

        sticker = stickers.get(sticker_id)
        if sticker is None:
            raise ToolError(f"表情不存在：{sticker_id}")
        if action == "details":
            return ToolResult(content="表情资料。", structured_content={
                "sticker": sticker_details(sticker), "revision": revision,
            })
        data, mime = read_sticker(sticker)
        if offset is not None:
            if not 0 <= offset < len(data):
                raise ToolError("表情图片读取位置无效。")
            end = offset + ATTACHMENT_CHUNK_BYTES
            return ToolResult(content="表情图片", structured_content={
                "data": base64.b64encode(data[offset:end]).decode("ascii"),
                "mime_type": mime,
                "next_offset": end if end < len(data) else None,
            })
        return ToolResult(content=f"data:{mime};base64,{base64.b64encode(data).decode('ascii')}")

    @mcp.tool(meta=APP_ONLY)
    def chat_profile(
        name: str | None = None, avatar: str | None = None, persona: str | None = None,
        speech_rate: float | None = None, sticker_enthusiasm: str | None = None,
        background: str | None = None, auto_search_stickers: bool | None = None,
        language: str | None = None,
    ) -> ToolResult:
        """Read or update the chat profile, narration speed, and sticker preference."""
        rule = PERSONA_RULE.read_text(encoding="utf-8-sig")
        default_persona = rule.split("\n---\n", 1)[-1].strip() if rule.startswith("---\n") else rule.strip()
        updates = {}
        if name is not None:
            name = name.strip()
            if not name or len(name) > MAX_PROFILE_NAME or any(ord(char) < 32 for char in name):
                raise ToolError("显示名须为 1–32 个字符，并且写在一行。")
            updates["name"] = name
        if avatar is not None:
            if avatar:
                decode_profile_image(avatar, MAX_AVATAR_BYTES, "头像")
            updates["avatar"] = avatar
        if background is not None:
            if background:
                image, mime = decode_profile_image(background, MAX_BACKGROUND_BYTES, "背景")
                width, height = background_dimensions(image, mime)
                if not (0 < width <= MAX_BACKGROUND_EDGE and 0 < height <= MAX_BACKGROUND_EDGE):
                    raise ToolError("背景图片无效，或长边超过 1600 像素。")
            updates["background"] = background
        if speech_rate is not None:
            if speech_rate not in SPEECH_RATES:
                raise ToolError("播报语速须为 0.8–1.5 倍，每档 0.1 倍。")
            updates["speech_rate"] = speech_rate
        if sticker_enthusiasm is not None and sticker_enthusiasm not in STICKER_LEVELS:
            raise ToolError("请选择克制、适中或积极。")
        if language is not None and language not in LANGUAGES:
            raise ToolError("Unsupported language option.")
        if persona is not None:
            persona = persona.strip()
            if len(persona) > MAX_PERSONA_LENGTH:
                raise ToolError("日常人设最多 2000 字。")
            if persona == default_persona:
                persona = ""
        with profile_lock:
            profile = load_profile(profile_path)
            if auto_search_stickers is not None and auto_search_stickers != profile["auto_search_stickers"]:
                updates["auto_search_stickers"] = auto_search_stickers
                updates["auto_search_stickers_revision"] = uuid4().hex
            stored_persona = profile.get("persona", "")
            custom = stored_persona
            for instruction in LEGACY_STICKER_PREFERENCES.values():
                custom = stored_persona.removesuffix(f"\n\n表情积极度：{instruction}")
                if custom != stored_persona:
                    if custom == DEFAULT_PERSONA_INSTRUCTION:
                        custom = ""
                    break
            current_persona = custom if persona is None else persona
            if sticker_enthusiasm is not None and sticker_enthusiasm != profile["sticker_enthusiasm"]:
                updates["sticker_enthusiasm"] = sticker_enthusiasm
            if language is not None and language != profile["language"]:
                updates["language"] = language
            if current_persona != custom:
                updates["persona"] = current_persona
                updates["persona_revision"] = uuid4().hex
            if updates:
                profile.update(updates)
                atomic_write(profile_path, json.dumps(profile, ensure_ascii=False).encode("utf-8"))
        return ToolResult(content="聊天资料。", structured_content={
            "name": profile.get("name", ""),
            "avatar": profile.get("avatar", ""),
            "background": profile.get("background", ""),
            "persona": current_persona or default_persona,
            "default_persona": default_persona,
            "speech_rate": profile["speech_rate"],
            "sticker_enthusiasm": profile["sticker_enthusiasm"],
            "auto_search_stickers": profile["auto_search_stickers"],
            "language": profile["language"],
        })

    @mcp.tool(meta=APP_ONLY)
    def chat_clear_history(conversation_id: str = "") -> ToolResult:
        conv_id = normalize_conv_id(conversation_id)
        with exclusive_file(history_lock_path):
            if conv_id:
                path = thread_path(data_dir, conv_id)
                write_history(path, [])
                tasks = read_tasks(path)
                if tasks:
                    mark_thread_read(data_dir, conv_id, tasks[-1]["id"])
                else:
                    drop_thread_read(data_dir, conv_id)
            prune_attachments(data_dir)
            cleared_at = datetime.now(UTC).isoformat(timespec="microseconds")
        return ToolResult(
            content="聊天记录已清空。",
            structured_content={"cleared_at": cleared_at, "conversation_id": conv_id},
        )

    return mcp


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--data-dir", type=Path)
    parser.add_argument("--send-queued", action="store_true")
    args = parser.parse_args()
    if args.send_queued:
        args.data_dir = plugin_data_dir(args.data_dir)
        LIBRARY = sticker_library(args.data_dir)
        config = host_config_path(args.data_dir)
        try:
            run_sender(args.data_dir, deliver_thread, config, lambda: sender_setting(config),
                       HOST_CONVERSATIONS, run_conversation_request, purge_missing_conversation,
                       lambda startup: recover_codex_receipts(args.data_dir, startup=startup))
        except ToolError as exc:
            print(f"Cannot read sender settings in {config}: {exc}", file=sys.stderr)
    elif args.data_dir:
        args.data_dir = plugin_data_dir(args.data_dir)
        environ["PLUGIN_DATA"] = str(args.data_dir)
        LIBRARY = sticker_library(args.data_dir)
        create_server(args.data_dir).run(transport="stdio", show_banner=False)
    else:
        parser.error("--data-dir is required for the MCP server")
