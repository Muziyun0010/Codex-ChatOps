"""Deliver native Codex events and user decisions on the connection that owns the turn."""
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sys
import sqlite3
from time import monotonic
from threading import Condition, Lock, Thread
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills" / "codex-overseer" / "scripts"))
from codex_app_server import QUESTION_METHOD, CodexDispatchError, CodexRequestError, find_codex_exe, native_event, run_turn


APPROVAL_TITLES = {
    "item/commandExecution/requestApproval": "允许执行这条命令？",
    "item/fileChange/requestApproval": "允许修改这些文件？",
    "item/permissions/requestApproval": "允许使用这些权限？",
}


def play_request_sound():
    if sys.platform == "win32":
        import winsound
        try:
            winsound.PlaySound("Notification.Default", winsound.SND_ALIAS | winsound.SND_ASYNC | winsound.SND_NODEFAULT)
        except RuntimeError:
            pass  # Audio device or notification sound unavailable.


def finished_turn(client, thread_id, turn_id, dispatched_at):
    """Read an already finished native turn; never start or resume execution."""
    thread = client.request("thread/read", {"threadId": thread_id, "includeTurns": True})["thread"]
    if thread["id"] != thread_id:
        return []
    turns = thread.get("turns", [])
    if turn_id:
        turn = next((item for item in turns if item["id"] == turn_id), None)
    else:
        # Older dispatch rows only saved the thread. Never borrow a later turn in a reused chat.
        turn = turns[0] if len(turns) == 1 and (turns[0].get("startedAt") or 0) >= int(dispatched_at) else None
    if not turn or not turn.get("completedAt") or turn["status"] not in {"completed", "failed", "interrupted"}:
        return []
    params = {"threadId": thread_id, "turnId": turn["id"]}
    evidence = {}
    for item in turn.get("items", []):
        if item["type"] in {"commandExecution", "fileChange"} or (
                item["type"] == "agentMessage" and item.get("phase") == "final_answer"):
            event = native_event({"method": "item/completed", "params": {**params, "item": item}})
            if event:
                evidence[item["type"]] = event
    terminal = native_event({"method": "turn/completed", "params": {**params, "turn": turn}})
    return [event | {"sequence": i} for i, event in enumerate([*evidence.values(), terminal], 1)]


class CodexTask:
    def __init__(self, conversation, job_id, report, cwd, reviewer, sandbox, approval_policy):
        self.conversation = conversation
        self.job_id = job_id
        self.report = report
        self.cwd = cwd
        self.reviewer = reviewer
        self.sandbox = sandbox
        self.approval_policy = approval_policy
        self.changed = Condition()
        self.events = deque(maxlen=100)
        self.result_events = {}
        self.sequence = 0
        self.pending = {}
        self.submitted = {}
        self.approval_items = set()
        self.done = False
        self.thread_id = ""
        self.turn_id = ""
        self.effective_permissions = {}
        self.last_diff = ""
        self.client = None
        self.stopping = False
        self.worker = None
        self.control_lock = Lock()
        self.control_receipts = {}
        self.feedback = None

    def publish(self, event):
        # Called with changed held. Keep request details only while a decision is pending.
        self.sequence += 1
        entry = {k: v for k, v in event.items() if k != "details"} | {"sequence": self.sequence}
        self.events.append(entry)
        # Keep the last native evidence even when the live event window rolls over.
        method = entry["method"]
        if method in {"turn/completed", "connection/error", "dispatch/rejected"}:
            self.result_events[method] = entry
        elif method == "item/completed" and (entry.get("text") or "exitCode" in entry or "files" in entry):
            self.result_events[entry["kind"]] = entry
        self.changed.notify_all()

    def receive(self, event, client):
        method = event["method"]
        if method == "turn/diff/updated":
            if event["diff"] != self.last_diff:
                try:
                    if self.report(self, "diff", event["diff"]):
                        self.last_diff = event["diff"]
                except (OSError, sqlite3.Error):
                    with self.changed:
                        self.publish({"method": "error", "reason": "本次文件改动预览未能保存。"})
            return
        with self.changed:
            if event.get("turnId") and method != "thread/name/updated":
                self.turn_id = event["turnId"]
            if method == "turn/started" or event.get("threadName"):
                self.report(self, "thread", event.get("threadName", ""))
            if "details" in event:
                details = event["details"]
                if method == QUESTION_METHOD:
                    text = "\n".join(q["question"] for q in details.get("questions", [])) or "Codex 正在等待您的授权。"
                else:
                    text = (details.get("reason") or "").strip() or APPROVAL_TITLES[method]
                if not self.report(self, "request", text, event):
                    return
                self.pending[event["requestId"]] = (event, client)
                if method != QUESTION_METHOD and event.get("itemId"):
                    self.approval_items.add(event["itemId"])
                play_request_sound()
            elif method == "item/completed" and event.get("itemId") in self.approval_items:
                self.approval_items.remove(event["itemId"])
                code = event.get("exitCode")
                result = (f"命令已结束，退出码 {code}。" if code is not None else
                          {"completed": "操作已执行。", "failed": "操作执行失败。", "declined": "操作被拒绝。"}
                          .get(event.get("status")))
                if result:
                    self.report(self, "execution", result, event)
            elif method == "serverRequest/resolved":
                sent = self.submitted.pop(event["requestId"], None)
                if sent:
                    self.report(self, "ack", "", sent)
                else:
                    entry = self.pending.pop(event["requestId"], None)
                    if entry:
                        self.report(self, "reply", "这项请求已结束。", entry[0])
            self.publish(event)
        if method == "turn/completed":
            # Some app-server versions only expose the generated name in thread metadata.
            try:
                thread = client.request("thread/read", {"threadId": self.thread_id, "includeTurns": False})["thread"]
            except (OSError, RuntimeError, ValueError, KeyError):
                return
            if thread.get("id") == self.thread_id and thread.get("name"):
                self.report(self, "thread", thread["name"])

    def run(self, exe, message, model, reasoning, resume_thread, additional_context):
        def opened(client):
            with self.changed:
                self.client = client
                if self.stopping:
                    raise RuntimeError("MCP 服务正在关闭。")

        def started(response, _pid):
            thread = response["thread"]
            with self.changed:
                self.thread_id = thread["id"]
                self.effective_permissions = {key: response[key] for key in (
                    "sandbox", "approvalPolicy", "approvalsReviewer", "activePermissionProfile", "runtimeWorkspaceRoots"
                ) if key in response}
            if self.cwd is None and thread.get("cwd"):
                self.cwd = Path(thread["cwd"])
            try:
                self.report(self, "thread" if resume_thread else "started", thread.get("name") or "")
            except OSError:
                with self.changed:
                    self.publish({"method": "error", "reason": "子会话入口暂未保存。"})

        notice = "Codex 的任务连接意外结束。"
        try:
            with self.changed:
                if self.stopping:
                    raise RuntimeError("MCP 服务正在关闭。")
            status = run_turn(exe, cwd=self.cwd, message=message, model=model, thread_id=resume_thread,
                              reasoning=reasoning, started=started, receive=self.receive, diffs=True,
                              additional_context=additional_context, sandbox=self.sandbox, approval_policy=self.approval_policy,
                              client_review=bool(self.reviewer), opened=opened)
            notice = {"completed": "Codex 已完成本轮任务。", "interrupted": "Codex 本轮已中断。",
                      "failed": "Codex 本轮执行失败。"}.get(status, "Codex 已结束本轮。")
        except (OSError, RuntimeError, ValueError, KeyError, TypeError, AttributeError) as exc:
            with self.changed:
                terminal = self.result_events.get("turn/completed")
                if terminal:
                    notice = {"completed": "Codex 已完成本轮任务。", "interrupted": "Codex 本轮已中断。",
                              "failed": "Codex 本轮执行失败。"}.get(terminal["status"], notice)
                elif isinstance(exc, CodexDispatchError):
                    notice = f"未向 Codex 发送本轮任务：{exc}"
                    self.publish({"method": "dispatch/rejected", "reason": notice})
                elif isinstance(exc, CodexRequestError) and exc.method in {"initialize", "thread/start", "thread/resume", "turn/start"}:
                    notice = f"Codex 拒绝启动本轮任务：{exc}"
                    if exc.method == "thread/resume" and "already has an active writer" in str(exc):
                        notice += "。该会话正由另一个 Codex 实例持有（也可能处于空闲状态）。请在原实例继续，或待它释放线程后再续聊。未自动重派。"
                    self.publish({"method": "dispatch/rejected", "reason": notice})
                else:
                    notice = ("MCP 服务关闭，未能确认 Codex 本轮结果。" if self.stopping
                              else f"Codex 连接未能确认本轮结果。{str(exc)[:300]} 请先核对原线程，勿自动重派。")
                    self.publish({"method": "connection/error", "reason": notice})
        finally:
            self.last_diff = ""
            try:
                self.report(self, "finish", notice)
            finally:
                with self.changed:
                    self.client = None
                    self.pending.clear()
                    self.submitted.clear()
                    self.done = True
                    self.changed.notify_all()

    def stop(self):
        with self.changed:
            self.stopping = True
            client = self.client
            self.changed.notify_all()
        if client:
            client.close()

    def control(self, operation_id, action, text, additional_context):
        with self.control_lock:
            if operation_id in self.control_receipts:
                if self.control_receipts[operation_id] != (action, text):
                    raise ValueError("反馈编号已用于另一项操作。")
                return
            with self.changed:
                client, thread, turn = self.client, self.thread_id, self.turn_id
                if client is None or not turn or self.stopping or self.done or "turn/completed" in self.result_events:
                    raise ValueError("这轮任务当前不能接收操作。")
            if action == "feedback-pause":
                client.request("turn/interrupt", {"threadId": thread, "turnId": turn})
            else:
                client.request("turn/steer", {"threadId": thread, "expectedTurnId": turn,
                               **({"additionalContext": additional_context} if additional_context else {}),
                               "clientUserMessageId": operation_id, "input": [{"type": "text", "text": text, "text_elements": []}]})
            self.control_receipts[operation_id] = (action, text)

    def wait(self, after):
        with self.changed:
            # Timeout only renews the MCP transport lease. It never queries Codex.
            self.changed.wait_for(lambda: self.sequence > after or self.done or self.stopping, timeout=18)
            return {"job_id": self.job_id, "thread_id": self.thread_id, "turn_id": self.turn_id,
                    "effective_permissions": self.effective_permissions,
                    "cursor": self.sequence, "done": self.done,
                    "missed": bool(self.events and after + 1 < self.events[0]["sequence"]),
                    "events": [e for e in self.events if e["sequence"] > after],
                    "pending": [e for e, _ in self.pending.values()]}

    def answer(self, thread_id, turn_id, request_id, action, answers, *, model_review=False):
        with self.changed:
            if self.stopping or self.done or "turn/completed" in self.result_events:
                raise ValueError("这轮任务已经关闭，不能再提交审批。")
            entry = self.pending.get(request_id)
            if not entry or entry[0]["threadId"] != thread_id or entry[0]["turnId"] != turn_id:
                raise ValueError("这项请求已处理或不属于当前任务。")
            event, client = entry
            details = event["details"]
            if model_review:
                if self.reviewer != "assistant" or event["method"] not in APPROVAL_TITLES:
                    raise ValueError("这项请求由用户处理。")
                if action == "inspect":
                    return {"method": event["method"], "cwd": str(self.cwd) if self.cwd else None, "details": details}
            if event["method"] == QUESTION_METHOD:
                questions = details["questions"]
                if action != "answer" or set(answers) != {q["id"] for q in questions}:
                    raise ValueError("请逐项填写这次提问。")
                result = {}
                for q in questions:
                    value = answers[q["id"]].strip()
                    if not value or (q.get("options") and not q.get("isOther") and
                                     value not in {o["label"] for o in q["options"]}):
                        raise ValueError("请填写有效答案。")
                    result[q["id"]] = {"answers": [value]}
                result = {"answers": result}
            elif action not in {"accept", "acceptForSession", "decline", "cancel"}:
                raise ValueError("请选择允许或拒绝。")
            elif details.get("availableDecisions") is not None and action not in details["availableDecisions"]:
                raise ValueError("Codex 没有为这项请求提供该选项。")
            elif event["method"] == "item/permissions/requestApproval":
                result = {"permissions": details["permissions"] if action in {"accept", "acceptForSession"} else {},
                          "scope": "session" if action == "acceptForSession" else "turn"}
            else:
                result = {"decision": action}
            client.send({"id": request_id, "result": result})
            del self.pending[request_id]
            self.submitted[request_id] = event
            if action == "answer":
                receipt = "您的回答：" + " / ".join("已提交" if q.get("isSecret") else answers[q["id"]]
                                                     for q in details["questions"])
            else:
                receipt = {"accept": "已同意", "acceptForSession": "本会话已允许",
                           "decline": "已拒绝", "cancel": "已取消"}[action]
            self.report(self, "submitted", receipt, event | {"reviewed_by": "assistant"} if model_review else event)
            self.publish({"method": "request/answered", "threadId": thread_id, "turnId": turn_id, "requestId": request_id})


class CodexTasks:
    def __init__(self, report, data_dir):
        self.report = report
        self.data_dir = data_dir
        self.jobs = {}
        self.lock = Lock()
        self.closing = False

    def start(self, conversation, cwd, message, model="", reasoning="", job_id="", resume_thread="", feedback=None,
              additional_context=None, sandbox=None, approval_policy=None, reviewer=None) -> tuple[str, bool]:
        directory = Path(cwd) if cwd is not None else None
        if not message.strip():
            raise ValueError("请填写本轮要交给 Codex 的任务。")
        if (directory is None and not resume_thread) or (
                directory is not None and (not directory.is_absolute() or not directory.is_dir())):
            raise ValueError("请为新派单指定存在的项目绝对路径，或传入原 Codex 线程 ID 续聊。")
        exe = find_codex_exe(self.data_dir)
        if not exe:
            raise ValueError("未找到本机 Codex 可执行文件。")
        with self.lock:
            if self.closing:
                raise ValueError("MCP 服务正在关闭，不能再派单。")
            if job_id and job_id in self.jobs:
                existing = self.get_locked(conversation, job_id)
                if existing.feedback != feedback:
                    raise ValueError("编号已用于另一项任务。")
                return existing.job_id, False
            if resume_thread and any(not job.done and job.thread_id == resume_thread for job in self.jobs.values()):
                raise ValueError("这条 Codex 会话已有活动任务，请对原轮次反馈或等待结束后续聊。")
            finished = [key for key, job in self.jobs.items() if job.done]
            for key in finished[:-31]:
                del self.jobs[key]
            job = CodexTask(conversation, job_id or uuid4().hex, self.report, directory, reviewer, sandbox, approval_policy)
            job.thread_id = resume_thread
            job.feedback = feedback
            title = message.strip()[:64]
            # The history entry also identifies retries after an MCP restart.
            if not self.report(job, "start", f"已交给 Codex：{title}"):
                return job.job_id, False
            self.jobs[job.job_id] = job
            job.worker = Thread(target=job.run, args=(exe, message, model, reasoning, resume_thread, additional_context),
                                daemon=True)
            job.worker.start()
            return job.job_id, True

    def shutdown(self):
        """Reject new dispatches, close the owned connections, then settle receipts."""
        with self.lock:
            self.closing = True
            active = [job for job in self.jobs.values() if not job.done]
        if not active:
            return
        # Close connections concurrently so several waiting approvals do not
        # multiply the app-server's graceful-shutdown delay.
        with ThreadPoolExecutor(max_workers=min(8, len(active))) as pool:
            futures = [pool.submit(job.stop) for job in active]
            for future in futures:
                try:
                    future.result()
                except (OSError, RuntimeError) as exc:
                    print(f"Codex connection cleanup: {exc}", file=sys.stderr)
        deadline = monotonic() + 5
        for job in active:
            if job.worker:
                job.worker.join(timeout=max(0.0, deadline - monotonic()))
            if not job.done:
                print(f"Codex receipt not settled at shutdown: {job.job_id}", file=sys.stderr)

    def get_locked(self, conversation, job_id):
        job = self.jobs.get(job_id)
        if not job or job.conversation != conversation:
            raise ValueError("该任务的实时连接不在当前 Codex ChatOps 服务中。")
        return job

    def get(self, conversation, job_id):
        with self.lock:
            return self.get_locked(conversation, job_id)

    def active_conversations(self):
        with self.lock:
            return {job.conversation for job in self.jobs.values() if not job.done}

    def active_count(self):
        with self.lock:
            return sum(not job.done for job in self.jobs.values())

    def workspace_activity(self, cwd):
        """Snapshot this service's live task directories; no second task registry."""
        target = Path(cwd).resolve()
        with self.lock:
            directories = [job.cwd for job in self.jobs.values() if not job.done and job.cwd is not None]
        overlap = {}
        for directory in directories:
            path = directory.resolve()
            if path.is_relative_to(target) or target.is_relative_to(path):
                overlap[str(path)] = overlap.get(str(path), 0) + 1
        return [{"cwd": path, "active_tasks": count} for path, count in overlap.items()]

    def pending_request(self, conversation, ref):
        with self.lock:
            job = self.jobs.get(ref["job_id"])
        if job and job.conversation == conversation:
            with job.changed:
                entry = job.pending.get(ref["request_id"])
                if entry and entry[0]["turnId"] == ref["turn_id"]:
                    return entry[0]
