"""Read and manage Antigravity conversations through the local host services."""

import json
import os
from contextlib import closing
from http.client import HTTPConnection, HTTPException, HTTPSConnection
from pathlib import Path
from urllib.parse import urlsplit


def _host_endpoint():
    address = os.environ.get("ANTIGRAVITY_LS_ADDRESS")
    token = os.environ.get("ANTIGRAVITY_CSRF_TOKEN")
    if not address or not token:
        # The stdio server is launched by the language server itself.
        parent = os.getppid()
        daemon_dir = Path.home() / ".gemini" / "antigravity" / "daemon"
        for path in daemon_dir.glob("hub_*.json"):
            try:
                hub = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if isinstance(hub, dict) and hub.get("pid") == parent and hub.get("httpPort") and hub.get("csrfToken"):
                address = f"127.0.0.1:{hub['httpPort']}"
                token = hub["csrfToken"]
                break
        else:
            raise OSError("找不到 Codex ChatOps MCP 所属的反重力后台。")
    endpoint = urlsplit(address if "://" in address else "http://" + address)
    if endpoint.scheme not in ("http", "https") or not endpoint.hostname:
        raise ValueError("反重力后台地址无效。")
    return endpoint, token


def host_call(method, body, *, timeout=8):
    endpoint, token = _host_endpoint()
    connect = HTTPSConnection if endpoint.scheme == "https" else HTTPConnection
    try:
        with closing(connect(endpoint.hostname, endpoint.port, timeout=timeout)) as client:
            client.request("POST", "/exa.language_server_pb.LanguageServerService/" + method,
                           json.dumps(body),
                           {"Content-Type": "application/json", "Connect-Protocol-Version": "1",
                            "x-codeium-csrf-token": token})
            response = client.getresponse()
            if response.status != 200:
                action = "撤回" if method in {"RevertToCascadeStep", "DeleteQueuedUserInputStep"} else "读取会话数据"
                raise ValueError(f"反重力未接受{action}（HTTP {response.status}）。")
            data = json.loads(response.read() or b"{}")
            if not isinstance(data, dict):
                raise ValueError("反重力返回的消息格式无效。")
            return data
    except HTTPException as error:
        raise OSError("反重力的响应不完整。") from error


def request(method, body, *, timeout=4):
    url, token = _host_endpoint()
    if url.hostname not in ("localhost", "127.0.0.1", "::1"):
        raise ValueError("反重力会话服务地址无效。")
    conn = (HTTPSConnection if url.scheme == "https" else HTTPConnection)(url.hostname, url.port, timeout=timeout)
    try:
        conn.request("POST", "/product.v1.ConversationService/" + method, json.dumps(body), {
            "Content-Type": "application/json", "Connect-Protocol-Version": "1",
            "x-antigravity-csrf-token": token,
        })
        response = conn.getresponse()
        data = json.loads(response.read())
        if not isinstance(data, dict):
            raise ValueError("反重力返回的会话数据格式无效。")
        if response.status == 404 and method in ("GetConversation", "DeleteConversation") and data.get("code") == "not_found":
            return None
        if response.status != 200:
            raise ValueError(f"反重力会话服务返回 HTTP {response.status}。")
        return data
    except HTTPException as exc:
        raise ValueError("反重力会话服务连接中断。") from exc
    finally:
        conn.close()


def describe(item):
    if not isinstance(item, dict) or not item.get("id"):
        raise ValueError("反重力返回的会话标识无效。")
    annotations, state, meta = (item.get(k, {}) for k in ("annotations", "state", "metadata"))
    if not all(isinstance(value, dict) for value in (annotations, state, meta)):
        raise ValueError("反重力返回的会话状态无效。")
    return {"id": item["id"], "preview": annotations.get("title") or state.get("summary") or "新会话",
            "updated_at": state.get("updateTime") or meta.get("createTime", ""),
            "project_id": meta.get("projectId", ""),
            "archived": bool(annotations.get("archived")),
            "working": state.get("runState") in ("RUN_STATE_RUNNING", "RUN_STATE_CANCELLING")}


def get_conversation(conversation_id, *, timeout=4):
    result = request("GetConversation", {"conversationId": conversation_id}, timeout=timeout)
    if result is None:
        return None
    item = result.get("conversation", result)
    if not isinstance(item, dict) or item.get("id") != conversation_id:
        raise ValueError("反重力返回的会话不匹配。")
    return item


def _is_daemon_task(entry):
    if not isinstance(entry, dict):
        return False
    if entry.get("isDaemon") is True:
        return True
    inner = entry.get("task")
    return isinstance(inner, dict) and inner.get("isDaemon") is True


def conversation_working(conversation_id):
    item = get_conversation(conversation_id, timeout=1)
    if item is None:
        return False
    if item.get("state", {}).get("runState") in ("RUN_STATE_RUNNING", "RUN_STATE_CANCELLING"):
        return True
    # The host can go idle while a non-daemon background task is still running.
    # Daemon tasks (dev servers, standing crons) intentionally outlive turns.
    try:
        tasks = host_call("ListBackgroundTasks", {}, timeout=1).get("tasks", [])
    except (OSError, ValueError):
        return False
    return any(
        isinstance(task, dict) and task.get("conversationId") == conversation_id and not _is_daemon_task(task)
        for task in tasks
    )


def manage(action, source):
    if action == "list":
        threads, tokens = [], set()
        body = {"includeArchived": True, "pageSize": 100}
        while True:
            page = request("ListConversations", body)
            threads.extend(describe(c) for c in page.get("conversations", []))
            token = page.get("nextPageToken")
            if not token:
                try:
                    tasks = host_call("ListBackgroundTasks", {}, timeout=1).get("tasks", [])
                except (OSError, ValueError):
                    tasks = ()
                running_ids = {
                    task.get("conversationId")
                    for task in tasks
                    if isinstance(task, dict) and not _is_daemon_task(task) and task.get("conversationId")
                }
                if running_ids:
                    for thread in threads:
                        if thread["id"] in running_ids:
                            thread["working"] = True
                return threads
            if token in tokens:
                raise ValueError("反重力会话列表分页无效。")
            tokens.add(token)
            body["pageToken"] = token
    if action == "delete":
        return request("DeleteConversation", {"conversationId": source})
    if action in ("archive", "unarchive"):
        result = request("UpdateConversation", {
            "conversationId": source,
            "annotations": {"archived": action == "archive"},
        })
        return describe(result.get("conversation", result))
    if action not in ("create", "get"):
        raise ValueError("未知的会话操作。")
    original = get_conversation(source) if source else {}
    if original is None:
        if action == "get":
            return None
        raise ValueError("原会话已删除，请从其他会话新建。")
    if action == "get":
        return describe(original)
    meta = original.get("metadata", {})
    project = meta.get("projectId") if source else os.environ.get("ANTIGRAVITY_PROJECT_ID")
    body = {"projectId": project} if project else {}
    if project and meta.get("environmentId"):
        body["environmentId"] = meta["environmentId"]
    return describe(request("CreateConversation", body)["conversation"])
