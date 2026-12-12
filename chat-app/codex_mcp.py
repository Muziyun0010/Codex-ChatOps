"""Host-independent MCP entrypoint for the shared Codex task engine."""
import asyncio
import os
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit
from urllib.request import url2pathname
from uuid import UUID, uuid4

from anyio import CancelScope
from fastmcp import Context, FastMCP
from fastmcp.exceptions import ToolError
from mcp.types import ToolAnnotations

from codex_tasks import CodexTasks
from parse_codex_session import DEFAULT_STATE_DB, query_threads_db, read_desktop_projects, read_thread_messages, strip_win_prefix


async def workspace_roots(ctx: Context) -> tuple[Path, ...]:
    return tuple(Path(url2pathname(uri.path)).resolve() for root in await ctx.list_roots()
                 if (uri := urlsplit(str(root.uri))).scheme == "file" and not uri.netloc)


def scoped_path(value: str, roots: tuple[Path, ...]) -> Path:
    path = Path(strip_win_prefix(value))
    if not path.is_absolute() or not any(path.is_relative_to(root) for root in roots):
        raise ToolError("工作目录不在客户端授权的 MCP roots 中。")
    path = path.resolve(strict=True)
    if not path.is_dir() or not any(path.is_relative_to(root) for root in roots):
        raise ToolError("工作目录不存在或超出授权范围。")
    return path


def thread_rows(**kwargs):
    rows = query_threads_db(Path(os.environ.get("CODEX_STATE_DB", DEFAULT_STATE_DB)), **kwargs)
    if rows is None:
        raise ToolError("无法读取 Codex 原生会话索引。")
    return rows


def thread_directory(thread_id: str, roots: tuple[Path, ...]) -> Path:
    rows = thread_rows(thread_id=str(UUID(thread_id)), include_archived=True)
    if not rows:
        raise ToolError("找不到该 Codex 会话。")
    return scoped_path(rows[0]["cwd"], roots)


def create_server(data_dir: Path) -> FastMCP:
    # Native Codex history is durable; live task state belongs to this session.
    tasks = CodexTasks(lambda *args: True, data_dir)
    session = uuid4().hex

    @asynccontextmanager
    async def lifespan(_server):
        try:
            yield {}
        finally:
            with CancelScope(shield=True):
                await asyncio.to_thread(tasks.shutdown)

    mcp = FastMCP("Codex Tasks", lifespan=lifespan)

    @mcp.tool(annotations=ToolAnnotations(readOnlyHint=True))
    async def codex_projects(ctx: Context) -> dict:
        """List native Codex Desktop projects within authorized MCP roots."""
        roots = await workspace_roots(ctx)
        projects = await asyncio.to_thread(read_desktop_projects)
        result = []
        for project in projects:
            allowed = []
            for root in project["roots"]:
                try:
                    scoped_path(root["path"], roots)
                except (OSError, ToolError):
                    continue
                allowed.append(root)
            if allowed:
                result.append({"id": project["id"], "name": project["name"], "roots": allowed})
        return {"projects": result}

    @mcp.tool(annotations=ToolAnnotations(readOnlyHint=True))
    async def codex_threads(ctx: Context, cwd: str, limit: int = 20) -> dict:
        """List recent native threads for an authorized project directory."""
        directory = scoped_path(cwd, await workspace_roots(ctx))
        rows = await asyncio.to_thread(thread_rows, cwd_filter=str(directory))
        rows = [row for row in rows if Path(row["cwd"]).is_relative_to(directory)]
        return {"threads": [{key: row[key] for key in ("id", "title", "cwd", "updated_at")}
                            for row in rows[:max(1, min(limit, 100))]]}

    @mcp.tool(annotations=ToolAnnotations(readOnlyHint=True))
    async def codex_thread_messages(ctx: Context, thread_id: str, limit: int = 10) -> dict:
        """Read recent persisted messages for one authorized native Codex thread."""
        thread_directory(thread_id, await workspace_roots(ctx))
        messages = await asyncio.to_thread(read_thread_messages, thread_id)
        return {"messages": [{"role": role, "text": text} for role, text in messages[-max(1, min(limit, 30)):]]}

    @mcp.tool
    async def codex_start(ctx: Context, message: str, cwd: str | None = None,
                          resume_thread: str = "", model: str = "", reasoning: str = "",
                          sandbox: Literal["read-only", "workspace-write"] | None = None,
                          approval_policy: Literal["on-request", "untrusted", "never"] | None = None) -> dict:
        """Dispatch an authorized task or resume an existing thread. Omitted sandbox and approval_policy preserve Codex's native settings. Override only for the actual task authorization. Approvals must reflect the user's decision."""
        roots = await workspace_roots(ctx)
        if resume_thread:
            directory = thread_directory(resume_thread, roots)
            if cwd is not None and scoped_path(cwd, roots) != directory:
                raise ToolError("续聊必须使用原会话工作目录。")
        else:
            if cwd is None:
                raise ToolError("新任务需要项目绝对路径。")
            directory = scoped_path(cwd, roots)
        job_id, dispatched = tasks.start(session, str(directory), message, model=model,
                                         reasoning=reasoning, resume_thread=resume_thread,
                                         sandbox=sandbox, approval_policy=approval_policy, reviewer="user")
        return {"job_id": job_id, "dispatched": dispatched}

    @mcp.tool(annotations=ToolAnnotations(readOnlyHint=True))
    async def codex_events(job_id: str, after: int = 0) -> dict:
        """Wait for task events. Reuse cursor as after; pending contains exact approval requests. done=false means the turn remains live."""
        job = tasks.get(session, job_id)
        state = await asyncio.to_thread(job.wait, max(0, after))
        with job.changed:
            state["result_events"] = list(job.result_events.values())
        return state

    @mcp.tool
    def codex_control(job_id: str, action: Literal["steer", "interrupt"], message: str = "") -> dict:
        """Steer or interrupt this connection's active turn; never start a replacement turn."""
        if action == "steer" and not message.strip():
            raise ToolError("请填写反馈内容。")
        tasks.get(session, job_id).control(uuid4().hex, "feedback-pause" if action == "interrupt" else "steer", message, None)
        return {"submitted": True}

    @mcp.tool
    def codex_answer(job_id: str, thread_id: str, turn_id: str, request_id: int | str,
                     action: Literal["accept", "acceptForSession", "decline", "cancel", "answer"], answers: dict[str, str] | None = None) -> dict:
        """Relay the user's explicit decision for the exact pending request. Never grant permission merely to complete a task."""
        tasks.get(session, job_id).answer(thread_id, turn_id, request_id, action, answers or {})
        return {"submitted": True}

    return mcp
