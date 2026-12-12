"""Dispatch native Codex tasks, subscribe to a shared Desktop runtime, or audit stored rollouts."""
from __future__ import annotations

import argparse
from collections import Counter
from contextlib import contextmanager
import ctypes
from ctypes import wintypes
import datetime as dt
import html
from itertools import chain
import json
import os
from pathlib import Path
import re
import sqlite3
from stat import S_ISREG
import subprocess
import sys
import time
from typing import Any
from uuid import UUID, uuid4

from codex_app_server import CodexDispatchError, CodexRequestError, codex_app_server, find_codex_exe, list_pages, run_turn
from runtime_paths import CODEX_HOME

DEFAULT_SESSIONS_DIR = CODEX_HOME / "sessions"
DEFAULT_ARCHIVED_DIR = CODEX_HOME / "archived_sessions"
DEFAULT_STATE_DB = Path(os.environ.get("CODEX_SQLITE_HOME") or CODEX_HOME).expanduser() / "state_5.sqlite"

BOILERPLATE_PREFIXES = (
    "<environment_context>",
    "# AGENTS.md",
    "<INSTRUCTIONS>",
    "<permissions",
    "<turn_aborted>",
    "<skill>",
)
READ_CMD_RE = re.compile(
    r"\b(rg|grep|Get-Content|type|cat|Select-String|Get-ChildItem|ls|dir|git\s+(?:status|diff|log|show))\b",
    re.I,
)
EDIT_CMD_RE = re.compile(r"\b(apply_patch|Set-Content|Out-File|Add-Content|sed\s+-i)\b|>\s*\S", re.I)
PATCH_FILE_RE = re.compile(r"^\*\*\* (?:Update File|Add File|Delete File|Move to): (.+)$", re.M)


def configure_stdio() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")


def strip_win_prefix(path_str: str) -> str:
    if path_str.startswith("\\\\?\\"):
        return path_str[4:]
    return path_str


def clean_text(text: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(text)).strip()


def is_boilerplate(text: str) -> bool:
    stripped = text.lstrip()
    return not stripped or stripped.startswith(BOILERPLATE_PREFIXES)


def extract_message_text(content: Any) -> str:
    if isinstance(content, str):
        return content.strip()
    if not isinstance(content, list):
        return ""
    parts: list[str] = []
    for item in content:
        if isinstance(item, dict) and item.get("type") in ("input_text", "output_text", "text"):
            txt = item.get("text", "")
            if isinstance(txt, str) and not is_boilerplate(txt):
                parts.append(txt.strip())
    return "\n".join(parts).strip()


def rollout_path(path: Path) -> Path:
    """Codex can keep the plain path in the index after compressing an idle rollout."""
    plain = path.with_suffix("") if path.name.endswith(".jsonl.zst") else path
    if plain.suffix != ".jsonl" or plain.is_file():
        return plain
    compressed = plain.with_suffix(".jsonl.zst")
    return compressed if compressed.is_file() else plain


def rollout_files(root: Path, pattern: str):
    for path in root.rglob(pattern + "*"):
        if path.suffix == ".jsonl" or (path.name.endswith(".jsonl.zst") and not path.with_suffix("").is_file()):
            yield path


@contextmanager
def open_rollout(path: Path):
    path = rollout_path(path)
    if not path.name.endswith(".jsonl.zst"):
        with path.open("rb") as stream:
            yield stream
        return
    try:
        if sys.version_info >= (3, 14):
            from compression import zstd
        else:
            from backports import zstd
    except ImportError as exc:
        raise OSError("读取 .jsonl.zst 需要 Zstandard 支持，请运行 chat-app/launch.py --setup。") from exc
    try:
        with zstd.open(path, "rb") as stream:
            yield stream
    except (EOFError, zstd.ZstdError) as exc:
        raise OSError(f"无法解压 Codex 会话记录：{path}") from exc


def rollout_size(path: Path) -> int:
    # Offsets count JSONL bytes, even after Codex materializes a resumed thread.
    with open_rollout(path) as stream:
        return stream.seek(0, os.SEEK_END)


def query_threads_db(db_path: Path, cwd_filter: str = "", include_archived: bool = False,
                     *, thread_id: str = "") -> list[dict[str, Any]] | None:
    if not db_path.is_file():
        return None
    uri = db_path.absolute().as_uri() + "?mode=ro"
    conn = None
    try:
        conn = sqlite3.connect(uri, uri=True, timeout=3.0)
        sql = (
            "SELECT id, title, cwd, archived, updated_at, rollout_path "
            "FROM threads WHERE 1=1"
        )
        params: list[Any] = []
        if thread_id:
            sql += " AND id = ?"
            params.append(thread_id)
        if not include_archived:
            sql += " AND archived = 0"
        if cwd_filter:
            sql += " AND lower(cwd) LIKE ?"
            params.append(f"%{cwd_filter.casefold()}%")
        sql += " ORDER BY updated_at DESC"
        rows = []
        for tid, title, cwd, archived, updated_at, stored_path in conn.execute(sql, params):
            rp = rollout_path(Path(strip_win_prefix(stored_path or "")))
            try:
                file_stat = rp.stat()
            except OSError as exc:
                if thread_id and not isinstance(exc, FileNotFoundError):
                    raise
                file_stat = None
            exists = file_stat is not None and S_ISREG(file_stat.st_mode)
            rows.append(
                {
                    "id": tid or "",
                    "title": clean_text(title or ""),
                    "cwd": strip_win_prefix(cwd or ""),
                    "archived": bool(archived),
                    "updated_at": int(updated_at or 0),
                    "path": rp,
                    "exists": exists,
                    "size_kb": round(file_stat.st_size / 1024, 1) if exists else 0.0,
                }
            )
        return rows
    except sqlite3.Error:
        if thread_id:
            raise
        return None
    finally:
        if conn is not None:
            conn.close()


def quick_summary(path: Path) -> dict[str, Any]:
    cwd = ""
    session_id = ""
    title = None
    with open_rollout(path) as fh:
        for raw in fh:
            line = raw.decode("utf-8", errors="replace")
            if '"session_meta"' not in line and (title is not None or not any(
                k in line for k in ('"user_message"', '"role":"user"', '"role": "user"')
            )):
                continue
            try:
                obj = json.loads(line)
            except ValueError:
                continue
            if not isinstance(obj, dict) or not isinstance(obj.get("payload"), dict):
                continue
            t = obj.get("type")
            p = obj["payload"]
            if t == "session_meta":
                cwd = strip_win_prefix(p.get("cwd") or cwd)
                session_id = p.get("id") or session_id
            elif title is None and t == "event_msg" and p.get("type") == "user_message":
                msg = p.get("message", "")
                if isinstance(msg, str) and not is_boilerplate(msg):
                    title = clean_text(msg)
            elif title is None and t == "response_item" and p.get("type") == "message" and p.get("role") == "user":
                txt = extract_message_text(p.get("content"))
                if txt:
                    title = clean_text(txt)
            if session_id and title:
                break

    stat = path.stat()
    return {
        "id": session_id,
        "path": path,
        "exists": True,
        "updated_at": int(stat.st_mtime),
        "size_kb": round(stat.st_size / 1024, 1),
        "cwd": cwd,
        "archived": DEFAULT_ARCHIVED_DIR in path.parents,
        "title": title or "",
    }


def session_summaries(args, include_archived, name=""):
    roots = [Path(args.sessions_dir)]
    if include_archived:
        roots.append(DEFAULT_ARCHIVED_DIR)
    paths = (path for root in roots for path in rollout_files(root, "*.jsonl"))
    cwd = (args.cwd or "").casefold()
    for path in sorted(paths, key=lambda p: p.stat().st_mtime, reverse=True):
        if name and name not in str(path).casefold():
            continue
        info = quick_summary(path)
        if cwd in info["cwd"].casefold():
            yield info


def list_threads(args: argparse.Namespace) -> list[dict[str, Any]]:
    archived = bool(getattr(args, "archived", False))
    rows = query_threads_db(Path(args.state_db), cwd_filter=args.cwd or "", include_archived=archived)
    return rows if rows is not None else list(session_summaries(args, archived))


def cmd_list(args: argparse.Namespace) -> int:
    rows = list_threads(args)
    if not rows:
        print(f"未找到匹配的会话（cwd={args.cwd!r}, archived={args.archived}）。")
        return 0

    for idx, row in enumerate(rows[: args.limit], 1):
        ts = dt.datetime.fromtimestamp(row["updated_at"]).strftime("%Y-%m-%d %H:%M") if row["updated_at"] else "unknown"
        state = "已归档" if row["archived"] else "活跃"
        print(
            f"[{idx}] {ts} | {state} | {row['size_kb']}KB | ID: {row['id']} | CWD: {row['cwd'] or '(unknown)'}"
        )
        if row["title"]:
            print(f"    title: {row['title'][:140]}")
        print(f"    file:  {row['path']}")
    print(f"共匹配 {len(rows)} 条会话（当前显示前 {min(len(rows), args.limit)} 条）。")
    return 0


def resolve_target(target: str, args: argparse.Namespace, *, dispatch=False) -> dict[str, Any] | None:
    if not dispatch:
        candidate = rollout_path(Path(strip_win_prefix(target)))
        if candidate.is_file():
            return quick_summary(candidate)

    # Search both active and archived when inspecting an explicit ID or filename
    needle = target.casefold()
    if dispatch:
        if needle == "latest":
            if not args.cwd or not Path(args.cwd).is_dir():
                raise ValueError("向 latest 派单需要 --cwd 指定存在的项目目录。")
        elif not re.fullmatch(r"[0-9a-f][0-9a-f-]*", needle):
            raise ValueError("请指定 Codex 线程 UUID 或唯一前缀。")
    include_archived = needle != "latest" or getattr(args, "archived", False)
    scope = Path(args.cwd).resolve() if dispatch and args.cwd else None
    db_rows = query_threads_db(Path(args.state_db), cwd_filter="" if scope else args.cwd or "", include_archived=include_archived)
    if dispatch:
        if needle == "latest":
            if db_rows is None:
                raise ValueError("无法读取 Codex 索引，请使用明确的线程 ID。")
            return next((row for row in db_rows if row["exists"] and row["cwd"] and Path(row["cwd"]) == scope), None)
        rows = db_rows if db_rows is not None else session_summaries(args, include_archived, needle)
        matches = [row for row in rows if row["id"].casefold().startswith(needle)
                   and (scope is None or row["cwd"] and Path(row["cwd"]) == scope)]
        if len(matches) > 1:
            raise ValueError("该前缀匹配多个 Codex 会话，请用完整线程 UUID。")
        return matches[0] if matches else None
    if db_rows is not None:
        if needle == "latest":
            return next((row for row in db_rows if row["exists"]), None)
        for row in db_rows:
            if row["exists"] and row["id"].casefold().startswith(needle):
                return row
        for row in db_rows:
            if row["exists"] and (needle in str(row["path"]).casefold() or needle in row["title"].casefold()):
                return row

    return next(session_summaries(args, include_archived, "" if needle == "latest" else needle), None)


USER_NOTIFY_TOOLS = {
    "send_message_to_user_async",
    "request_user_input_async",
    "request_user_input",
    "ask_user",
}


def extract_tool_user_message(arg_str: str) -> str:
    try:
        parsed = json.loads(arg_str)
    except ValueError:
        return clean_text(arg_str)[:400]
    if isinstance(parsed, dict):
        for key in ("message", "text", "question", "prompt"):
            val = parsed.get(key)
            if isinstance(val, str) and val.strip():
                return val.strip()
        qs = parsed.get("questions")
        if isinstance(qs, list) and qs:
            parts = []
            for q in qs:
                if isinstance(q, dict) and (q.get("question") or q.get("title")):
                    parts.append(str(q.get("question") or q["title"]).strip())
                elif isinstance(q, str):
                    parts.append(q.strip())
            if parts:
                return " / ".join(parts)
    return clean_text(arg_str)[:400]


class RolloutAudit:
    """The audit and its byte cursor advance together for both inspect and watch."""

    def __init__(self, path: Path, offset: int = 0):
        self.path = path
        self.offset = max(0, offset)
        self.session_id = ""
        self.cwd = ""
        self.messages: list[tuple[str, str]] = []
        self.web_searches: list[str] = []
        self.read_cmds: list[str] = []
        self.edit_files: set[str] = set()
        self.other_tools: Counter[str] = Counter()
        self.last_user_text = None

    def read(self, *, live: bool = False) -> list[tuple[str, str]]:
        signals = []
        with open_rollout(self.path) as stream:
            stream.seek(self.offset)
            for line in stream:
                if live and not line.endswith(b"\n"):
                    break  # The writer may still be appending this record.
                self.offset += len(line)
                try:
                    record = json.loads(line.decode("utf-8", errors="replace"))
                except ValueError:
                    continue
                if isinstance(record, dict) and isinstance(record.get("payload"), dict):
                    signal = self.record(record.get("type"), record["payload"])
                    if live and signal:
                        signals.append(signal)
        return signals

    def record(self, record_type, payload):
        item = payload.get("type")
        if record_type == "session_meta":
            self.cwd = strip_win_prefix(payload.get("cwd") or self.cwd)
            self.session_id = payload.get("id") or self.session_id
        elif record_type == "event_msg":
            if item in ("task_started", "task_complete", "turn_aborted"):
                if item == "task_started":
                    self.last_user_text = None
                return "turn", item
            if item in ("request_user_input", "exec_approval_request", "apply_patch_approval_request"):
                return "reply", item
        elif record_type == "response_item":
            if item == "message":
                text = extract_message_text(payload.get("content"))
                if text and payload.get("role") == "assistant":
                    self.messages.append(("CODEX", text))
                    return "reply", payload.get("phase") or "message"
                if text and payload.get("role") == "user":
                    normalized = clean_text(text)
                    if normalized != self.last_user_text:
                        self.messages.append(("USER", text))
                        self.last_user_text = normalized
            elif item == "web_search_call":
                action = payload.get("action") or {}
                query = action.get("query") or action.get("url") or json.dumps(action, ensure_ascii=False)[:100]
                self.web_searches.append(str(query))
            elif item in ("function_call", "custom_tool_call"):
                name = str(payload.get("name") or "unknown")
                args = payload.get("arguments") if item == "function_call" else payload.get("input", "")
                text = args if isinstance(args, str) else json.dumps(args, ensure_ascii=False)
                if name in USER_NOTIFY_TOOLS:
                    message = extract_tool_user_message(text)
                    if message:
                        self.messages.append((f"CODEX({name})", message))
                        return "reply", name
                else:
                    self.record_tool(name, text)

    def record_tool(self, name: str, text: str) -> None:
        if name == "apply_patch":
            self.edit_files.update(path.strip() for path in PATCH_FILE_RE.findall(text))
        elif name in ("exec", "exec_command", "shell", "shell_command", "Bash"):
            try:
                args = json.loads(text)
            except ValueError:
                args = None
            if isinstance(args, dict):
                text = str(args.get("cmd") or args.get("command") or text)
            patched = PATCH_FILE_RE.findall(text)
            if patched:
                self.edit_files.update(path.strip() for path in patched)
            elif READ_CMD_RE.search(text):
                self.read_cmds.append(clean_text(text)[:140])
            else:
                self.other_tools["shell_edit" if EDIT_CMD_RE.search(text) else name] += 1
        elif "search" in name.casefold() or "web" in name.casefold():
            self.web_searches.append(f"{name}: {clean_text(text)[:100]}")
        else:
            self.other_tools[name] += 1

    def print_report(self, meta, *, turns: int, max_chars: int, show_tools: bool) -> None:
        print(f"THREAD:  {meta.get('id') or self.session_id or '(unknown)'}")
        print(f"SESSION: {self.path}")
        print(f"CWD:     {meta.get('cwd') or self.cwd or '(unknown)'}")
        print(f"BYTES:   {self.offset} | MSGS: {len(self.messages)} 条")
        if show_tools:
            print("\n=== 工具行为审计 ===")
            print(f"- 联网检索次数: {len(self.web_searches)}")
            for query in self.web_searches[-5:]:
                print(f"    * {query}")
            print(f"- 读码/检索命令次数: {len(self.read_cmds)}")
            for command in self.read_cmds[-6:]:
                print(f"    * {command}")
            print(f"- apply_patch 改过的文件 ({len(self.edit_files)}):")
            for path in sorted(self.edit_files)[:20]:
                print(f"    * {path}")
            if self.other_tools:
                print(f"- 其他工具调用计数: {dict(self.other_tools)}")

        tail = self.messages[-turns:] if turns > 0 else self.messages
        print(f"\n=== 对话记录（显示 {len(tail)} 条）===")
        for idx, (role, text) in enumerate(tail, 1):
            compact = clean_text(text)
            if len(compact) > max_chars:
                compact = compact[:max_chars] + " ...(截断)"
            print(f"[{idx}] {role}: {compact}")


def read_thread_messages(thread_id: str) -> list[tuple[str, str]]:
    """Return persisted messages in rollout order for one exact native thread ID."""
    thread_id = str(UUID(thread_id))
    db_path = Path(os.environ.get("CODEX_STATE_DB", DEFAULT_STATE_DB))
    sessions = Path(os.environ.get("CODEX_SESSIONS_DIR", DEFAULT_SESSIONS_DIR))
    rows = query_threads_db(db_path, include_archived=True, thread_id=thread_id) or []
    indexed_paths = (row["path"] for row in rows if row["exists"])
    pattern = f"rollout-*-{thread_id}.jsonl"
    stored_paths = chain.from_iterable(rollout_files(root, pattern) for root in (sessions, DEFAULT_ARCHIVED_DIR))
    for path in chain(indexed_paths, stored_paths):
        audit = RolloutAudit(path)
        try:
            audit.read()
        except FileNotFoundError:
            continue
        if not audit.session_id or audit.session_id == thread_id:
            return audit.messages
    return []


def cmd_inspect(args: argparse.Namespace) -> int:
    meta = resolve_target(args.target, args)
    if not meta or not meta["exists"]:
        print(f"未找到匹配的会话：{args.target} (cwd={args.cwd!r})")
        return 1
    audit = RolloutAudit(meta["path"], args.since_bytes)
    audit.read()
    audit.print_report(meta, turns=args.turns, max_chars=args.max_chars, show_tools=args.tools)
    return 0


def desktop_projects(request) -> list[dict]:
    return list(list_pages(request, "project/list"))


def read_desktop_projects() -> list[dict]:
    exe = find_codex_exe()
    if exe is None:
        raise FileNotFoundError("未找到 Codex CLI，请在插件设置 → 运行环境中指定可执行文件。")
    with codex_app_server(exe) as client:
        return desktop_projects(client.request)


def read_git_worktrees(cwd: Path) -> list[dict] | None:
    """Discover existing Git checkouts without creating or changing any of them."""
    try:
        # Never let a Git launcher inherit the MCP server's active stdin pipe.
        result = subprocess.run(["git", "worktree", "list", "--porcelain", "-z"], cwd=cwd,
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                text=True, encoding="utf-8", timeout=5,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except (OSError, subprocess.TimeoutExpired, UnicodeError):
        return None
    if result.returncode:
        return None
    worktrees = []
    for record in result.stdout.split("\0\0"):
        fields = dict((key, value) for field in record.split("\0") if field
                      for key, _, value in [field.partition(" ")])
        if ("worktree" in fields and "bare" not in fields and "prunable" not in fields
                and Path(fields["worktree"]).is_dir()):
            worktrees.append({"cwd": fields["worktree"], "branch": fields.get("branch", "").removeprefix("refs/heads/"),
                              "head": fields.get("HEAD", ""), "locked": "locked" in fields})
    return worktrees


def cmd_projects(_args: argparse.Namespace) -> int:
    try:
        projects = read_desktop_projects()
    except FileNotFoundError as error:
        print(f"错误：{error}", file=sys.stderr)
        return 1
    except (OSError, RuntimeError) as error:
        print(f"读取 Codex 桌面项目失败：{error}", file=sys.stderr)
        return 1
    for project in projects:
        print(f"{project['name']} [{project['id']}]")
        for root in project["roots"]:
            print(f"  {root['path']}")
    if not projects:
        print("Codex 桌面端还没有已保存的本机项目。")
    return 0


def choose_desktop_project(projects: list[dict], target: str, root_override: str) -> tuple[dict, Path]:
    key = target.strip().casefold()
    project = next((item for item in projects if item["id"].casefold() == key), None)
    if project is None:
        matches = [item for item in projects if item["name"].strip().casefold() == key]
        if len(matches) > 1:
            raise ValueError(f"项目 {target!r} 有同名项，请运行 projects 后用项目 ID 派单。")
        if not matches:
            raise ValueError(f"未找到项目 {target!r}，请运行 projects 查看项目名和 ID。")
        project = matches[0]

    roots = [Path(root["path"]).resolve() for root in project["roots"]]
    if not roots:
        raise ValueError(f"项目 {project['name']!r} 没有本机工作目录。")
    cwd = Path(root_override).resolve() if root_override else roots[0]
    if root_override and (not Path(root_override).is_absolute() or cwd not in roots):
        raise ValueError("--cwd 必须是选中项目已登记的绝对工作目录。")
    if not cwd.is_dir():
        raise ValueError(f"项目工作目录不存在：{cwd}")
    return project, cwd


def dispatch_new_project_thread(args: argparse.Namespace, message: str) -> int:
    exe = find_codex_exe()
    if not exe:
        print("错误：未找到本机 Codex CLI。", file=sys.stderr)
        return 1
    title = clean_text(args.title or message.strip().splitlines()[0])[:100] or "Codex ChatOps 派单"
    thread_id = ""
    queued = False

    try:
        with codex_app_server(exe) as client:
            project, cwd = choose_desktop_project(desktop_projects(client.request), args.project, args.cwd)
            print(f"PROJECT:       {project['name']} [{project['id']}]")
            print(f"CWD:           {cwd}")
            print(f"TITLE:         {title}")
            if args.dry_run:
                print("DRY-RUN: 只核对项目和工单。消息预览：")
                print(message[:500])
                return 0
            if not hasattr(os, "startfile"):
                raise RuntimeError("桌面新会话派单需要本机 Windows Codex 桌面端。")
            thread = client.request("thread/start", {"cwd": str(cwd), "projectId": project["id"]})["thread"]
            thread_id = str(UUID(thread["id"]))
            print(f"TARGET THREAD: {thread_id}", flush=True)
            # Naming an empty thread persists its project assignment before handing it to Desktop.
            client.request("thread/name/set", {"threadId": thread_id, "name": title})
            rollout = Path(thread["path"])
            before_bytes = rollout_size(rollout)

        # Queue from a fresh connection. A loaded idle thread would consume its queue here.
        with codex_app_server(exe) as client:
            client.request("thread/queue/add", {
                "threadId": thread_id,
                "clientUserMessageId": str(uuid4()),
                "input": [{"type": "text", "text": message, "text_elements": []}],
            })
            queued = True
        os.startfile(f"codex://threads/wake/{thread_id}")
    except (OSError, RuntimeError, ValueError) as error:
        print(f"桌面新会话派单未完成：{error}", file=sys.stderr)
        if thread_id:
            print(f"DESKTOP URL:   codex://threads/{thread_id}")
            print("工单已入队，可打开该会话继续。" if queued else "请先核对该会话的派单状态再重试。")
        return 1

    print(f"DESKTOP URL:   codex://threads/{thread_id}")
    print(f"ROLLOUT FILE:  {rollout}")
    print(f"BEFORE BYTES:  {before_bytes}")
    print(f"已入队，已发送桌面唤醒请求。使用共享 app-server 的桌面可订阅后续事件：events {thread_id}")
    return 0


def cmd_dispatch(args: argparse.Namespace) -> int:
    message = args.message
    if args.project is not None:
        return dispatch_new_project_thread(args, message)

    meta = resolve_target(args.thread, args, dispatch=True)
    if not meta or not meta.get("id"):
        print(f"错误：在 state_5.sqlite 中未找到会话 {args.thread!r}。", file=sys.stderr)
        return 1
    if meta.get("archived"):
        print(f"错误：会话 {meta['id']} 已归档，不能直接入队。请在 Codex 桌面端取消归档或选活跃会话。", file=sys.stderr)
        return 1

    exe = find_codex_exe()
    if not exe:
        print("错误：未找到本机 Codex CLI。", file=sys.stderr)
        return 1

    before_bytes = rollout_size(meta["path"]) if meta["exists"] else 0
    cmd = [str(exe), "queue", "--thread", meta["id"], "--message", message]
    print(f"TARGET THREAD: {meta['id']}")
    print(f"CWD:           {meta['cwd']}")
    print(f"TITLE:         {meta['title'][:100]}")
    print(f"ROLLOUT FILE:  {meta['path']}")
    print(f"BEFORE BYTES:  {before_bytes}")
    print(f"CODEX EXE:     {exe}")

    if args.dry_run:
        print("DRY-RUN: 未实际发送。消息预览：")
        print(message[:500])
        return 0

    try:
        proc = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30)
    except subprocess.TimeoutExpired:
        print("入队超时，结果未确认。请先核对目标线程，避免重复派单。", file=sys.stderr)
        return 124
    if proc.stdout.strip():
        print("STDOUT:", proc.stdout.strip())
    if proc.stderr.strip():
        print("STDERR:", proc.stderr.strip())
    if proc.returncode != 0:
        print(f"未确认入队（exit={proc.returncode}）。请先核对目标线程再重试。", file=sys.stderr)
        return proc.returncode

    print(f"已入队。使用共享 app-server 的桌面可订阅后续事件：events {meta['id']}")
    return 0


def cmd_events(args: argparse.Namespace) -> int:
    exe = find_codex_exe()
    if not exe:
        print("未找到本机 Codex。", file=sys.stderr)
        return 1
    try:
        thread_id = str(UUID(args.thread))
        with codex_app_server(exe, stream=True, shared=True) as client:
            cursor = None
            while True:
                loaded = client.request("thread/loaded/list", {"cursor": cursor, "limit": 100})
                if thread_id in loaded["data"]:
                    break
                cursor = loaded.get("nextCursor")
                if not cursor:
                    raise RuntimeError("这条会话不在共享运行实例中。")
            # Only attach to an already loaded runtime. Never resume a saved copy in a private server.
            client.request("thread/resume", {"threadId": thread_id, "excludeTurns": True})
            print(f"已订阅 {thread_id} 的后续事件。审批和回答由原窗口处理。", file=sys.stderr, flush=True)
            while True:
                event = client.events.get()
                if event is None:
                    raise RuntimeError("共享运行实例已断开。")
                if event["threadId"] == thread_id:
                    print(json.dumps({k: v for k, v in event.items() if k != "details"}, ensure_ascii=False), flush=True)
                    if event["method"] == "thread/closed":
                        return 0
    except (OSError, RuntimeError, ValueError) as exc:
        print(f"无法订阅这条桌面会话的实时事件。{exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130


def cmd_spawn(args: argparse.Namespace) -> int:
    exe = find_codex_exe()
    if not exe:
        print("错误：未找到本机 Codex CLI。", file=sys.stderr)
        return 1

    thread_id = ""
    before_bytes = 0
    if args.resume:
        try:
            thread_id = str(UUID(args.resume))
        except ValueError:
            meta = resolve_target(args.resume, args, dispatch=True)
            if not meta:
                print("未找到要续聊的会话。", file=sys.stderr)
                return 1
            thread_id = meta["id"]
        try:
            with codex_app_server(exe) as client:
                thread = client.request("thread/read", {"threadId": thread_id, "includeTurns": False})["thread"]
            cwd = Path(strip_win_prefix(thread["cwd"]))
            if thread["id"] != thread_id or (args.cwd and Path(args.cwd).resolve() != cwd.resolve()):
                raise ValueError("Codex 线程或原工作目录与续聊目标不符。")
            path = rollout_path(Path(thread["path"])) if thread.get("path") else None
            before_bytes = rollout_size(path) if path and path.is_file() else 0
        except (OSError, RuntimeError) as exc:
            print(f"读取会话失败：{exc}", file=sys.stderr)
            return 1
    else:
        cwd = Path(args.cwd).resolve()
        if not args.cwd or not cwd.is_dir():
            print("新任务需要有效的 --cwd 项目目录。", file=sys.stderr)
            return 2
    mode = "spawn (resume)" if thread_id else "spawn (new)"
    if args.dry_run:
        print(f"MODE: {mode}\nCWD: {cwd}\nSANDBOX: {args.sandbox or 'Codex default'}\nDRY-RUN: Codex app-server，未启动任务。")
        return 0

    def started(response, pid):
        thread = response["thread"]
        payload = {"mode": mode, "pid": pid, "thread_id": thread["id"], "cwd": str(cwd),
                   "rollout_path": thread.get("path") or "", "before_bytes": before_bytes}
        if args.meta_file:
            path = Path(args.meta_file).resolve()
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_name(f".{path.name}.{uuid4().hex}.tmp")
            try:
                tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
                tmp.replace(path)
            finally:
                tmp.unlink(missing_ok=True)
        print(f"MODE:          {mode}\nPID:           {pid}\nTHREAD:        {thread['id']}\nCWD:           {cwd}", flush=True)
        print(f"ROLLOUT FILE:  {payload['rollout_path']}\nBEFORE BYTES:  {before_bytes}", flush=True)

    def receive(event, client):
        print("EVENT: " + json.dumps(event, ensure_ascii=False), flush=True)
        if "details" in event:
            client.send({"id": event["requestId"], "error": {
                "code": -32601, "message": "This noninteractive task has no human input channel",
            }})

    try:
        status = run_turn(exe, cwd=cwd, thread_id=thread_id, message=args.message, model=args.model,
                          reasoning=args.reasoning, sandbox=args.sandbox,
                          started=started, receive=receive, interactive=False)
    except (CodexDispatchError, CodexRequestError) as error:
        print(f"Codex 未启动本轮任务：{error}", file=sys.stderr)
        return 1
    except (OSError, RuntimeError) as error:
        print(f"Codex 任务未确认完成：{error}", file=sys.stderr)
        return 1
    exit_code = 0 if status == "completed" else 1
    print(f"EXIT:          {exit_code}", flush=True)
    return exit_code


def wait_for_dir_change(directory: Path, timeout_ms: int = 1000) -> None:
    """Wait for a write or timeout while following a Desktop rollout."""
    if os.name == "nt":
        kernel32 = ctypes.windll.kernel32
        find = kernel32.FindFirstChangeNotificationW
        find.argtypes = (wintypes.LPCWSTR, wintypes.BOOL, wintypes.DWORD)
        find.restype = wintypes.HANDLE
        # FILE_NOTIFY_CHANGE_SIZE | FILE_NOTIFY_CHANGE_LAST_WRITE
        handle = find(str(directory), False, 0x0008 | 0x0010)
        if handle and handle != wintypes.HANDLE(-1).value:
            try:
                kernel32.WaitForSingleObject(wintypes.HANDLE(handle), timeout_ms)
            finally:
                kernel32.FindCloseChangeNotification(wintypes.HANDLE(handle))
            return
    time.sleep(timeout_ms / 1000.0)


def cmd_watch(args: argparse.Namespace) -> int:
    deadline = time.monotonic() + args.timeout
    meta: dict[str, Any] | None = None
    start_offset = args.since_bytes

    if args.from_meta:
        meta_path = Path(args.from_meta).resolve()
        while time.monotonic() < deadline and not meta_path.is_file():
            time.sleep(0.2)
        if not meta_path.is_file():
            print(f"WATCH TIMEOUT: 未等到 spawn 元数据文件 {meta_path}。", file=sys.stderr)
            return 124
        info = json.loads(meta_path.read_text(encoding="utf-8-sig"))
        rp = Path(info["rollout_path"])
        while time.monotonic() < deadline and not rollout_path(rp).is_file():
            time.sleep(0.2)
        rp = rollout_path(rp)
        if not rp.is_file():
            print(f"未找到 rollout 文件：{rp}", file=sys.stderr)
            return 1
        meta = {
            "id": info.get("thread_id", ""),
            "cwd": info.get("cwd", ""),
            "path": rp,
            "exists": True,
        }
        if start_offset < 0:
            start_offset = int(info.get("before_bytes", 0))
    else:
        if not args.target:
            print("错误：必须提供 target 或 --from-meta。", file=sys.stderr)
            return 2
        meta = resolve_target(args.target, args)
        if not meta or not meta["exists"]:
            print(f"未找到匹配的会话：{args.target} (cwd={args.cwd!r})", file=sys.stderr)
            return 1

    path = meta["path"]
    audit = RolloutAudit(path, rollout_size(path) if start_offset < 0 else start_offset)
    compressed_version = path.stat().st_mtime_ns if start_offset < 0 and path.suffix == ".zst" else None
    replies = completions = 0
    last_reply = last_completion = ""
    settle_deadline = None

    while time.monotonic() < deadline:
        # Compressed snapshots are immutable. A resumed writer appends to the plain sibling.
        audit.path = rollout_path(path)
        try:
            stamp = audit.path.stat()
        except FileNotFoundError:
            stamp = None
        changed = stamp and stamp.st_size > audit.offset
        if stamp and audit.path.suffix == ".zst":
            changed = compressed_version != stamp.st_mtime_ns
            compressed_version = stamp.st_mtime_ns
        if changed:
            for kind, label in audit.read(live=True):
                if kind == "reply":
                    replies += 1
                    last_reply = label
                elif label == "task_started":
                    settle_deadline = None
                else:
                    completions += 1
                    last_completion = label
                    delay = 0 if args.every_turn or args.until == "reply" else args.settle_seconds
                    settle_deadline = time.monotonic() + delay

        if args.until == "reply" and (replies or completions):
            if completions:
                event = f"{last_completion} (本段完成 {completions} 轮)"
            else:
                event = f"agent_reply (phase={last_reply}, 本段新回复 {replies} 条, 仍在执行)"
            break
        if settle_deadline is not None and time.monotonic() >= settle_deadline:
            event = f"{last_completion} (本段共完成 {completions} 轮)"
            break
        wake = min(deadline, settle_deadline) if settle_deadline is not None else deadline
        wait_for_dir_change(path.parent, timeout_ms=max(1, min(1500, int((wake - time.monotonic()) * 1000))))
    else:
        print(f"WATCH TIMEOUT: 超过 {args.timeout} 秒未检测到新回复或完成事件（当前偏移 {audit.offset}）。")
        return 124

    print(f"EVENT:      {event}")
    print(f"NEXT BYTES: {audit.offset}")
    audit.print_report(meta, turns=args.turns, max_chars=args.max_chars, show_tools=True)
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Audit and dispatch to local Codex Desktop sessions.")
    parser.add_argument(
        "--sessions-dir",
        default=os.environ.get("CODEX_SESSIONS_DIR", str(DEFAULT_SESSIONS_DIR)),
        help="Codex sessions root directory (fallback if state_5.sqlite missing)",
    )
    parser.add_argument(
        "--state-db",
        default=os.environ.get("CODEX_STATE_DB", str(DEFAULT_STATE_DB)),
        help="Path to Codex state_5.sqlite",
    )
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_projects = sub.add_parser("projects", help="List saved local Codex Desktop projects and their roots")
    p_projects.set_defaults(func=cmd_projects)

    p_list = sub.add_parser("list", help="List Codex threads from state_5.sqlite")
    p_list.add_argument("--cwd", default="", help="Filter threads whose cwd contains this substring")
    p_list.add_argument("--archived", action="store_true", help="Include archived threads")
    p_list.add_argument("--limit", type=int, default=15, help="Max threads to display")
    p_list.set_defaults(func=cmd_list)

    p_ins = sub.add_parser("inspect", help="Inspect a thread by UUID/prefix, 'latest', or file path")
    p_ins.add_argument("target", help="'latest', thread UUID/prefix, full path, or filename substring")
    p_ins.add_argument("--cwd", default="", help="Optional cwd substring filter")
    p_ins.add_argument("--archived", action="store_true", help="Include archived threads when resolving 'latest'")
    p_ins.add_argument("--turns", type=int, default=12, help="Number of recent messages to show (0 for all)")
    p_ins.add_argument("--max-chars", type=int, default=450, help="Max characters per message")
    p_ins.add_argument("--since-bytes", type=int, default=0, help="Read only bytes appended after this offset")
    p_ins.add_argument("--tools", action="store_true", help="Include web-search, code-read, and file-edit audit")
    p_ins.set_defaults(func=cmd_inspect)

    p_disp = sub.add_parser("dispatch", help="Queue a message into a new or existing Codex Desktop thread")
    target = p_disp.add_mutually_exclusive_group(required=True)
    target.add_argument("--thread", help="Active thread UUID or prefix (or 'latest' with --cwd)")
    target.add_argument("--project", help="Saved project name or ID in which to create a new Desktop thread")
    p_disp.add_argument("--cwd", default="", help="Project root for --project, or exact directory for --thread latest")
    p_disp.add_argument("--title", default="", help="Optional title for a new Desktop thread")
    p_disp.set_defaults(func=cmd_dispatch)

    p_spawn = sub.add_parser("spawn", help="Run a brand-new persistent Codex session (or resume one) managed by caller")
    p_spawn.add_argument("--cwd", default="", help="Project working directory (required for new session)")
    p_spawn.add_argument("--resume", default="", help="Existing thread UUID or prefix to resume instead of creating a new one")
    p_spawn.add_argument("--meta-file", default="", help="Optional JSON path to publish thread_id/rollout_path/before_bytes once started")
    p_spawn.add_argument("--model", default="", help="Model ID from chatops_codex_info or launch.py --doctor")
    p_spawn.add_argument("--reasoning", default="", help="Reasoning effort supported by the chosen model")
    p_spawn.add_argument("--sandbox", default="", choices=("", "read-only", "workspace-write", "danger-full-access"), help="Sandbox override for a new or resumed session")
    p_spawn.add_argument("--skip-git-repo-check", action="store_true", help=argparse.SUPPRESS)
    p_spawn.set_defaults(func=cmd_spawn)

    for command in (p_disp, p_spawn):
        command.add_argument("--message", default="", help="Instruction text to send")
        command.add_argument("--message-file", default="", help="Read the instruction from a UTF-8 file")
        command.add_argument("--dry-run", action="store_true", help="Resolve the target without sending")

    p_events = sub.add_parser("events", help="Subscribe to a loaded thread on the official shared app-server")
    p_events.add_argument("thread", help="Exact loaded Codex thread UUID")
    p_events.set_defaults(func=cmd_events)

    p_watch = sub.add_parser("watch", help="Block until Codex posts a text reply or finishes a turn")
    p_watch.add_argument("target", nargs="?", default="", help="'latest', thread UUID/prefix, or full path (optional with --from-meta)")
    p_watch.add_argument("--from-meta", default="", help="Wait for and read spawn --meta-file JSON instead of passing target manually")
    p_watch.add_argument("--cwd", default="", help="Optional cwd filter when target is 'latest'")
    p_watch.add_argument("--since-bytes", type=int, default=-1, help="Start offset (-1 means current EOF, or before_bytes when --from-meta)")
    p_watch.add_argument("--until", choices=("reply", "complete"), default="reply", help="Wake on any assistant text reply (default) or only on task_complete")
    p_watch.add_argument("--timeout", type=int, default=600, help="Max seconds to wait (default 600)")
    p_watch.add_argument("--settle-seconds", type=float, default=2.5, help="Wait briefly after task_complete in case queued turn starts (--until complete)")
    p_watch.add_argument("--every-turn", action="store_true", help="Exit immediately on the first task_complete (--until complete)")
    p_watch.add_argument("--turns", type=int, default=8, help="Recent messages to print on wakeup")
    p_watch.add_argument("--max-chars", type=int, default=3000, help="Max characters per message")
    p_watch.set_defaults(func=cmd_watch)

    return parser


def main() -> int:
    configure_stdio()
    parser = build_parser()
    args = parser.parse_args()
    if args.cmd in {"dispatch", "spawn"}:
        if args.message_file:
            try:
                args.message = Path(args.message_file).read_text(encoding="utf-8-sig").strip()
            except (OSError, UnicodeError) as error:
                parser.error(f"无法读取派单文件：{error}")
        if not args.message.strip():
            parser.error("必须通过 --message 或 --message-file 提供非空指令。")
    try:
        return args.func(args)
    except (OSError, ValueError, sqlite3.Error) as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    from launch import activate_dependencies
    from runtime_paths import plugin_data_dir
    activate_dependencies(plugin_data_dir())
    raise SystemExit(main())
