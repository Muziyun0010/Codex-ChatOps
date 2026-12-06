"""Codex app-server RPC and native turn notifications over one connection."""
from __future__ import annotations

from contextlib import contextmanager, suppress
import json
import os
from pathlib import Path
from queue import Empty, SimpleQueue
import shutil
import subprocess
from threading import Lock, Thread


APPROVAL_METHODS = {
    "item/commandExecution/requestApproval", "item/fileChange/requestApproval", "item/permissions/requestApproval",
}
QUESTION_METHOD = "item/tool/requestUserInput"


def native_event(message, diffs=False):
    """Project notifications before queueing; only the chat client subscribes to turn patches."""
    method = message["method"]
    p = message.get("params") or {}
    thread_id = p.get("threadId")
    if method == "thread/started":
        thread_id = p["thread"]["id"]
    if not thread_id:
        return None
    event = {"method": method, "threadId": thread_id}
    if method == "thread/started" and p["thread"].get("name"):
        event["threadName"] = p["thread"]["name"]
    elif method == "thread/name/updated" and isinstance(p.get("threadName"), str):
        event["threadName"] = p["threadName"]
    if p.get("turnId"):
        event["turnId"] = p["turnId"]
    if "id" in message:
        if method not in APPROVAL_METHODS and method != QUESTION_METHOD:
            return None
        event.update(requestId=message["id"], itemId=p.get("itemId"), details={
            k: p[k] for k in ("kind", "command", "cwd", "reason", "grantRoot", "networkApprovalContext",
                              "additionalPermissions", "permissions", "availableDecisions", "questions", "environmentId")
            if p.get(k) is not None
        })
    elif method == "turn/diff/updated":
        if not diffs or not event.get("turnId") or not isinstance(p.get("diff"), str):
            return None
        event["diff"] = p["diff"]
    elif method in {"turn/started", "turn/completed"}:
        turn = p["turn"]
        event.update(turnId=turn["id"], status=turn["status"])
        if turn.get("error"):
            event["reason"] = str(turn["error"].get("message", ""))[:400]
    elif method in {"item/started", "item/completed"}:
        item = p["item"]
        kind = item["type"]
        if kind not in {"commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall", "webSearch", "agentMessage"}:
            return None
        if kind == "agentMessage" and (method != "item/completed" or item.get("phase") == "commentary"):
            return None
        event.update(itemId=item["id"], kind=kind)
        if item.get("status"):
            event["status"] = item["status"]
        if kind == "commandExecution" and item.get("exitCode") is not None:
            event["exitCode"] = item["exitCode"]
        elif kind == "fileChange":
            event["files"] = len({change["path"] for change in item.get("changes", [])})
        elif kind in {"mcpToolCall", "dynamicToolCall"}:
            event["tool"] = str(item.get("tool", ""))[:100]
        elif kind == "agentMessage":
            text = item.get("text") or ""
            event["text"] = text if len(text) <= 1200 else text[:690] + "\n[…中段省略…]\n" + text[-500:]
    elif method == "thread/status/changed":
        event.update(status=p["status"]["type"], flags=p["status"].get("activeFlags", []))
    elif method == "thread/tokenUsage/updated":
        event["tokens"] = p["tokenUsage"]["total"]["totalTokens"]
    elif method == "serverRequest/resolved":
        event["requestId"] = p["requestId"]
    elif method == "error":
        event.update(reason=str(p["error"].get("message", ""))[:400], willRetry=bool(p.get("willRetry")))
    elif method not in {"thread/started", "thread/name/updated", "thread/closed"}:
        return None
    return event


def find_codex_exe() -> Path | None:
    env_exe = os.environ.get("CODEX_EXE")
    if env_exe and Path(env_exe).is_file():
        return Path(env_exe)

    local_app = os.environ.get("LOCALAPPDATA")
    if local_app:
        local = Path(local_app)
        versions = (path for path in (local / "OpenAI/Codex/bin").rglob("codex.exe") if path.is_file())
        newest = max(versions, key=lambda path: path.stat().st_mtime, default=None)
        if newest is not None:
            return newest
        for rel in ("Programs/Codex/resources/codex.exe", "Programs/Codex/resources/codex-cli/bin/codex.exe"):
            p = local / rel
            if p.is_file():
                return p

    appserver_exe = Path.home() / ".codex" / "plugins" / ".plugin-appserver" / "codex.exe"
    if appserver_exe.is_file():
        return appserver_exe

    which_exe = shutil.which("codex")
    return Path(which_exe) if which_exe else None


class CodexConnection:
    def __init__(self, process, stream, observer, diffs=False):
        self.process = process
        self.stream = stream
        self.observer = observer
        self.diffs = diffs
        self.events = SimpleQueue()
        self.responses = SimpleQueue()
        self.write_lock = Lock()
        self.request_lock = Lock()
        self.request_id = 0

    def send(self, message):
        with self.write_lock:
            self.process.stdin.write(json.dumps(message) + "\n")
            self.process.stdin.flush()

    def read(self):
        pending_files = {}
        try:
            for line in self.process.stdout:
                message = json.loads(line)
                if "method" not in message:
                    if "id" in message:
                        self.responses.put(message)
                    continue
                event = native_event(message, self.diffs) if self.stream else None
                if event:
                    key = (event["threadId"], event.get("turnId"), event.get("itemId"))
                    if event.get("kind") == "fileChange":
                        if event["method"] == "item/started":
                            pending_files[key] = [
                                {k: c[k] for k in ("path", "kind")} for c in message["params"]["item"].get("changes", [])
                            ]
                        else:
                            pending_files.pop(key, None)
                    elif event["method"] == "item/fileChange/requestApproval" and key in pending_files:
                        event["details"]["files"] = pending_files[key]
                    elif event["method"] == "turn/completed":
                        pending_files = {k: v for k, v in pending_files.items() if k[:2] != key[:2]}
                    self.events.put(event)
                elif "id" in message and not self.observer:
                    self.send({"id": message["id"], "error": {"code": -32601, "message": "Unsupported client request"}})
        except (OSError, ValueError):
            pass
        finally:
            self.responses.put(None)
            self.events.put(None)

    def request(self, method, params):
        with self.request_lock:
            self.request_id += 1
            self.send({"id": self.request_id, "method": method, "params": params})
            try:
                response = self.responses.get(timeout=30)
            except Empty as error:
                raise RuntimeError(f"Codex app-server 调用 {method} 超时。") from error
            if response is None or response["id"] != self.request_id:
                raise RuntimeError(f"Codex app-server 未返回 {method} 的应答。")
            if "error" in response:
                raise RuntimeError(f"{method}：{response['error']['message']}")
            return response["result"]


@contextmanager
def codex_app_server(exe: Path, *, stream=False, shared=False, cwd=None, diffs=False):
    manifest = json.loads((Path(__file__).resolve().parents[3] / "plugin.json").read_text(encoding="utf-8"))
    args = ["proxy"] if shared else ["--listen", "stdio://"]
    with subprocess.Popen(
        [str(exe), "app-server", *args], cwd=cwd,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        text=True, encoding="utf-8", creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    ) as process:
        client = CodexConnection(process, stream, shared, diffs)
        reader = Thread(target=client.read, daemon=True)
        reader.start()
        try:
            client.request("initialize", {
                "clientInfo": {"name": manifest["name"], "version": manifest["version"]},
                "capabilities": {"experimentalApi": True, "optOutNotificationMethods": [
                    "item/commandExecution/outputDelta", "item/agentMessage/delta",
                    "item/reasoning/textDelta", "item/reasoning/summaryTextDelta",
                    "item/fileChange/outputDelta", "item/fileChange/patchUpdated",
                    *([] if diffs else ["turn/diff/updated"]),
                ]},
            })
            client.send({"method": "initialized"})
            yield client
        finally:
            with client.write_lock, suppress(BrokenPipeError):
                process.stdin.close()
            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
            reader.join(timeout=1)


def run_turn(exe, *, cwd, message, thread_id="", model="", reasoning="", sandbox="", approval_policy=None, client_review=False,
             started, receive, interactive=True, diffs=False, additional_context=None):
    """Keep the connection that started the turn alive until its own completion."""
    params = {"cwd": str(cwd)} if cwd is not None else {}
    if model:
        params["model"] = model
    if sandbox:
        params["sandbox"] = sandbox
    if client_review:
        params["approvalsReviewer"] = "user"  # Codex ChatOps owns the app-server client connection.
    if approval_policy:
        params["approvalPolicy"] = approval_policy
    elif not interactive:
        params["approvalPolicy"] = "never"  # Preserve codex exec's noninteractive policy.
    with codex_app_server(exe, stream=True, cwd=cwd, diffs=diffs) as client:
        if thread_id:
            thread = client.request("thread/resume", {**params, "threadId": thread_id, "excludeTurns": True})["thread"]
            if thread["id"] != thread_id:
                raise RuntimeError("Codex 返回了不同的会话。")
        else:
            thread = client.request("thread/start", params)["thread"]
        thread_id = thread["id"]
        started(thread, client.process.pid)
        turn_params = {"threadId": thread_id, "input": [{"type": "text", "text": message, "text_elements": []}]}
        if additional_context:
            turn_params["additionalContext"] = additional_context
        if reasoning:
            turn_params["effort"] = reasoning
        turn = client.request("turn/start", turn_params)["turn"]
        while True:
            event = client.events.get()
            if event is None:
                raise RuntimeError("Codex 事件连接在任务结束前断开。")
            if event["threadId"] != thread_id or event.get("turnId", turn["id"]) != turn["id"]:
                if "details" in event:
                    client.send({"id": event["requestId"], "error": {"code": -32600, "message": "Request outside this turn"}})
                continue
            receive(event, client)
            if event["method"] == "turn/completed":
                # Keep name updates queued while the receiver handled the terminal event.
                while not client.events.empty():
                    update = client.events.get_nowait()
                    if update and update["method"] == "thread/name/updated" and update["threadId"] == thread_id:
                        receive(update, client)
                return event["status"]
            if event["method"] == "thread/closed":
                raise RuntimeError("Codex 会话在本轮结束前已关闭。")
