"""Exercise delivery from a scripted Codex stdio peer through the real Codex ChatOps MCP tools."""
import asyncio
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Event
from unittest.mock import patch


def turn_patch(name, lines):
    return (f"diff --git a/{name} b/{name}\nnew file mode 100644\n--- /dev/null\n+++ b/{name}\n"
            f"@@ -0,0 +1,{len(lines)} @@\n" + "".join("+" + line + "\n" for line in lines))


EXERCISE_PROMPT = "exercise\n" + "Keep every line of the original dispatch instruction.\n" * 4


def protocol_peer():
    thread, turn = "thread-A", "turn-A"
    secret = "unrelated-content-must-stay-out"

    def write(value):
        print(json.dumps(value), flush=True)

    def event(method, **params):
        write({"method": method, "params": {"threadId": thread, "turnId": turn, **params}})

    def request(identifier, method, **params):
        write({"id": identifier, "method": method, "params": {"threadId": thread, "turnId": turn, **params}})

    replies = {}
    resumed = False
    for line in sys.stdin:
        msg = json.loads(line)
        method = msg.get("method")
        if method == "initialize":
            write({"id": msg["id"], "result": {}})
        elif method == "initialized":
            continue
        elif method == "thread/start":
            thread_options = msg["params"]
            write({"id": msg["id"], "result": {"thread": {"id": thread, "path": None}}})
        elif method == "thread/read":
            assert msg["params"]["threadId"] == thread
            if not msg["params"]["includeTurns"]:
                name = {"manual follow-up": "复核派单验收"}.get(prompt)
                if prompt == "completed":
                    write({"method": "thread/name/updated", "params": {
                        "threadId": thread, "threadName": "迟到的真实会话名",
                    }})
                write({"id": msg["id"], "result": {"thread": {"id": thread, "name": name}}})
                continue
            prior = {"id": turn, "status": "interrupted", "startedAt": 5, "completedAt": 10, "items": []}
            later = {**prior, "id": "later-turn", "status": "completed", "startedAt": 12, "completedAt": 15}
            write({"id": msg["id"], "result": {"thread": {"id": thread, "turns": [prior, later]}}})
        elif method == "thread/resume":
            thread_options = msg["params"]
            assert thread_options["threadId"] == thread and thread_options["excludeTurns"]
            assert thread_options["approvalsReviewer"] == "user"
            resumed = True
            turn = "turn-resumed"
            write({"id": msg["id"], "result": {"thread": {"id": thread}}})
        elif method == "turn/steer":
            assert msg["params"]["expectedTurnId"] == turn and msg["params"]["threadId"] == thread
            assert msg["params"]["clientUserMessageId"] == "native-expand"
            context = msg["params"]["additionalContext"]["chatops.feedback"]
            assert context["kind"] == "untrusted" and "认可" in context["value"]
            assert not replies.get("steered"), "steering request was replayed"
            replies["steered"] = True
            write({"id": msg["id"], "result": {"turnId": turn}})
        elif method == "turn/interrupt":
            assert msg["params"] == {"turnId": turn, "threadId": thread}
            write({"id": msg["id"], "result": {}})
            event("turn/completed", turn={"id": turn, "status": "interrupted"})
        elif method == "turn/start":
            assert msg["params"]["threadId"] == thread
            event("turn/started", turn={"id": turn, "status": "inProgress"})
            write({"id": msg["id"], "result": {"turn": {"id": turn}}})
            prompt = msg["params"]["input"][0]["text"]
            if resumed:
                if prompt == "manual follow-up":
                    assert thread_options["sandbox"] == "read-only" and thread_options["approvalPolicy"] == "on-request"
                    event("item/completed", item={"id": "follow-up", "type": "agentMessage", "phase": "final_answer",
                                                   "text": "Follow-up received."})
                else:
                    assert "重新回答" in prompt
                    assert "认可" in msg["params"]["additionalContext"]["chatops.feedback"]["value"]
                event("turn/completed", turn={"id": turn, "status": "completed"})
                continue
            if prompt == "disconnect":
                return
            if prompt == "approved-error":
                assert thread_options["sandbox"] == "workspace-write" and thread_options["approvalPolicy"] == "untrusted"
                assert thread_options["approvalsReviewer"] == "user"
                request(0, "item/commandExecution/requestApproval", itemId="checked-command", command="fixture")
                request(1, "item/fileChange/requestApproval", itemId="file")
                request(2, "item/permissions/requestApproval", itemId="permission", permissions={"network": {"enabled": True}})
                continue
            if prompt.startswith("diff-"):
                first = turn_patch(prompt + ".py", ["private-patch-line"])
                event("turn/diff/updated", diff=first)
                event("turn/diff/updated", diff=first)
                event("turn/diff/updated", threadId="other", diff=turn_patch("foreign", ["wrong thread"]))
                event("turn/diff/updated", turnId="other", diff=turn_patch("foreign", ["wrong turn"]))
                request("patch-gate", "item/commandExecution/requestApproval", itemId="gate",
                        availableDecisions=["cancel" if prompt == "diff-interrupted" else "accept"])
                continue
            if prompt in {"completed", "failed", "interrupted"}:
                if prompt == "completed":
                    event("item/completed", item={"id": "cmd", "type": "commandExecution", "exitCode": 7,
                                                   "aggregatedOutput": secret})
                    event("item/completed", item={"id": "final", "type": "agentMessage", "phase": "final_answer",
                                                   "text": "result begins " + "x" * 2000 + " result ends"})
                    for value in range(110):
                        event("thread/tokenUsage/updated", tokenUsage={"total": {"totalTokens": value}})
                end = {"id": turn, "status": prompt}
                if prompt == "failed":
                    end["error"] = {"message": "fixture failure reason"}
                event("turn/completed", turn=end)
                continue
            assert prompt == EXERCISE_PROMPT
            event("thread/started", thread={"id": thread, "name": None})
            event("item/started", item={"id": "cmd", "type": "commandExecution", "command": secret})
            event("item/completed", threadId="other", item={"id": "foreign", "type": "commandExecution"})
            event("item/commandExecution/outputDelta", delta=secret)
            event("turn/diff/updated", diff=secret)
            event("item/completed", item={"id": "cmd", "type": "commandExecution", "status": "completed",
                                          "exitCode": 7, "aggregatedOutput": secret})
            event("item/completed", item={"id": "patch", "type": "fileChange", "status": "completed",
                                          "changes": [{"path": "a.py", "diff": secret}]})
            event("thread/tokenUsage/updated", tokenUsage={"total": {"totalTokens": 42}})
            for _ in range(2):  # One native request delivered twice.
                request(17, "item/commandExecution/requestApproval", itemId="approval", command="test command",
                        reason="读取验收数据。", availableDecisions=["accept", "decline"])
            request("17", "item/tool/requestUserInput", itemId="question", questions=[
                {"id": "format", "question": "Which format?", "options": [{"label": "CSV"}], "isOther": False}])
        elif method is None:
            if prompt == "approved-error":
                key = msg["id"]
                assert key in (0, 1, 2) and key not in replies
                replies[key] = msg["result"]
                assert replies[key] == ({"permissions": {"network": {"enabled": True}}, "scope": "session"}
                                        if key == 2 else {"decision": "acceptForSession"})
                event("serverRequest/resolved", requestId=key)
                if key == 0:
                    event("item/completed", item={"id": "checked-command", "type": "commandExecution",
                                                  "status": "failed", "exitCode": 1})
                if len(replies) == 3:
                    event("turn/completed", turn={"id": turn, "status": "completed"})
                continue
            if msg["id"] == "patch-gate":
                decision = "cancel" if prompt == "diff-interrupted" else "accept"
                assert msg["result"] == {"decision": decision}
                event("serverRequest/resolved", requestId="patch-gate")
                changed = (turn_patch(prompt + ".py", ["private-patch-line", "++literal", "<script>"])
                           + turn_patch("second.py", ["another"])) if prompt != "diff-revert" else ""
                event("turn/diff/updated", diff=changed)
                event("turn/diff/updated", diff=changed)
                status = {"diff-failed": "failed", "diff-interrupted": "interrupted"}.get(prompt, "completed")
                event("turn/completed", turn={"id": turn, "status": status})
                continue
            replies[msg["id"]] = msg["result"]
            event("serverRequest/resolved", requestId=msg["id"])
            if msg["id"] == "17":
                for thread_id, name in (("foreign", "无关会话"), (thread, "派单验收")):
                    write({"method": "thread/name/updated", "params": {"threadId": thread_id, "threadName": name}})
            if len(replies) == 2:
                assert replies == {17: {"decision": "decline"}, "17": {"answers": {"format": {"answers": ["CSV"]}}}}
                event("item/completed", item={"id": "a", "type": "agentMessage", "phase": "final_answer", "text": "Done."})
                event("turn/completed", turn={"id": turn, "status": "completed"})
        else:
            raise AssertionError(f"unexpected RPC {method}")


async def verify(directory, sound):
    from fastmcp import Client
    import codex_tasks
    import codex_app_server as native
    import server

    original_popen = subprocess.Popen
    launches = []
    opening = []

    def launch(argv, *args, **kwargs):
        assert argv[1:] == ["app-server", "--listen", "stdio://"]
        if not launches:
            opening.extend(server.read_history(server.thread_path(directory, "chat-A")))
        launches.append(argv)
        return original_popen([sys.executable, "-B", __file__, "--peer"], *args, **kwargs)

    with (patch.object(native.subprocess, "Popen", launch),
          patch.object(codex_tasks, "find_codex_exe", return_value=Path(sys.executable)),
          patch.object(server, "find_codex_exe", return_value=Path(sys.executable)),
          patch.object(server, "read_desktop_projects", return_value=[
              {"name": "外层项目", "roots": [{"path": str(directory.parent)}]},
              {"name": "赛博监工验收项目", "roots": [{"path": str(directory)}]},
          ])):
        async with Client(server.create_server(directory, host_config=directory / "config.json")) as mcp:
            async def call(name, **args):
                return (await mcp.call_tool(name, args)).structured_content

            owner = {"conversation_id": "chat-A", "job_id": "job-A"}
            dispatch = dict(owner, cwd=str(directory), message=EXERCISE_PROMPT)
            assert await call("chatops_codex", **dispatch) == {"job_id": "job-A", "dispatched": True}
            assert await call("chatops_codex", **dispatch) == {"job_id": "job-A", "dispatched": False}
            cursor, received, pending = 0, [], []
            while len(pending) < 2:
                state = await call("chat_codex_events", **owner, after=cursor)
                assert not state["done"]
                cursor, pending = state["cursor"], state["pending"]
                received.extend(state["events"])
            wire = json.dumps(received)
            assert "unrelated-content" not in wire and "foreign" not in wire
            assert {e["exitCode"] for e in received if "exitCode" in e} == {7}
            assert any(e.get("files") == 1 for e in received)
            assert any(e.get("tokens") == 42 for e in received)
            assert {r["requestId"] for r in pending} == {17, "17"}
            assert all("details" not in e for e in received)
            assert sound.call_count == 2  # One approval and one question, even with the panel closed.
            unnamed = await call("chat_load_state", conversation_id="chat-A")
            in_chat = unnamed["messages"]
            assert len(opening) == 1 and opening[0]["text"] == "赛博监工验收项目 · 新开会话"
            start = in_chat[0]
            assert len(in_chat) == 3 and start["id"] == opening[0]["id"]
            assert start["text"] == "赛博监工验收项目 · 新开会话"
            assert start["codex"]["thread_id"] == "thread-A" and not start["codex"]["thread_name"]
            assert unnamed["satellite_threads"] == [["thread-A", "exercise"]]
            assert start["codex"]["task_summary"] == "exercise" and "_codex_prompt_preview" not in start
            assert "Keep every line" not in json.dumps(in_chat)
            assert {m["codex_request"]["requestId"] for m in in_chat if "codex_request" in m} == {17, "17"}
            assert in_chat[1]["text"] == "读取验收数据。" and in_chat[2]["text"] == "Which format?"
            assert not (await call("chat_load_state", conversation_id="chat-B"))["messages"]
            follow_up = {"conversation_id": "chat-A", "resume_thread": "thread-A", "message": "manual follow-up",
                         "sandbox": "read-only", "approval_policy": "on-request"}
            async with Client(server.create_server(directory, host_config=directory / "config.json")) as parallel:
                reused = await parallel.call_tool("chatops_codex", follow_up | {"job_id": "job-A"})
                assert reused.structured_content == {"job_id": "job-A", "dispatched": False}
                busy = await parallel.call_tool("chatops_codex", follow_up, raise_on_error=False)
                assert busy.is_error and "还有一轮在运行" in busy.content[0].text
                wrong = await parallel.call_tool("chatops_codex", follow_up | {"conversation_id": "chat-B"},
                                                 raise_on_error=False)
                assert wrong.is_error
            wait = asyncio.create_task(call("chat_codex_events", **owner, after=cursor))
            await asyncio.sleep(.05)
            assert not wait.done(), "an idle subscription did not block"
            answer = dict(owner, thread_id="thread-A", turn_id="turn-A", request_id=17, action="decline")
            for overrides in ({"conversation_id": "chat-B"}, {"turn_id": "other"}, {"action": "acceptForSession"}):
                result = await mcp.call_tool("chat_codex_answer", answer | overrides, raise_on_error=False)
                assert result.is_error
            await call("chat_codex_answer", **(answer | {"request_id": "17", "action": "answer", "answers": {"format": "CSV"}}))
            state = await wait
            received.extend(state["events"])
            while not any(event.get("threadName") == "派单验收" for event in received):
                state = await call("chat_codex_events", **owner, after=state["cursor"])
                received.extend(state["events"])
            cursor = state["cursor"]
            assert not state["done"] and all(e["threadId"] == "thread-A" for e in state["events"])
            named = await call("chat_load_state", conversation_id="chat-A", state_after=unnamed["state_revision"], diff_after=0)
            assert named["satellite_threads"] == [["thread-A", "派单验收"]]
            renamed = named["messages"][0]
            assert renamed["id"] == start["id"] and renamed["codex"]["thread_name"] == "派单验收"
            assert renamed["text"] == "赛博监工验收项目 · 新开会话 · 派单验收"
            assert "exercise" not in json.dumps(named["messages"])
            notices = []
            path = server.thread_path(directory, "chat-A")
            server.deliver_thread(path, lambda title, text: notices.append((title, text)) or "sent")
            review = {"conversation_id": "chat-A", "approval_id": in_chat[1]["id"]}
            assert len(notices) == 1 and notices[0][0] == server.CODEX_REVIEW_TITLE and review["approval_id"] in notices[0][1]
            assert "test command" not in notices[0][1] and server.confirm_codex_receipt(notices[0][1], server.read_history(path))
            info = await call("chatops_review", **review)
            assert info["pending"] and info["job_id"] == owner["job_id"] and info["details"]["command"] == "test command"
            for invalid in ({"conversation_id": "chat-B"}, {"action": "acceptForSession"}, {"approval_id": in_chat[2]["id"]}):
                assert (await mcp.call_tool("chatops_review", review | invalid, raise_on_error=False)).is_error
            await call("chatops_review", **review, action="decline")
            assert not (await call("chatops_review", **review, action="accept"))["pending"]
            while not state["done"]:
                state = await call("chat_codex_events", **owner, after=cursor)
                cursor = state["cursor"]
                received.extend(state["events"])
            assert any(e["method"] == "turn/completed" for e in received)
            assert sound.call_count == 2
            assert (await mcp.call_tool("chat_codex_answer", answer, raise_on_error=False)).is_error
            history = server.read_history(server.thread_path(directory, "chat-A"))
            assert history[-1]["codex"]["done"] and len(history) == 4
            assert history[1]["id"] == in_chat[1]["id"] and history[1]["text"] == in_chat[1]["text"]
            assert history[1]["codex"]["reply"] == "已拒绝" and history[1]["codex"]["reviewed_by"] == "assistant"
            assert any(m["codex"].get("reply") == "您的回答：CSV" for m in history)
            assert not server.thread_path(directory, "chat-B").exists()
            assert "test command" not in json.dumps(history) and len(launches) == 1
            lost = dict(owner, job_id="job-B")
            await call("chatops_codex", **lost, cwd=str(directory), message="disconnect")
            cursor, events = 0, []
            while True:
                state = await call("chat_codex_events", **lost, after=cursor)
                cursor = state["cursor"]
                events.extend(state["events"])
                if state["done"]:
                    break
            assert any(e["method"] == "connection/error" for e in events)
            assert not any(e["method"] == "turn/completed" for e in events)
            assert len(launches) == 2
            scope = {"conversation_id": "checked", "job_id": "approved-error"}
            await call("chatops_codex", **scope, cwd=str(directory), message="approved-error",
                       reviewer="user", sandbox="workspace-write", approval_policy="untrusted")
            state = await call("chat_codex_events", **scope)
            while len(state["pending"]) < 3:
                state = await call("chat_codex_events", **scope, after=state["cursor"])
            path = server.thread_path(directory, "checked")
            notices.clear()
            server.deliver_thread(path, lambda title, text: notices.append((title, text)) or "sent")
            assert not notices
            manual_card = next(r for r in server.read_history(path) if "request_id" in r["codex"])
            assert (await mcp.call_tool("chatops_review", {"conversation_id": "checked", "approval_id": manual_card["id"],
                                                             "action": "accept"}, raise_on_error=False)).is_error
            for request in state["pending"]:
                await call("chat_codex_answer", **scope, thread_id="thread-A", turn_id="turn-A",
                           request_id=request["requestId"], action="acceptForSession")
            while not state["done"]:
                state = await call("chat_codex_events", **scope, after=state["cursor"])
            rows = (await call("chat_load_state", conversation_id="checked"))["messages"]
            approval = next(r for r in rows if "request_id" in r["codex"])
            assert approval["text"] == "允许执行这条命令？"
            request = approval["codex"]
            decisions = [r["codex"] for r in rows if "request_id" in r["codex"]]
            assert len(decisions) == 3 and all(d["acknowledged"] and d["reply"] == "本会话已允许" for d in decisions)
            assert "退出码 1" in request["execution"]
            assert not any("codex_request" in r for r in rows) and rows[-1]["codex"]["done"]
        async with Client(server.create_server(directory, host_config=directory / "config.json")) as restarted:
            receipt = (await restarted.call_tool("chatops_codex", dispatch)).structured_content
            assert receipt == {"job_id": owner["job_id"], "dispatched": False} and len(launches) == 3
            result = (await restarted.call_tool("chat_codex_events", owner)).structured_content
            assert result["done"] and any(e.get("text") == "Done." for e in result["events"])
            restored = (await restarted.call_tool("chat_load_state", {"conversation_id": "chat-A"})).structured_content
            assert all("_codex_result" not in row for row in restored["messages"])
            assert {row["codex"]["job_id"]: row["codex"]["outcome"] for row in restored["messages"] if row["codex"]["done"]} == {
                "job-A": "completed", "job-B": "disconnected",
            }
            scope = {"conversation_id": "native-feedback", "job_id": "live-job"}
            await restarted.call_tool("chatops_codex", scope | {"cwd": str(directory), "message": EXERCISE_PROMPT})
            state = (await restarted.call_tool("chat_codex_events", scope)).structured_content
            while not state["pending"]:
                state = (await restarted.call_tool("chat_codex_events", scope | {"after": state["cursor"]})).structured_content
            history = (await restarted.call_tool("chat_load_state", {"conversation_id": scope["conversation_id"]})).structured_content
            action = {"conversation_id": scope["conversation_id"], "message_id": history["messages"][0]["id"],
                      "sticker_id": "feedback-expand", "operation_id": "native-expand"}
            with patch.object(server, "scan_stickers", return_value={"feedback-approve": {}}):
                await restarted.call_tool("chat_react_msg", {key: action[key] for key in ["conversation_id", "message_id"]}
                                          | {"sticker_id": "feedback-approve"})
            vote_state = (await restarted.call_tool("chat_load_state", {"conversation_id": scope["conversation_id"],
                                                                        "include_votes": True})).structured_content
            assert not vote_state["pending_votes"], "a Codex preference was sent to the host assistant"
            assert (await restarted.call_tool("chat_codex_feedback", action | {"conversation_id": "wrong"}, raise_on_error=False)).is_error
            await restarted.call_tool("chat_codex_feedback", action)
            await restarted.call_tool("chat_codex_feedback", action)
            await restarted.call_tool("chat_codex_feedback", action | {"sticker_id": "feedback-pause", "operation_id": "native-pause"})
            while not state["done"]:
                state = (await restarted.call_tool("chat_codex_events", scope | {"after": state["cursor"]})).structured_content
            history = (await restarted.call_tool("chat_load_state", {"conversation_id": scope["conversation_id"]})).structured_content
            final = next(row for row in history["messages"] if row.get("codex", {}).get("done"))
            assert final["codex"]["outcome"] == "interrupted"
            assert history["closed_satellite_threads"] == []
            close = {"conversation_id": scope["conversation_id"], "close_thread_id": "thread-A", "limit": 0}
            assert (await restarted.call_tool("chatops_chat", close | {"conversation_id": "wrong"},
                                              raise_on_error=False)).is_error
            await restarted.call_tool("chatops_chat", close | {"bubbles": [{"text": "验收结束。"}]})
            silent = (await restarted.call_tool("chatops_chat", close)).structured_content
            assert "new_messages" not in silent
            history = (await restarted.call_tool("chat_load_state", {"conversation_id": scope["conversation_id"], "limit": 1})).structured_content
            assert history["closed_satellite_threads"] == ["thread-A"] and history["messages"][0]["text"] == "验收结束。"
            redo = action | {"message_id": final["id"], "sticker_id": "feedback-redo", "operation_id": "native-redo"}
            await restarted.call_tool("chat_codex_feedback", redo)
            resumed_scope = scope | {"job_id": "native-redo"}
            state = (await restarted.call_tool("chat_codex_events", resumed_scope)).structured_content
            while not state["done"]:
                state = (await restarted.call_tool("chat_codex_events", resumed_scope | {"after": state["cursor"]})).structured_content
            await restarted.call_tool("chat_codex_feedback", redo)
            assert state["thread_id"] == "thread-A" and state["turn_id"] == "turn-resumed" and len(launches) == 5
            history = (await restarted.call_tool("chat_load_state", {"conversation_id": scope["conversation_id"]})).structured_content
            assert history["closed_satellite_threads"] == []

            resumed = (await restarted.call_tool("chatops_codex", follow_up)).structured_content
            assert resumed["dispatched"] and resumed["job_id"] != owner["job_id"]
            duplicate = (await restarted.call_tool("chatops_codex", follow_up | {"job_id": resumed["job_id"]})).structured_content
            assert duplicate == {"job_id": resumed["job_id"], "dispatched": False}
            resumed_scope = owner | {"job_id": resumed["job_id"]}
            cursor, events = 0, []
            while True:
                state = (await restarted.call_tool("chat_codex_events", resumed_scope | {"after": cursor})).structured_content
                cursor = state["cursor"]
                events.extend(state["events"])
                if state["done"]:
                    break
            assert state["thread_id"] == "thread-A" and state["turn_id"] == "turn-resumed" and len(launches) == 6
            assert any(event.get("text") == "Follow-up received." for event in events)
            history = server.read_history(server.thread_path(directory, "chat-A"))
            resumed_start = server.codex_start_message(history, resumed["job_id"])
            assert resumed_start["text"] == "赛博监工验收项目 · 续聊会话 · 复核派单验收"
            assert resumed_start["codex"]["thread_name"] == "复核派单验收"
            state = (await restarted.call_tool("chat_load_state", {"conversation_id": "chat-A"})).structured_content
            assert state["satellite_threads"] == [["thread-A", "复核派单验收"]]
            print("PASS MCP dispatch resumes the same thread with a new job and rejects overlapping turns")
        print("PASS native steering, interruption, same-thread follow-up, idempotent feedback and chat scope")
        print("PASS native stdio events, blocking delivery, scoped approvals and answers, disconnect, restart and replay")

        data = directory / "recovery"
        path = server.thread_path(data, "source")
        path.parent.mkdir(parents=True)
        ref = {"job_id": "lost", "thread_id": "thread-A", "turn_id": "turn-A", "done": False}
        start = server.make_message("codex", "已交给 Codex", "", "", {}) | {"codex": ref}
        gate = server.make_message("codex", "Codex 正在等待您的授权。", "", "", {})
        gate["codex"] = {**ref, "request_id": 0}
        live = "1" * 32
        other = {**start, "id": "other", "_codex_owner": live, "codex": {**ref, "job_id": "live"}}
        server.write_history(path, [start, gate, other])
        from codex_diff import CodexDiffs, patch_files
        diffs = CodexDiffs(data)
        for row in (start, other):
            diffs.replace("source", row["id"], patch_files(turn_patch("recovered.py", ["kept"])))
        with server.exclusive_file(data / ".codex-owners" / live):
            async with Client(server.create_server(data)) as restored:
                state = (await restored.call_tool("chat_load_state", {"conversation_id": "source"})).structured_content
                rows = state["messages"]
                assert rows[1]["codex"]["reply"] and "codex_request" not in rows[1]
                assert [(r["codex"]["job_id"], r["codex"]["outcome"]) for r in rows if r["codex"]["done"]] == [("lost", "interrupted")]
                assert set(state["codex_diffs"]) == {other["id"], rows[-1]["id"]}
            server.recover_codex_receipts(data)
        sent = []
        server.deliver_thread(path, lambda title, text: sent.append((title, text)) or "sent")
        assert len(sent) == 1 and "本轮已中断" in sent[0][1] and "later-turn" not in sent[0][1]
        print("PASS restart closes the exact stale approval and returns its interruption once, preserving other live jobs")


async def verify_receipts(directory):
    from fastmcp import Client
    import codex_tasks
    import codex_app_server as native
    import server
    import target_delivery as sender

    config = directory / "config.json"
    wire = directory / "submissions.jsonl"
    owner, other = "dispatch-A", "dispatch-B"
    data = directory / "data"
    original_watch, original_popen = sender.watch, subprocess.Popen
    stopped = Event()

    def launch(argv, *args, **kwargs):
        if argv[1:] == ["app-server", "--listen", "stdio://"]:
            argv = [sys.executable, "-B", __file__, "--peer"]
        return original_popen(argv, *args, **kwargs)

    def received():
        return [json.loads(line) for line in wire.read_text(encoding="utf-8").splitlines()] if wire.exists() else []

    async def until(check):
        async with asyncio.timeout(8):
            while not check():
                await asyncio.sleep(.025)

    def status(conv, job):
        with server.exclusive_file(data / ".history.lock"):
            rows = server.read_history(server.thread_path(data, conv))
        return next((r["codex"].get("delivery") for r in rows if r.get("codex", {}).get("job_id") == job
                     and r["codex"]["done"]), None)

    with (patch.object(native.subprocess, "Popen", launch),
          patch.object(codex_tasks, "find_codex_exe", return_value=Path(sys.executable)),
          patch.object(server, "read_desktop_projects", return_value=[]),
          patch.dict(os.environ, ANTIGRAVITY_LS_ADDRESS="127.0.0.1:1", ANTIGRAVITY_CSRF_TOKEN="test-only"),
          patch.object(sender, "agentapi_command", return_value=[sys.executable, "-B", __file__, "--accept", str(wire)]),
          patch.object(sender, "watch", side_effect=lambda *a, **kw: original_watch(*a, **kw, stop_event=stopped))):
        async with Client(server.create_server(data, host_config=config)) as mcp:
            def dispatch(conv, job, prompt):
                return mcp.call_tool("chatops_codex", dict(conversation_id=conv, job_id=job,
                                                              cwd=str(directory), message=prompt))
            first = await dispatch(owner, "complete-A", "completed")
            assert "插件设置" in first.content[0].text
            await until(lambda: status(owner, "complete-A") == "queued")
            assert not received()
            task = asyncio.create_task(asyncio.to_thread(sender.run_sender, data, server.deliver_thread, config,
                                                         lambda: server.sender_setting(config), directory / "conversations",
                                                         server.run_conversation_request, server.purge_missing_conversation))
            try:
                await until(lambda: sender.sender_online(data))
                await mcp.call_tool("chat_sender_settings", {"enabled": True})
                await until(lambda: status(owner, "complete-A") == "sent")
                await dispatch(owner, "complete-A", "completed")
                await asyncio.gather(dispatch(other, "fail-B", "failed"), dispatch(owner, "stop-A", "interrupted"),
                                     dispatch(other, "lost-B", "disconnect"), dispatch(owner, "uncertain-A", "completed"))
                await until(lambda: status(other, "fail-B") == status(owner, "stop-A") == status(other, "lost-B") == "sent")
                await until(lambda: status(owner, "uncertain-A") == "unconfirmed")
                for conv, expected in [(owner, {"complete-A": "completed", "stop-A": "interrupted", "uncertain-A": "completed"}),
                                       (other, {"fail-B": "failed", "lost-B": "disconnected"})]:
                    state = (await mcp.call_tool("chat_load_state", {"conversation_id": conv})).structured_content
                    rows = state["messages"]
                    assert all("_codex_result" not in row for row in rows)
                    assert all("outcome" not in row["codex"] for row in rows if not row["codex"]["done"])
                    assert {row["codex"]["job_id"]: row["codex"]["outcome"] for row in rows if row["codex"]["done"]} == expected
                    if conv == owner:
                        assert state["satellite_threads"] == [["thread-A", "迟到的真实会话名"]]
                        assert all(row["codex"]["thread_name"] == "迟到的真实会话名"
                                   for row in rows if row["codex"]["job_id"] in {"complete-A", "uncertain-A"}
                                   and not row["codex"]["done"])
                details = (await mcp.call_tool("chat_codex_events", {"conversation_id": other, "job_id": "fail-B"})).structured_content
                assert any(e.get("reason") == "fixture failure reason" for e in details["events"])
                submitted = received()
                assert len(submitted) == 5
                for command, title, _, body in submitted:
                    assert command == "send-message" and title == "--title=" + server.CODEX_RECEIPT_TITLE
                    assert "unrelated-content" not in body and "thread-A" in body and "turn-A" in body
                (target, body), = [(target, body) for _, _, target, body in submitted if "complete-A]" in body]
                assert target == owner and "result begins" in body and "result ends" in body and "中段省略" in body
                assert "退出码为 7" in body and len(body) < 1700
                assert any(target == other and "fixture failure reason" in b for _, _, target, b in submitted)
                assert any(target == other and "未能确认" in b for _, _, target, b in submitted)
                assert any(target == owner and "已中断" in b for _, _, target, b in submitted)
                response = await mcp.call_tool("chatops_chat", {"conversation_id": owner, "user_message": body,
                                               "bubbles": [{"text": "已验收"}]})
                assert not response.structured_content.get("user_message_ids")
                history = (await mcp.call_tool("chat_load_state", {"conversation_id": owner})).structured_content
                assert not any(r["sender"] == "user" for r in history["messages"])
                uncertain = next(b for _, _, _, b in submitted if "uncertain-A]" in b)
                await mcp.call_tool("chatops_chat", {"conversation_id": owner, "user_message": uncertain})
                assert status(owner, "uncertain-A") == "sent"
            finally:
                stopped.set()
                await task
        async with Client(server.create_server(data, host_config=config)) as restarted:
            await restarted.call_tool("chatops_codex", dict(conversation_id=owner, job_id="complete-A",
                                                              cwd=str(directory), message="completed"))
        for path in (data / "threads").glob("*.json"):
            server.deliver_thread(path, lambda *_: (_ for _ in ()).throw(AssertionError("receipt replayed")))
        assert len(received()) == 5
        print("PASS closed-panel receipt delivery, original recipient, terminal outcomes, offline backlog, echo and replay")


async def verify_diffs(directory):
    from fastmcp import Client
    import codex_tasks
    import codex_app_server as native
    import server
    from codex_diff import CodexDiffs, patch_files

    data = directory / "diff-chat"
    owner = "chat-edits"
    def client():
        return Client(server.create_server(data, host_config=directory / "config.json"))
    original_popen = subprocess.Popen

    def launch(argv, *args, **kwargs):
        assert argv[1:] == ["app-server", "--listen", "stdio://"]
        return original_popen([sys.executable, "-B", __file__, "--peer"], *args, **kwargs)

    with (patch.object(native.subprocess, "Popen", launch),
          patch.object(codex_tasks, "find_codex_exe", return_value=Path(sys.executable)),
          patch.object(server, "read_desktop_projects", return_value=[])):
        async with client() as mcp:
            async def call(name, **params):
                return (await mcp.call_tool(name, {"conversation_id": owner, **params})).structured_content

            async def wait_for(job_id, done):
                cursor = 0
                while True:
                    event = await call("chat_codex_events", job_id=job_id, after=cursor)
                    assert "private-patch-line" not in json.dumps(event)
                    if (done and event["done"]) or (not done and event["pending"]):
                        return
                    cursor = event["cursor"]

            for name in ("diff-keep", "diff-revert"):
                await call("chatops_codex", job_id=name, cwd=str(directory), message=name)
            await asyncio.gather(wait_for("diff-keep", False), wait_for("diff-revert", False))
            state = await call("chat_load_state")
            first, second = [r["id"] for r in state["messages"] if "request_id" not in r["codex"]]
            assert state["messages"][0]["text"] == f"{directory.name} · 新开会话"
            cards = state["codex_diffs"]
            assert set(cards) == {first, second} and state["diff_cursor"] == 2
            assert [(cards[id]["added"], cards[id]["files"][0]["path"]) for id in (first, second)] == [
                (1, "diff-keep.py"), (1, "diff-revert.py")]
            assert "private-patch-line" not in json.dumps(state)
            read = dict(message_id=first, revision=cards[first]["revision"], file="diff-keep.py")
            assert "+private-patch-line" in (await call("chat_codex_diff", **read))["text"]
            denied = await mcp.call_tool("chat_codex_diff", dict(read, conversation_id="chat-other"), raise_on_error=False)
            assert denied.is_error
            assert not (await call("chat_load_state", diff_after=state["diff_cursor"]))["codex_diffs"]
            chat = await call("chatops_chat", bubbles=[{"text": str(i)} for i in range(85)])
            assert "codex_diffs" not in chat and "private-patch-line" not in json.dumps(chat)
            for name in ("diff-keep", "diff-revert"):
                gate = next(r["id"] for r in state["messages"] if r["codex"]["job_id"] == name and "codex_request" in r)
                info = await call("chatops_review", approval_id=gate)
                assert info["job_id"] == name and info["details"]["availableDecisions"] == ["accept"]
                await call("chatops_review", approval_id=gate, action="accept")
                await wait_for(name, True)
            changed = await call("chat_load_state", diff_after=state["diff_cursor"])
            assert first not in {r["id"] for r in changed["messages"]}
            finished = {r["codex"]["job_id"]: r["id"] for r in changed["messages"] if r.get("codex", {}).get("done")}
            keep, revert = finished["diff-keep"], finished["diff-revert"]
            cards = changed["codex_diffs"]
            assert set(cards) == {keep, revert}
            assert (cards[keep]["count"], cards[keep]["added"], cards[keep]["removed"]) == (2, 4, 0)
            assert cards[revert]["count"] == 0 and changed["diff_cursor"] == 6
            old = await mcp.call_tool("chat_codex_diff", dict(read, conversation_id=owner), raise_on_error=False)
            assert old.is_error
            assert (await call("chat_codex_diff", **(read | {"message_id": keep})))["changed"]
            assert "private-patch-line" not in server.thread_path(data, owner).read_text(encoding="utf-8")
            cursor = changed["diff_cursor"]
            for outcome, action in (("failed", "accept"), ("interrupted", "cancel")):
                job = "diff-" + outcome
                await call("chatops_codex", job_id=job, cwd=str(directory), message=job)
                await wait_for(job, False)
                pending = (await call("chat_load_state"))["messages"]
                card = next(r for r in pending if r.get("codex", {}).get("job_id") == job and "codex_request" in r)
                await call("chat_codex_answer", job_id=job, turn_id="turn-A", thread_id="thread-A",
                           request_id="patch-gate", action=action)
                stale = await call("chatops_review", approval_id=card["id"], action="accept")
                assert not stale["pending"] and stale["reply"] == ("已同意" if action == "accept" else "已取消")
                await wait_for(job, True)
                state = await call("chat_load_state", diff_after=cursor)
                rows = [r for r in state["messages"] if r.get("codex", {}).get("job_id") == job]
                assert rows[-1]["codex"]["outcome"] == outcome
                assert rows[-2]["codex"]["reply"] == ("已取消" if action == "cancel" else "已同意")
                assert set(state["codex_diffs"]) == {rows[-1]["id"]}
                assert state["codex_diffs"][rows[-1]["id"]]["count"] == 2
                cursor = state["diff_cursor"]
        async with client() as restarted:
            args = dict(read, conversation_id=owner, message_id=keep, revision=cards[keep]["revision"])
            restored = (await restarted.call_tool("chat_codex_diff", args)).structured_content
            assert restored["text"].endswith("+<script>\n")
            await restarted.call_tool("chat_clear_history", {"conversation_id": owner})
            assert (await restarted.call_tool("chat_codex_diff", args, raise_on_error=False)).is_error

            legacy = "legacy-diff"
            ref = {"job_id": "legacy-job", "thread_id": "thread-old", "turn_id": "turn-old"}
            start = server.make_message("codex", "已交给 Codex：旧任务", "", "", {}) | {
                "codex": {**ref, "done": False},
            }
            finish = server.make_message("codex", "Codex 已完成本轮任务。", "", "", {}) | {
                "codex": {**ref, "done": True},
            }
            server.write_history(server.thread_path(data, legacy), [start, finish])
            diffs = CodexDiffs(data)
            diffs.replace(legacy, start["id"], patch_files(turn_patch("legacy.py", ["legacy patch"])))
            _, old_revision = diffs.updates(legacy, {start["id"]}, None)
            params = {"conversation_id": legacy, "include_threads": False}
            older = (await restarted.call_tool("chat_load_state", params | {"before_id": finish["id"]})).structured_content
            assert [row["id"] for row in older["messages"]] == [start["id"]] and not older["codex_diffs"]
            current = (await restarted.call_tool("chat_load_state", params | {"diff_after": old_revision})).structured_content
            assert set(current["codex_diffs"]) == {finish["id"]} and current["diff_cursor"] > old_revision
            snapshot = (await restarted.call_tool("chat_load_state", params)).structured_content
            assert snapshot["diff_cursor"] == current["diff_cursor"] and snapshot["codex_diffs"] == current["codex_diffs"]
            args = {"conversation_id": legacy, "message_id": finish["id"],
                    "revision": current["diff_cursor"], "file": "legacy.py"}
            assert "+legacy patch" in (await restarted.call_tool("chat_codex_diff", args)).structured_content["text"]
            assert (await restarted.call_tool("chat_codex_diff", args | {"message_id": start["id"]},
                                              raise_on_error=False)).is_error

    special = ('diff --git "a/\\346\\226\\207 x" "b/\\346\\226\\207 x"\n'
               '--- "a/\\346\\226\\207 x"\n+++ "b/\\346\\226\\207 x"\n@@ -1 +1 @@\n--- a/source\n+++ b/source\n'
               'diff --git a/old name b/new name\nsimilarity index 100%\nrename from old name\nrename to new name\n'
               'diff --git a/empty b/empty\ndeleted file mode 100644\n'
               'diff --git a/bin.img b/bin.img\nBinary files a/bin.img and b/bin.img differ\n')
    got = list(patch_files(special))
    assert got[0][:6] == ("文 x", "", "modify", False, 1, 1)
    assert got[1][:3] == ("new name", "old name", "rename") and got[2][2] == "delete" and got[3][3]
    store = CodexDiffs(directory)
    source = ["😀" * 17500, *[str(i) for i in range(260)]]
    files = list(patch_files(turn_patch("long", source) + "".join(turn_patch(str(i), ["x"]) for i in range(55))))
    store.replace(owner, "sample", files)
    cards, rev = store.updates(owner, {"sample"}, None)
    assert cards["sample"]["count"] == 56 and len(cards["sample"]["files"]) == 4
    assert len(store.read(owner, "sample", rev, None, 4)["files"]) == 48
    offset, chunks = 0, []
    while offset is not None:
        page = store.read(owner, "sample", rev, "long", offset)
        chunks.append(page["text"])
        offset = page["next"]
    assert len(chunks) > 3 and "".join(chunks) == files[0][-1]
    print("PASS live turn diff, concurrent tasks, net counts, empty revert, paging, ownership, restart and clear")


def verify_rollout(directory):
    script = Path(__file__).resolve().parents[1] / "skills/codex-overseer/scripts/parse_codex_session.py"
    path = directory / "rollout.jsonl"

    def line(record_type, **payload):
        return json.dumps({"type": record_type, "payload": payload}, ensure_ascii=False).encode("utf-8") + b"\n"

    before = line("session_meta", id="test", cwd=str(directory))
    question = line("response_item", type="function_call", name="request_user_input_async",
                    arguments={"questions": [{"title": "哪个项目？"}]})
    late = line("response_item", type="message", role="assistant", content="next reply")
    path.write_bytes(before + question + late.rstrip(b"\n"))
    offset = len(before + question)
    meta = directory / "spawn.json"
    meta.write_text(json.dumps({"thread_id": "test", "rollout_path": str(path), "before_bytes": len(before)}),
                    encoding="utf-8")
    command = [sys.executable, "-B", str(script), "watch", "--from-meta", str(meta), "--timeout", "2"]
    first = subprocess.check_output(command, encoding="utf-8", timeout=5)
    assert f"NEXT BYTES: {offset}\n" in first and "哪个项目？" in first and "next reply" not in first

    with path.open("ab") as stream:
        stream.write(b"\n" + line("event_msg", type="task_complete"))
    second = subprocess.check_output(command + ["--since-bytes", str(offset), "--until", "complete", "--every-turn"],
                                     encoding="utf-8", timeout=5)
    assert f"NEXT BYTES: {path.stat().st_size}\n" in second and "next reply" in second and "哪个项目？" not in second
    audit = subprocess.check_output([sys.executable, "-B", str(script), "inspect", str(path), "--tools"],
                                    encoding="utf-8", timeout=5)
    assert "哪个项目？" in audit and "next reply" in audit
    print("PASS rollout watch and inspect share the cursor across an unfinished JSONL record")


if __name__ == "__main__":
    if "--peer" in sys.argv:
        protocol_peer()
    elif "--accept" in sys.argv:
        path = Path(sys.argv[2])
        with path.open("a", encoding="utf-8") as output:
            output.write(json.dumps(sys.argv[3:], ensure_ascii=False) + "\n")
        if "uncertain-A]" in sys.argv[-1]:
            sys.exit(1)  # Receiver recorded the input, but the caller lost its acknowledgement.
    else:
        os.environ.pop("ANTIGRAVITY_LS_ADDRESS", None)
        os.environ.pop("ANTIGRAVITY_CSRF_TOKEN", None)
        with TemporaryDirectory(prefix="chatops-events-") as temp, patch("codex_tasks.play_request_sound") as sound:
            verify_rollout(Path(temp))
            asyncio.run(asyncio.wait_for(verify(Path(temp), sound), 15))
            asyncio.run(asyncio.wait_for(verify_receipts(Path(temp)), 30))
            asyncio.run(asyncio.wait_for(verify_diffs(Path(temp)), 30))
