"""Exercise the real delivery handlers with temporary conversation files."""

import asyncio
import base64
import json
import os
import sqlite3
import struct
import zlib
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch


async def verify(call):
    conversation = "queue-smoke"
    first_text = "> 搭档：引用第一行\n> 引用第二行\n\n消息第一行\n消息第二行"
    first_wire = first_text + "\n\n[表情包: demo - 测试贴纸]"
    second_text = "带附件\n\n附件：notes.txt（12 B）\n内容片段：\n行一\n行二"
    first_args = dict(conversation_id=conversation, message_id="send-first", text=first_text, sticker_id="demo")
    second_args = dict(conversation_id=conversation, message_id="send-second", text=second_text)

    first, retry = await asyncio.gather(
        call("chat_record_user_msg", **first_args),
        call("chat_record_user_msg", **first_args),
    )
    assert first == retry and first["id"] == "send-first"
    await call("chatops_chat", conversation_id=conversation, bubbles=[{"text": "间隔回复"}])
    second = await call("chat_record_user_msg", **second_args)
    await call("chatops_chat", conversation_id=conversation, bubbles=[{"text": "后续回复"}])
    last = await call("chat_record_user_msg", conversation_id=conversation, message_id="send-last", text="更新的一条")
    assert last["id"] == "send-last"

    cases = [
        (first_wire.replace("\n", "\r\n"), [first["id"]]),
        (second_text, [second["id"]]),
        (first_wire + "\n\n" + second_text, [first["id"], second["id"]]),
        (first_wire + "\n" + second_text, [first["id"], second["id"]]),
    ]
    for delivery, expected in cases:
        state = await call(
            "chatops_chat", conversation_id=conversation, user_message=delivery,
            bubbles=[{"text": "确认回声"}],
        )
        assert state["user_message_ids"] == expected, state
        assert [row["id"] for row in state["messages"]] == expected and "stickers" not in state

    # Explicit new sends may have the exact same text. They remain separate rows.
    third = await call("chat_record_user_msg", **(second_args | {"message_id": "send-again"}))
    assert third["id"] != second["id"]
    state = await call("chat_load_state", conversation_id=conversation, limit=1)
    assert state["has_older"] and state["messages"] == [
        {key: value for key, value in third.items() if key != "conversation_id"}
    ]
    older = await call("chat_load_state", conversation_id=conversation, before_id=third["id"])
    assert [row["id"] for row in older["messages"] if row["sender"] == "user"] == [
        first["id"], second["id"], last["id"],
    ]
    other = await call("chatops_chat", conversation_id="other", user_message=second_text)
    assert other["messages"][0]["id"] != second["id"]
    print("PASS concurrent record retry, delayed and combined echoes, explicit repeats, older pages, and isolation")
    await verify_reaction_delivery(call)


async def verify_image_attachments(call, data_dir):
    from fastmcp.exceptions import ToolError
    from server import ATTACHMENT_CHUNK_BYTES, MAX_IMAGE_BYTES, read_history, thread_path, user_submission

    tiny_png = base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aW8cAAAAASUVORK5CYII="
    )
    comment = b"tEXtComment\0" + b"a" * ATTACHMENT_CHUNK_BYTES
    png = tiny_png[:-12] + struct.pack(">I", len(comment) - 4) + comment + struct.pack(">I", zlib.crc32(comment)) + tiny_png[-12:]
    scope = {"conversation_id": "image-smoke"}
    upload = {
        "id": "fixture-image", "name": "../../截图.png", "mimeType": "image/png",
        "include_path": True, "data": base64.b64encode(png).decode(),
    }
    args = dict(scope, message_id="image-message", images=[upload])
    recorded = await call("chat_record_user_msg", **args)
    attachment, = recorded["attachments"]
    path = data_dir.resolve() / "attachments" / "fixture-image.png"
    assert Path(attachment["path"]) == path and path.read_bytes() == png
    assert await call("chat_record_user_msg", **args) == recorded
    history = (await call("chat_load_state", **scope))["messages"]
    assert history[0]["attachments"] == [attachment] and upload["data"] not in thread_path(data_dir, "image-smoke").read_text("utf-8")

    first = await call("chat_get_attachment", attachment_id=attachment["id"])
    assert first["next_offset"] == ATTACHMENT_CHUNK_BYTES
    last = await call("chat_get_attachment", attachment_id=attachment["id"], offset=first["next_offset"])
    assert last["next_offset"] is None and base64.b64decode(first["data"] + last["data"]) == png
    text, _ = user_submission(history[0], history)
    assert text == f"附件：../../截图.png\n本地图片路径：{path}"
    confirmed = await call("chatops_chat", **scope, user_message=text)
    assert confirmed["user_message_ids"] == [recorded["id"]]
    assert len(read_history(thread_path(data_dir, "image-smoke"))) == 1

    unbound = await call("chat_record_user_msg", images=[dict(upload, id="unbound-image")])
    text, _ = user_submission(unbound, [])
    echo = await call("chatops_chat", conversation_id="bound-after-send", user_message=text)
    assert echo["messages"][0]["attachments"] == unbound["attachments"]

    invalid = (
        ("chat_record_user_msg", dict(scope, images=[dict(upload, id="../outside")])),
        ("chat_record_user_msg", dict(scope, images=[dict(upload, mimeType="image/jpeg")])),
        ("chat_record_user_msg", dict(scope, images=[dict(upload, data="A" * ((MAX_IMAGE_BYTES + 2) // 3 * 4 + 4))])),
        ("chat_get_attachment", {"attachment_id": "../fixture-image.png"}),
    )
    for name, arguments in invalid:
        try:
            await call(name, **arguments)
        except ToolError:
            pass
        else:
            raise AssertionError(f"Invalid attachment input accepted by {name}")
    assert sorted(item.name for item in path.parent.iterdir()) == ["fixture-image.png", "unbound-image.png"]
    print("PASS original attachment bytes, safe paths, bounded inputs, reading chunks, and history echoes")


async def verify_reaction_delivery(call):
    scope = {"conversation_id": "reaction-batch"}
    reply = await call("chatops_chat", **scope, bubbles=[{"text": "原消息"}, {"text": "撤销的消息"}])
    target, undone = reply["new_messages"]
    reaction = {"message_id": target["id"], "sticker_id": "demo"}
    await call("chat_react_msg", **scope, **reaction)
    for _ in range(2):
        await call("chat_react_msg", **scope, message_id=undone["id"], sticker_id="demo")

    await call("chat_record_user_msg", **scope, text="第一条\n\n第二条", message_id="literal")
    messages = [
        {"text": "第一条", "message_id": "batched-first", "sticker_id": ""},
        {"text": "第二条", "message_id": "batched-second", "sticker_id": ""},
    ]
    recorded = await call("chat_record_user_msg", **scope, messages=messages)
    first, second = recorded["messages"]
    assert recorded == await call("chat_record_user_msg", **scope, messages=messages)
    feedback, = recorded["pending_reactions"]
    assert feedback["message"]["text"] == "原消息"
    reaction_id = feedback["reactions"][0]["id"]
    assert feedback["reactions"][0]["sticker_id"] == "demo"
    wire = (
        "第一条\n\n第二条\n\n[贴表情回应 batched-second]\n"
        "- 在「搭档：原消息」上贴了 「测试贴纸」（demo）\n[/贴表情回应]"
    )
    echo = await call("chatops_chat", **scope, user_message=wire)
    assert echo["user_message_ids"] == [first["id"], second["id"]]
    assert [row["text"] for row in echo["messages"]] == ["第一条", "第二条"]

    await call("chat_ack_reactions", conversation_id="other", reaction_ids=[reaction_id])
    assert (await call("chat_record_user_msg", **scope, messages=messages))["pending_reactions"] == [feedback]
    await call("chat_react_msg", **scope, **reaction)
    await call("chat_react_msg", **scope, **reaction)
    await call("chat_ack_reactions", **scope, reaction_ids=[reaction_id])
    retry = await call("chat_record_user_msg", **scope, messages=messages)
    current_id = retry["pending_reactions"][0]["reactions"][0]["id"]
    assert current_id != reaction_id
    for _ in range(2):
        await call("chat_ack_reactions", **scope, reaction_ids=[current_id])
    assert "pending_reactions" not in await call("chat_record_user_msg", **scope, messages=messages)
    history = (await call("chat_load_state", **scope))["messages"]
    assert history[0]["reactions"] == [{"sticker_id": "demo", "count": 1}]
    assert [row["id"] for row in history if row["sender"] == "user"] == ["literal", first["id"], second["id"]]

    try:
        await call("chat_record_user_msg", **scope, messages=[
            {"text": "不应只写一半", "message_id": "partial", "sticker_id": ""},
            {"text": "", "message_id": "bad-sticker", "sticker_id": "unknown"},
        ])
    except Exception as error:
        assert "表情不存在" in str(error)
    else:
        raise AssertionError("invalid batch was accepted")
    assert (await call("chat_load_state", **scope))["messages"] == history
    print("PASS atomic batch writes, combined annotated echo, reaction undo, stale acknowledgement, and isolation")


async def verify_assistant_reaction(call):
    scope = {"conversation_id": "assistant-stickers"}
    current = dict(user_message="辛苦了", reaction={"sticker_id": "demo"}, limit=0)
    first, retry = await asyncio.gather(*(call("chatops_chat", **scope, **current) for _ in range(2)))
    target, = first["user_message_ids"]
    attached = {"message_id": target, "sticker_id": "demo"}
    assistant_badge = {"sticker_id": "demo", "count": 1, "assistant": True}
    assert first == retry
    assert first["reacted_message"] == {"message_id": target, "reactions": [assistant_badge]}
    assert not first["messages"] and not first["new_messages"] and "stickers" not in first
    for active, count in [(True, 2), (True, 2), (False, 1), (False, 1)]:
        badges = (await call("chat_react_msg", **scope, **attached, active=active))["reactions"]
        assert badges == [assistant_badge | {"count": count}]

    second = await call("chat_record_user_msg", **scope, text="辛苦了", message_id="another-thanks")
    assert "pending_reactions" not in second
    state = await call("chatops_chat", **scope, reaction=attached, bubbles=[{"text": "这次另有补充"}])
    assert [m["id"] for m in state["messages"]] == [target] and "stickers" not in state
    history = (await call("chat_load_state", **scope))["messages"]
    assert [m["id"] for m in history] == [target, second["id"], state["new_messages"][0]["id"]]
    assert history[0]["reactions"] == [assistant_badge] and not history[1].get("reactions")
    for conv, reaction, expected in [
        ("another-thread", attached, "找不到该消息"),
        (scope["conversation_id"], {"sticker_id": "missing-sticker"}, "找不到这个表情"),
    ]:
        try:
            await call("chatops_chat", conversation_id=conv, user_message="不可写入的回声", reaction=reaction)
        except Exception as error:
            assert expected in str(error)
        else:
            raise AssertionError("invalid reaction accepted")
    assert not (await call("chat_load_state", conversation_id="another-thread"))["messages"]
    assert (await call("chat_load_state", **scope))["messages"] == history
    print("PASS assistant reaction-only reply, exact target, retry, shared badge, independent undo and rollback")


def fixture_stickers():
    from server import FEEDBACK_REQUESTS, FEEDBACK_VOTES
    return {"demo": {"id": "demo", "description": "测试贴纸", "collection": "测试"},
            **{key: {"id": key, "description": key, "collection": "反馈"} for key in FEEDBACK_REQUESTS | FEEDBACK_VOTES}}


async def verify_feedback(call, data_dir):
    import server
    scope = {"conversation_id": "feedback-test"}
    state = await call("chatops_chat", **scope, user_message="原来的问题", bubbles=[{"text": "原来的答案"}])
    target = state["new_messages"][0]["id"]
    await call("chatops_chat", **scope, user_message="另一个问题", bubbles=[{"text": "另一条回答"}])
    for action in server.FEEDBACK_VOTES:
        result = await call("chat_react_msg", **scope, message_id=target, sticker_id=action)
        assert result["reactions"] == [{"sticker_id": action, "count": 1}]
    state = await call("chat_load_state", **scope, include_votes=True)
    vote, = state["pending_votes"]
    assert vote["message"]["id"] == target and vote["reactions"][0]["instruction"] == server.FEEDBACK_VOTES["feedback-dislike"]
    assert len([s for s in state["stickers"] if s.get("feedback")]) == 8
    await call("chat_profile", name="夜航")
    row = await call("chat_record_user_msg", **scope, message_id="next-feedback", text="下一条")
    history = server.read_history(server.thread_path(data_dir, scope["conversation_id"]))
    text, ids = server.user_submission(row, history, profile_path=data_dir / "profile.json")
    assert ids == {vote["reactions"][0]["id"]} and server.FEEDBACK_VOTES["feedback-dislike"] in text
    assert "夜航：原来的答案" in text
    redo = {"message_id": target, "sticker_id": "feedback-redo"}
    args = {**scope, "message_id": "redo-feedback", "feedback": redo}
    saved = await call("chat_record_user_msg", **args)
    assert "您：原来的问题" in saved["text"] and "夜航：原来的答案" in saved["text"] and "另一个问题" not in saved["text"]
    await call("chat_profile", name="晨星")
    retry = await call("chat_record_user_msg", **args)
    assert (retry["id"], retry["text"]) == (saved["id"], saved["text"])
    echo = await call("chatops_chat", **scope, user_message=saved["text"], bubbles=[{"text": "重新生成的答复"}])
    assert echo["user_message_ids"] == [saved["id"]]
    try:
        await call("chat_record_user_msg", **(args | {"conversation_id": "another"}))
    except Exception as error:
        assert "原消息" in str(error)
    else:
        raise AssertionError("cross-conversation feedback accepted")
    await call("chat_react_msg", **scope, message_id=target, sticker_id="feedback-dislike")
    assert not (await call("chat_load_state", **scope, include_votes=True))["pending_votes"]
    print("PASS scoped votes, undo, native context snapshot, grounded regeneration and echo deduplication")


async def verify_targeted_send(call, data_dir):
    import server
    from target_delivery import exclusive_file

    scope = {"conversation_id": "selected-B"}
    message = dict(**scope, message_id="target-first", text="旧版也测一下", sticker_id="demo", dispatch=True)
    await call("chat_profile", name="夜航")
    await call("chatops_chat", conversation_id="owner-A", bubbles=[{"text": "A"}])
    opened = await call("chatops_chat", **scope, bubbles=[{"text": "B 的问题"}])
    sender_lock = data_dir / ".sender.lock"
    path = server.thread_path(data_dir, scope["conversation_id"])
    config = data_dir / "host-config.json"
    initial_config = {"sidecars": {"another/plugin": {"enabled": True},
                                   server.SENDER_SIDECAR: {"projectId": "keep", "schemaVersion": 1}},
                      "other": {"preserve": True}}
    server.atomic_write(config, json.dumps(initial_config).encode("utf-8"))
    assert (await call("chat_sender_settings")) == {"enabled": False, "online": False}
    assert not (await call("chat_load_state", **scope))["target_sender_online"]
    try:
        await call("chat_record_user_msg", **message)
    except Exception as error:
        assert "跨会话发送" in str(error)
    else:
        raise AssertionError("sending without the sidecar was accepted")
    target = opened["new_messages"][0]
    await call("chat_react_msg", **scope, message_id=target["id"], sticker_id="demo")
    sent = []
    original_write = server.atomic_write
    def concurrent_edit(path, data, *, expected):
        if path == config and "concurrent" not in server.read_json(config):
            updated = server.read_json(config) | {"concurrent": "preserve too"}
            original_write(config, json.dumps(updated).encode("utf-8"))
        return original_write(path, data, expected=expected)
    with patch.object(server, "atomic_write", concurrent_edit):
        assert (await call("chat_sender_settings", enabled=True)) == {"enabled": True, "online": False}
    expected_config = json.loads(json.dumps(initial_config))
    expected_config["concurrent"] = "preserve too"
    expected_config["sidecars"][server.SENDER_SIDECAR]["enabled"] = True
    assert server.read_json(config) == expected_config
    with exclusive_file(sender_lock, blocking=False):
        assert (await call("chat_load_state", **scope))["target_sender_online"]
        first, retry = await asyncio.gather(*(call("chat_record_user_msg", **message) for _ in range(2)))
        assert first == retry and first["delivery"] == "queued"
        def send_user(title, text):
            assert title == server.USER_DELIVERY_TITLE
            sent.append(text)
            return "sent"
        server.deliver_thread(path, send_user)
        server.deliver_thread(path, lambda *_: (_ for _ in ()).throw(AssertionError("duplicate dispatch")))
        assert len(sent) == 1 and sent[0].startswith("旧版也测一下\n[表情包: demo - 测试贴纸]")
        assert "[贴表情回应 target-first]" in sent[0]
        assert "夜航：B 的问题" in sent[0]
        receipt = await call("chat_record_user_msg", **message)
        assert receipt["delivery"] == "sent" and "pending_reactions" not in receipt
        try:
            await call("chat_recall_message", **scope, message_id="target-first")
        except Exception as exc:
            assert "已离开投递队列" in str(exc), exc
        else:
            raise AssertionError("a stale cancellation rewound a delivered message")
        echoed = await call("chatops_chat", **scope, user_message=sent[0], bubbles=[{"text": "B 测完了"}])
        assert echoed["user_message_ids"] == ["target-first"]
        assert [m["text"] for m in echoed["messages"]] == [message["text"]]
        history = (await call("chat_load_state", **scope))["messages"]
        assert [m["text"] for m in history] == ["B 的问题", message["text"], "B 测完了"]

        import target_delivery as sender

        plan = {"name": "plan", "type": "SLASH_COMMAND_TYPE_SYSTEM", "modelFacingText": "Plan before acting."}
        skill = {"name": "meme-stickers", "type": "SLASH_COMMAND_TYPE_SKILL", "definitionPath": "skills/meme-stickers/SKILL.md"}
        cid = scope["conversation_id"]
        command = dict(**scope, text="> 引用\n\n/plan /meme-stickers 这个呢", message_id="slash", dispatch=True)
        assert (await call("chat_record_user_msg", **command))["delivery"] == "queued"
        with (patch.object(sender, "host_call", side_effect=[
                  {"metadata": {"workspaceUris": ["file:///workspace"]}},
                  {"commands": [{"info": plan}, {"info": skill}]},
                  {},
              ]) as rpc, patch.object(sender.subprocess, "run") as cli):
            server.deliver_thread(path, lambda title, text: sender.send_to_agent([], cid, title, text))
            assert rpc.call_args_list[1].args == ("GetSlashCommands", {"cascadeId": cid, "workspaceUris": ["file:///workspace"]})
            assert rpc.call_args.args == ("SendUserCascadeMessage", {"cascadeId": cid, "items": [
                {"text": "> 引用\n\n"}, {"item": {"slashCommand": {"info": plan}}}, {"text": " "},
                {"item": {"slashCommand": {"info": skill}}}, {"text": " 这个呢"},
            ]})
            cli.assert_not_called()
        assert (await call("chat_record_user_msg", **command))["delivery"] == "sent"
        with (patch.object(sender, "slash_commands", return_value=[{"info": plan}]),
              patch.object(sender, "host_call", side_effect=TimeoutError) as rpc,
              patch.object(sender.subprocess, "run") as cli):
            assert sender.send_to_agent([], cid, sender.USER_DELIVERY_TITLE, "/plan") == "unconfirmed"
            cli.assert_not_called()
            cli.return_value.returncode = 0
            assert sender.send_to_agent([], cid, sender.USER_DELIVERY_TITLE, "/unknown 原样交付") == "sent"
            assert cli.call_args.args[0][-1] == "/unknown 原样交付"
            assert rpc.call_count == 1

        await call("chat_record_user_msg", **(message | {"message_id": "not-confirmed"}))
        def interrupted(*_):
            raise InterruptedError("simulated shutdown after claim")
        try:
            server.deliver_thread(path, interrupted)
        except InterruptedError:
            pass
        server.deliver_thread(path, lambda *_: (_ for _ in ()).throw(AssertionError("uncertain send was replayed")))
        assert (await call("chat_load_state", **scope))["messages"][-1]["delivery"] == "unconfirmed"
        await call("chat_record_user_msg", **(message | {"message_id": "cancel-offline"}))
        assert (await call("chat_sender_settings", enabled=False)) == {"enabled": False, "online": False}
        assert not (await call("chat_load_state", **scope))["target_sender_online"]
        result = await call("chat_recall_message", **scope, message_id="cancel-offline")
        assert result["removed_ids"] == ["cancel-offline"] and result["draft_messages"][0]["sticker_id"] == "demo"
        server.deliver_thread(path, lambda *_: (_ for _ in ()).throw(AssertionError("cancelled message sent")))
    expected_config["sidecars"][server.SENDER_SIDECAR]["enabled"] = False
    assert server.read_json(config) == expected_config
    config.write_bytes(b"{broken")
    try:
        await call("chat_sender_settings", enabled=True)
    except Exception as error:
        assert "config.json" in str(error)
    else:
        raise AssertionError("invalid host configuration was overwritten")
    assert config.read_bytes() == b"{broken"
    assert [m["text"] for m in (await call("chat_load_state", conversation_id="owner-A"))["messages"]] == ["A"]
    print("PASS selected-thread delivery, exact retry, receipt, reaction and reply isolation, crash recovery, offline drafts")


async def verify_host_rewind(call, data_dir):
    import server

    scope = {"conversation_id": "rewind-test"}
    path = data_dir / "rewind-test.db"
    with patch.object(server, "HOST_CONVERSATIONS", data_dir), closing(sqlite3.connect(path)) as host:
        host.execute("PRAGMA journal_mode=WAL")
        host.execute("CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT)")
        host.execute("INSERT INTO trajectory_meta VALUES ('before', 'rewind-test')")
        host.commit()
        sent = await call("chat_record_user_msg", **scope, message_id="last", text="上一条")
        assert sent["host_trajectory_id"] == "before"
        host.execute("UPDATE trajectory_meta SET trajectory_id = 'after'")
        assert (await call("chat_load_state", **scope))["host_trajectory_id"] == "before"
        host.commit()
        assert (await call("chat_load_state", **scope))["host_trajectory_id"] == "after"
        assert "host_trajectory_id" not in await call("chat_load_state", conversation_id="another")
        assert not (data_dir / "another.db").exists()
    print("PASS native rewind is visible only after commit and only to its own chat")


async def verify_panel_recall(call, data_dir):
    from datetime import datetime
    from http.server import BaseHTTPRequestHandler, HTTPServer
    from threading import Thread
    import server

    def varint(value):
        data = bytearray()
        while value > 127:
            data.append(128 | (value & 127))
            value >>= 7
        return bytes([*data, value])

    def field(number, value):
        if isinstance(value, int):
            return varint(number * 8) + varint(value)
        return varint(number * 8 + 2) + varint(len(value)) + value

    scope = {"conversation_id": "panel-recall"}
    db = data_dir / "conversations" / "panel-recall.db"
    db.parent.mkdir(exist_ok=True)
    thread = data_dir / "threads" / "panel-recall.json"
    calls = []
    live = []

    class Host(BaseHTTPRequestHandler):
        def do_POST(self):
            calls.append((self.path, self.headers["x-codeium-csrf-token"],
                          json.loads(self.rfile.read(int(self.headers["content-length"])))))
            args = calls[-1][2]
            if self.path.endswith("/GetCascadeTrajectorySteps"):
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps({"steps": live[args["stepOffset"] - 1:]}).encode())
                return
            if self.path.endswith("/DeleteQueuedUserInputStep"):
                assert args == {"cascadeId": "panel-recall", "stepIndex": 2}
                live.pop(1)
                self.send_response(200)
            elif len(calls) == 1:
                self.send_response(409)
            else:
                with closing(sqlite3.connect(db)) as writer:
                    prior = writer.execute("SELECT trajectory_id FROM trajectory_meta").fetchone()[0]
                    writer.execute("DELETE FROM steps WHERE idx > ?", (args["stepIndex"],))
                    writer.execute("UPDATE trajectory_meta SET trajectory_id=?", ("new" if prior == "old" else prior + "-next",))
                    writer.execute("INSERT INTO parent_references VALUES ((SELECT count(*) FROM parent_references), ?)",
                                   (field(1, prior.encode()) + field(2, args["stepIndex"]),))
                    writer.commit()
                self.send_response(200)
            self.end_headers()
            self.wfile.write(b"{}")

        def log_message(self, *_):
            pass

    with closing(sqlite3.connect(db)) as host, HTTPServer(("127.0.0.1", 0), Host) as endpoint, \
            patch.object(server, "HOST_CONVERSATIONS", db.parent), patch.object(server, "sender_online", return_value=True), \
            patch.object(server, "sender_setting", return_value=True), patch.dict(os.environ, {
                "ANTIGRAVITY_LS_ADDRESS": f"127.0.0.1:{endpoint.server_port}", "ANTIGRAVITY_CSRF_TOKEN": "fixture",
            }):
        host.executescript("""CREATE TABLE trajectory_meta (trajectory_id TEXT, cascade_id TEXT);
            CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INT, step_payload BLOB, metadata BLOB);
            CREATE TABLE parent_references (idx INTEGER, data BLOB);
            INSERT INTO trajectory_meta VALUES ('old','panel-recall');
            INSERT INTO steps VALUES (0,14,X'',X'');""")
        await call("chat_record_user_msg", **scope, messages=[
            {"text": text, "message_id": text, "sticker_id": ""} for text in ("one", "two")])
        stamp = datetime.fromisoformat(server.read_history(thread)[0]["ts"]).timestamp()
        host.execute("INSERT INTO steps VALUES (4,14,?,?)", (
            field(19, field(2, b"one\n\ntwo")), field(1, field(1, int(stamp)) + field(2, int(stamp % 1 * 1e9)))))
        host.commit()
        await call("chatops_chat", **scope, bubbles=[{"text": "reply"}])
        try:
            await call("chat_recall_message", **scope, message_id="two", trajectory_id="other-branch")
        except Exception as exc:
            assert "会话已变化" in str(exc), exc
        else:
            raise AssertionError("a stale view queued a destructive request")
        assert not any("_recall" in r for r in server.read_history(thread)) and not calls
        def saved_claim(state, expires):
            rows = server.read_history(thread)
            rows[0]["_recall"] = {"id": "prior", "state": state, "trajectory": "old", "step": 3, "head": 4,
                                  "expires": expires, "removed": [r["id"] for r in rows]}
            server.write_history(thread, rows)

        now = server.time.time()
        for expires, error in ((now + 12, "正在处理"), (now - 13, "尚未确认上次撤回")):
            saved_claim("working", expires)
            try:
                await call("chat_recall_message", **scope, message_id="two", trajectory_id="old")
            except Exception as exc:
                assert error in str(exc), exc
            else:
                raise AssertionError("an already claimed rewind could be sent twice")
        assert server.read_history(thread)[0]["_recall"]["state"] == "unconfirmed" and not calls
        saved_claim("queued", now - 1)
        worker = Thread(target=endpoint.serve_forever, daemon=True)
        worker.start()
        try:
            for expected in (1, 2):
                request = asyncio.create_task(call("chat_recall_message", **scope, message_id="two", trajectory_id="old"))
                for _ in range(200):
                    if request.done() or any(r["id"] == "two" and r.get("_recall", {}).get("state") == "queued"
                                             for r in server.read_history(thread)):
                        break
                    await asyncio.sleep(.01)
                await asyncio.to_thread(server.deliver_thread, thread, None)
                if expected == 1:
                    try:
                        await request
                    except Exception as exc:
                        assert "HTTP 409" in str(exc), exc
                    else:
                        raise AssertionError("host refusal was reported as success")
                    assert len(server.read_history(thread)) == 3
                else:
                    result = await request
                    assert [m["id"] for m in result["draft_messages"]] == ["one", "two"]
                    assert result["conversation_id"] == "panel-recall" and not server.read_history(thread)
                assert len(calls) == expected and calls[-1] == (
                    "/exa.language_server_pb.LanguageServerService/RevertToCascadeStep", "fixture",
                    {"cascadeId": "panel-recall", "stepIndex": 3, "conversationOnly": True})

            # Three distinct sends share one disk checkpoint while the host is busy.
            for key in ("first", "second", "third"):
                m = await call("chat_record_user_msg", **scope, text=key, message_id=key)
                live.append({"userInput": {"userResponse": key, "clientMessageId": "client-" + key, "isQueuedMessage": True},
                             "metadata": {"createdAt": m["ts"]}})
            async def recall(message_id, branch="new", queue_only=True):
                pending = asyncio.create_task(call("chat_recall_message", **scope, message_id=message_id,
                                                   trajectory_id=branch, queue_only=queue_only))
                for _ in range(200):
                    if pending.done() or any(r.get("_recall", {}).get("state") == "queued" for r in server.read_history(thread)):
                        break
                    await asyncio.sleep(.01)
                await asyncio.to_thread(server.deliver_thread, thread, None)
                return await asyncio.wait_for(pending, 2)

            live[1]["userInput"]["isQueuedMessage"] = False
            try:
                await recall("second")
            except Exception as exc:
                assert "队列已变化" in str(exc), exc
            else:
                raise AssertionError("a consumed queue entry was rewound")
            live[1]["userInput"]["isQueuedMessage"] = True
            result = await recall("second")
            assert result["removed_ids"] == ["second"] and result["draft_messages"][0]["text"] == "second"
            assert [m["id"] for m in server.read_history(thread)] == ["first", "third"]
            reverts = [args for path, _, args in calls if path.endswith("/RevertToCascadeStep")]
            assert len(reverts) == 2 and calls[-1][0].endswith("/DeleteQueuedUserInputStep")

            def native(idx, text, key, ts, queued=False):
                value = datetime.fromisoformat(ts).timestamp()
                host.execute("INSERT INTO steps VALUES (?,14,?,?)", (
                    idx, field(19, field(2, text.encode()) + field(19, key.encode()) + field(6, int(queued))),
                    field(1, field(1, int(value)) + field(2, int(value % 1 * 1e9)))))
            for idx, step in enumerate(live[:2], 1):
                native(idx, step["userInput"]["userResponse"], step["userInput"]["clientMessageId"], step["metadata"]["createdAt"])
            created = datetime.now(server.UTC).isoformat()
            native(3, "从主窗口发送", "from-main", created)
            host.commit()
            state = await call("chat_load_state", **scope)
            assert [(m["id"], m["host_step"]) for m in state["messages"]] == [
                ("first", 1), ("third", 2), ("native-from-main", 3)]
            native(4, "主窗口排队", "main-queued", created, queued=True)
            host.commit()
            assert (await call("chat_load_state", **scope))["messages"][-1]["delivery"] == "host_queued"
            host.execute("DELETE FROM steps WHERE idx=4")
            host.commit()
            assert (await call("chat_load_state", **scope))["messages"] == state["messages"]
            echoed = await call("chatops_chat", **scope, user_message="从主窗口发送", bubbles=[{"text": "回复"}])
            assert echoed["user_message_ids"] == ["native-from-main"]
            host.execute("DELETE FROM steps WHERE idx=3")
            host.execute("UPDATE trajectory_meta SET trajectory_id='manual'")
            host.execute("INSERT INTO parent_references VALUES (1, ?)", (field(1, b"new") + field(2, 2),))
            native(3, "复用步号的新消息", "replacement", datetime.now(server.UTC).isoformat())
            host.commit()
            refreshed = await call("chat_load_state", **scope)
            assert [m["id"] for m in refreshed["messages"]] == ["first", "third", "native-replacement"]
            assert refreshed["host_rewind_step"] == 2
            await call("chat_clear_history", **scope)
            assert not (await call("chat_load_state", **scope))["messages"]
            m = await call("chat_record_user_msg", **scope, text="已开始处理", message_id="active")
            live[:] = [{}, {}, {}, {"userInput": {"userResponse": m["text"], "clientMessageId": "active-client"},
                                    "metadata": {"createdAt": m["ts"]}}]
            assert (await recall("active", "manual", queue_only=False))["removed_ids"] == ["active"]
            assert calls[-1][0].endswith("/RevertToCascadeStep") and calls[-1][2]["stepIndex"] == 3
            for i, first_on_disk in enumerate((True, False, False)):
                await call("chat_clear_history", **scope)
                step = 5 + 2 * i
                left, right = f"left-{i}", f"right-{i}"
                if first_on_disk:
                    native(step, left, left, datetime.now(server.UTC).isoformat())
                    host.commit()
                sent = await call("chat_record_user_msg", **scope, text=right, message_id=right)
                reply_ids = []
                if not first_on_disk:
                    # The first native input reaches disk after the panel has saved the second.
                    native(step, left, left, datetime.now(server.UTC).isoformat())
                    if i == 1:
                        host.commit()
                        echo = await call("chatops_chat", **scope, user_message=right, bubbles=[{"text": "答第二条"}])
                        reply_ids = [m["id"] for m in echo["new_messages"]]
                native(step + 1, right, right, sent["ts"])
                host.commit()
                if i != 2:  # The recall button can also be clicked before the next panel refresh.
                    state = await call("chat_load_state", **scope)
                    assert [m["id"] for m in state["messages"]] == ["native-" + left, right, *reply_ids], state["messages"]
                result = await recall(right, sent["host_trajectory_id"], queue_only=False)
                assert result["removed_ids"] == [right, *reply_ids] and [m["id"] for m in result["draft_messages"]] == [right]
                assert [m["id"] for m in (await call("chat_load_state", **scope))["messages"]] == ["native-" + left]
            await call("chat_clear_history", **scope)
            native(15, "左侧先发", "left-fast", datetime.now(server.UTC).isoformat())
            host.commit()
            sent = await call("chat_record_user_msg", **scope, text="右侧随后发", message_id="right-fast")
            await call("chatops_chat", **scope, user_message=sent["text"], bubbles=[{"text": "右侧的回复"}])
            # The host has already rewound its second input before the panel can see step 16.
            log = data_dir / "brain" / db.stem / ".system_generated" / "logs" / "transcript.jsonl"
            log.parent.mkdir(parents=True)
            log.write_text(json.dumps({"source": "USER_EXPLICIT", "type": "USER_INPUT", "content": sent["text"],
                                       "step_index": 16, "created_at": sent["ts"]}), encoding="utf-8")
            host.execute("INSERT INTO parent_references VALUES (100, ?)", (field(1, sent["host_trajectory_id"].encode()) + field(2, 15),))
            host.execute("UPDATE trajectory_meta SET trajectory_id='fast-rewind'")
            host.commit()
            for _ in range(2):
                state = await call("chat_load_state", **scope)
                assert [m["id"] for m in state["messages"]] == ["native-left-fast"]
                assert state["host_rewind_ids"] == ["right-fast"]
        finally:
            endpoint.shutdown()
            worker.join()
    print("PASS one-click native recall, exact joined turn, preserved files, host refusal and committed draft")
    print("PASS expired unclaimed recall can retry immediately; a claimed rewind is never replayed")
    print("PASS live queued inputs, main-window send without model, echo deduplication and native rewind with step reuse")
    print("PASS left then right across delayed sync, panel recall, and main-window rewind before the first refresh")


async def verify_conversation_lifecycle(root):
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from threading import Event, Thread
    from fastmcp import Client
    import server
    import target_delivery as sender

    source, created = "a0000000-0000-4000-8000-000000000001", "a0000000-0000-4000-8000-000000000002"
    other, outside = "b0000000-0000-4000-8000-000000000001", "c0000000-0000-4000-8000-000000000001"
    metadata = {"projectId": "project-a", "environmentId": "env-a"}
    items = {
        source: {"id": source, "metadata": metadata},
        other: {"id": other, "metadata": {"projectId": "project-b"}, "annotations": {"title": "测试"}},
        outside: {"id": outside, "metadata": {"projectId": "outside-of-project"}},
    }
    creates, sends, deletes, tasks = [], [], [], []
    offline = False
    class Host(BaseHTTPRequestHandler):
        def do_POST(self):
            prefix = "/product.v1.ConversationService/"
            if self.path.startswith(prefix):
                assert self.headers["x-antigravity-csrf-token"] == "fixture"
                action = self.path[len(prefix):]
            else:
                assert self.path == "/exa.language_server_pb.LanguageServerService/ListBackgroundTasks"
                assert self.headers["x-codeium-csrf-token"] == "fixture"
                action = "ListBackgroundTasks"
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            status = 200
            if offline:
                status, result = 503, {"code": "unavailable"}
            elif action == "ListConversations":
                assert body["includeArchived"]
                result = {"conversations": list(items.values())[:1]}
                if len(items) > 1:
                    if body.get("pageToken"):
                        result = {"conversations": list(items.values())[1:]}
                    else:
                        result["nextPageToken"] = "second"
            elif action == "GetConversation":
                result = items.get(body["conversationId"])
                if result is None:
                    status, result = 404, {"code": "not_found"}
            elif action == "ListBackgroundTasks":
                assert body == {}
                result = {"tasks": tasks}
            elif action == "DeleteConversation":
                assert body == {"conversationId": source}
                deletes.append(source)
                result = {}
                if items.pop(source, None) is None:
                    status, result = 404, {"code": "not_found"}
            else:
                assert action == "CreateConversation" and body == metadata
                creates.append(body)
                items[created] = {"id": created, "metadata": metadata, "annotations": {}}
                result = {"conversation": items[created]}
            self.send_response(status)
            self.end_headers()
            self.wfile.write(json.dumps(result).encode())

        def log_message(self, *_):
            pass

    data, conversations, annotations = root / "data", root / "conversations", root / "annotations"
    conversations.mkdir(parents=True)
    annotations.mkdir()
    config = root / "config.json"
    server.sender_setting(config, True)
    source_code = server.HOST_CONVERSATION_SOURCE.read_bytes()
    sidecar_source = root / "host_conversations.py"
    sidecar_source.write_bytes(source_code + """

current_manage = manage
def manage(action, source):
    if action == "delete":
        raise ValueError("未知的会话操作。")
    return current_manage(action, source)
""".encode())
    other_thread = server.thread_path(data, other)
    server.write_history(other_thread, [server.make_message("user", "其他项目的记录", "", "saved", {})])
    other_history = other_thread.read_bytes()
    stop, watch = Event(), sender.watch
    async def until(test):
        async with asyncio.timeout(6):
            while not test():
                await asyncio.sleep(.03)
    with (ThreadingHTTPServer(("127.0.0.1", 0), Host) as http,
          patch.dict(os.environ, ANTIGRAVITY_LS_ADDRESS=f"127.0.0.1:{http.server_port}", ANTIGRAVITY_CSRF_TOKEN="fixture"),
          patch.object(server, "environ", {}), patch.object(server, "HOST_CONVERSATIONS", conversations),
          patch.object(server, "HOST_CONVERSATION_SOURCE", sidecar_source),
          patch.object(server, "native_conversation_version", None),
          patch.object(server, "manage_native_conversation", server.manage_native_conversation),
          patch.object(sender, "watch", side_effect=lambda *a, **k: watch(*a, **k, stop_event=stop)),
          patch.object(sender, "agentapi_command", return_value=[]),
          patch.object(sender, "send_to_agent", side_effect=lambda _, cid, title, text: sends.append((cid, text)) or "sent")):
        service = Thread(target=http.serve_forever, daemon=True)
        service.start()
        worker = asyncio.create_task(asyncio.to_thread(sender.run_sender, data, server.deliver_thread, config,
                    lambda: True, conversations, server.run_conversation_request, server.purge_missing_conversation))
        try:
            await until(lambda: sender.sender_online(data))
            async with Client(server.create_server(data, host_config=config)) as client:
                async def call(name, **args):
                    return (await client.call_tool(name, args)).structured_content
                new = await call("chat_create_conversation", source_id=source)
                assert new["conversation_id"] == created and len(creates) == 1 and not sends
                state = await call("chat_load_state", conversation_id=created)
                assert [t["id"] for t in state["threads"]] == [source, created] and state["messages"] == []
                assert state["working"] is False
                cursor = {"state_after": state["state_revision"], "diff_after": state["diff_cursor"]}

                async def assert_working(expected):
                    update = await call("chat_load_state", conversation_id=created, include_threads=False, **cursor)
                    assert update["messages_unchanged"] and update["working"] is expected

                for run_state in ("RUN_STATE_RUNNING", "RUN_STATE_CANCELLING"):
                    items[created]["state"] = {"runState": run_state}
                    await assert_working(True)
                items[created]["state"]["runState"] = "RUN_STATE_IDLE"
                tasks[:] = [{"conversationId": created, "task": {"isDaemon": True}}]
                await assert_working(False)
                tasks[:] = [{"conversationId": created, "isDaemon": True}]
                await assert_working(False)
                tasks[:] = [
                    {"conversationId": created, "task": {"isDaemon": True}},
                    {"conversationId": created, "task": {"isDaemon": False}},
                ]
                await assert_working(True)
                tasks[:] = [{"conversationId": created, "task": {}}]
                for _ in range(3):
                    await assert_working(True)
                tasks[:] = [{"conversationId": other, "task": {}}]
                await assert_working(False)
                print("PASS conditional MCP polls follow running, cancelling, daemon-ignored, and idle-with-background-task states by conversation")
                assert other_thread.read_bytes() == other_history
                state = await call("chat_load_state", conversation_id=other, diff_after=0)
                assert [(t["id"], t["count"]) for t in state["threads"]] == [(other, 1)]
                await call("chat_record_user_msg", conversation_id=created, text="第一条", message_id="one", dispatch=True)
                await until(lambda: bool(sends))
                assert sends == [(created, "第一条")]
                thread = server.thread_path(data, created)
                native_file = conversations / (created + ".db")
                native_file.touch()
                for archived in (True, False):
                    previous = (data / ".sender.lock").stat().st_mtime_ns
                    items[created]["annotations"]["archived"] = archived
                    (annotations / (created + ".pbtxt")).write_text("archived: " + str(archived).lower())
                    await until(lambda: (data / ".sender.lock").stat().st_mtime_ns != previous)
                    state = await call("chat_load_state", conversation_id=created)
                    assert state["conversation_status"] == ("archived" if archived else "active")
                    assert [r["id"] for r in state["messages"]] == ["one"]
                offline = True
                native_file.unlink()
                await asyncio.sleep(.5)
                assert thread.is_file()
                offline = False
                native_file.touch()
                await asyncio.sleep(.3)
                del items[created]
                native_file.unlink()
                await until(lambda: not thread.exists())
                state = await call("chat_load_state", conversation_id=created)
                assert state["conversation_status"] == "deleted" and state["messages"] == []
                assert [t["id"] for t in state["threads"]] == [source, other, outside]
                source_thread = server.thread_path(data, source)
                saved = server.make_message("user", "本地记录", "", "saved", {})
                server.write_history(source_thread, [saved])
                diffs = server.CodexDiffs(data)
                diffs.replace(source, saved["id"], server.patch_files(
                    "diff --git a/demo b/demo\n--- a/demo\n+++ b/demo\n@@ -1 +1 @@\n-old\n+new\n"
                ))
                anchors = {saved["id"]}
                assert diffs.updates(source, anchors, None)[0]
                delete_args = {"conversation_id": source}
                rejected = await client.call_tool("chat_delete_conversation", delete_args, raise_on_error=False)
                assert rejected.is_error and "请重启 Codex ChatOps 插件或该后台组件后重试" in rejected.content[0].text
                assert not deletes and source_thread.is_file()
                server.atomic_write(sidecar_source, source_code)
                offline = True
                rejected = await client.call_tool("chat_delete_conversation", delete_args, raise_on_error=False)
                assert rejected.is_error and "HTTP 503" in rejected.content[0].text
                assert source_thread.is_file() and diffs.updates(source, anchors, None)[0]
                offline = False
                for _ in range(2):
                    assert (await call("chat_delete_conversation", conversation_id=source))["conversation_id"] == source
                    assert not source_thread.exists() and not diffs.updates(source, anchors, None)[0]
                assert deletes == [source, source]
                state = await call("chat_load_state", conversation_id=source)
                assert state["conversation_status"] == "deleted"
                assert [t["id"] for t in state["threads"]] == [other, outside]
                assert other_thread.read_bytes() == other_history
        finally:
            stop.set()
            await worker
            http.shutdown()
            service.join()
    print("PASS project-scoped threads, legacy sender guidance, live source reload and idempotent deletion")


async def run_mcp(data_dir):
    from fastmcp import Client
    import server

    async with Client(server.create_server(data_dir, host_config=data_dir / "host-config.json")) as client:
        async def call(tool, **arguments):
            return (await client.call_tool(tool, arguments)).structured_content

        with patch.object(server, "scan_stickers", return_value=fixture_stickers()), \
                patch.object(server, "manage_conversation", side_effect=OSError("separate fixture host")):
            await verify(call)
            await verify_image_attachments(call, data_dir)
            await verify_assistant_reaction(call)
            await verify_host_rewind(call, data_dir)
            await verify_panel_recall(call, data_dir)
            await verify_feedback(call, data_dir)
            await verify_targeted_send(call, data_dir)
    await verify_conversation_lifecycle(data_dir / "lifecycle")


if __name__ == "__main__":
    os.environ.pop("ANTIGRAVITY_LS_ADDRESS", None)
    os.environ.pop("ANTIGRAVITY_CSRF_TOKEN", None)
    with TemporaryDirectory(prefix="chatops-delivery-") as directory:
        asyncio.run(run_mcp(Path(directory)))
