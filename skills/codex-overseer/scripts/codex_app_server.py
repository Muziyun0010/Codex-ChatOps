"""Codex app-server RPC and native turn notifications over one connection."""
from __future__ import annotations

from contextlib import contextmanager, suppress
import json
import os
from pathlib import Path
from queue import Empty, SimpleQueue
import subprocess
import sys
from threading import Lock, Thread

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "chat-app"))
from runtime_paths import MANIFEST, find_codex_exe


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


class CodexRequestError(RuntimeError):
    """An explicit JSON-RPC rejection, as opposed to a lost response."""

    def __init__(self, method, error):
        self.method = method
        super().__init__(f"{method}：{error['message']}")


class CodexDispatchError(RuntimeError):
    """The client stopped before sending turn/start."""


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
        self.close_lock = Lock()
        self.request_id = 0
        self.read_error = ""
        self.reader = Thread(target=self.read, daemon=True)
        self.reader.start()

    def send(self, message):
        with self.write_lock:
            if self.process.stdin.closed or self.process.poll() is not None:
                raise RuntimeError("Codex 连接已关闭。")
            self.process.stdin.write(json.dumps(message) + "\n")
            self.process.stdin.flush()

    def close(self):
        """Close only the app-server (or proxy) process created for this connection."""
        with self.close_lock:
            if self.write_lock.acquire(timeout=0.2):
                try:
                    with suppress(OSError, ValueError):
                        self.process.stdin.close()
                finally:
                    self.write_lock.release()
            elif self.process.poll() is None:
                # A blocked pipe write must not prevent the owner from shutting down.
                with suppress(ProcessLookupError):
                    self.process.terminate()
            try:
                self.process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                with suppress(ProcessLookupError):
                    self.process.kill()
                self.process.wait()
            self.reader.join(timeout=1)
            # Release a caller waiting for an RPC or turn event even if a child
            # of the app-server inherited its stdout pipe.
            self.responses.put(None)
            self.events.put(None)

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
        except (OSError, ValueError, RuntimeError, KeyError, TypeError, AttributeError) as exc:
            self.read_error = f"读取 Codex 应答失败（{type(exc).__name__}）：{str(exc)[:200]}"
        finally:
            with suppress(OSError, ValueError):
                self.process.stdout.close()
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
                if self.read_error:
                    raise RuntimeError(self.read_error)
                if (code := self.process.poll()) is not None:
                    raise RuntimeError(f"Codex app-server 在应答 {method} 前退出（退出码 {code}）。请核对 Codex 路径和版本。")
                raise RuntimeError(f"Codex app-server 未返回 {method} 的应答。")
            if "error" in response:
                raise CodexRequestError(method, response["error"])
            return response["result"]


@contextmanager
def codex_app_server(exe: Path, *, stream=False, shared=False, cwd=None, diffs=False, opened=None):
    manifest = MANIFEST
    args = ["proxy"] if shared else ["--listen", "stdio://"]
    process = subprocess.Popen(
        [str(exe), "app-server", *args], cwd=cwd,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        text=True, encoding="utf-8", creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    client = CodexConnection(process, stream, shared, diffs)
    try:
        if opened is not None:
            opened(client)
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
        client.close()


def list_pages(request, method, **params):
    cursors = set()
    while True:
        page = request(method, {**params, "limit": 100})
        yield from page["data"]
        cursor = page.get("nextCursor")
        if not cursor:
            return
        if cursor in cursors:
            raise RuntimeError(f"Codex {method} 返回了重复的分页游标。")
        cursors.add(cursor)
        params["cursor"] = cursor


def inspect_codex(exe: Path, cwd=None):
    """Inspect native authentication and picker-visible models without starting a turn."""
    with codex_app_server(exe, cwd=cwd) as client:
        account = client.request("account/read", {"refreshToken": False})
        auth = account.get("account")
        result = {
            "connected": True,
            "auth_type": auth.get("type") if auth else None,
            "requires_login": bool(account["requiresOpenaiAuth"] and not auth),
            "models": [],
        }
        if result["requires_login"]:
            return result
        result["models"] = [{
            "model": model["model"],
            "name": model["displayName"],
            "default": model["isDefault"],
            "default_effort": model["defaultReasoningEffort"],
            "efforts": [item["reasoningEffort"] for item in model["supportedReasoningEfforts"]],
        } for model in list_pages(client.request, "model/list", includeHidden=False)]
        return result


def run_turn(exe, *, cwd, message, thread_id="", model="", reasoning="", sandbox="", approval_policy=None, client_review=False,
             started, receive, interactive=True, diffs=False, additional_context=None, opened=None):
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
    with codex_app_server(exe, stream=True, cwd=cwd, diffs=diffs, opened=opened) as client:
        if thread_id:
            response = client.request("thread/resume", {**params, "threadId": thread_id, "excludeTurns": True})
            if response["thread"]["id"] != thread_id:
                raise CodexDispatchError("Codex 返回了不同的会话。")
        else:
            response = client.request("thread/start", params)
        # A successful thread RPC may still have selected a different permission profile.
        for key in ("sandbox", "approvalPolicy", "approvalsReviewer"):
            if key not in params:
                continue
            requested = params[key]
            actual = response.get(key)
            if key == "sandbox":
                requested = {"read-only": "readOnly", "workspace-write": "workspaceWrite",
                             "danger-full-access": "dangerFullAccess"}[requested]
                actual = actual.get("type") if isinstance(actual, dict) else None
            if actual != requested:
                raise CodexDispatchError(f"{key} 请求 {params[key]}，Codex 返回 {actual or '未声明'}。请核对项目权限设置。")
        thread_id = response["thread"]["id"]
        started(response, client.process.pid)
        turn_params = {"threadId": thread_id, "input": [{"type": "text", "text": message, "text_elements": []}]}
        if additional_context:
            turn_params["additionalContext"] = additional_context
        if reasoning:
            turn_params["effort"] = reasoning
        turn = client.request("turn/start", turn_params)["turn"]
        while True:
            event = client.events.get()
            if event is None:
                raise RuntimeError(client.read_error or "Codex 事件连接在任务结束前断开。")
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
