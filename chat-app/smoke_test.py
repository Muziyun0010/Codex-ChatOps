"""Run with the Python installation that has FastMCP 3.1.1."""

import asyncio
import base64
import json
import os
import re
import subprocess
import sys
from html.parser import HTMLParser
from pathlib import Path
from tempfile import TemporaryDirectory

from mcp import ClientSession, McpError, StdioServerParameters, types
from mcp.client.stdio import stdio_client
from target_delivery import exclusive_file


CHAT_APP = Path(__file__).resolve().parent
APP_URI = "ui://codex-chatops/app.html"
MIME = "text/html;profile=mcp-app"
APP_TOOLS = {
    "chat_create_conversation",
    "chat_archive_conversation",
    "chat_delete_conversation",
    "chat_codex_events",
    "chat_codex_thread_messages",
    "chat_codex_diff",
    "chat_codex_answer",
    "chat_codex_feedback",
    "chat_load_state",
    "chat_search_conversations",
    "chat_pick_reference",
    "chat_list_projects",
    "chat_composer_options",
    "chat_record_user_msg",
    "chat_recall_message",
    "chat_get_attachment",
    "chat_sender_settings",
    "chat_react_msg",
    "chat_ack_reactions",
    "chat_list_favorites",
    "chat_update_favorites",
    "chat_claim_playback",
    "chat_prepare_voice",
    "chat_get_speech",
    "chat_speech_playback",
    "chat_get_sticker",
    "chat_profile",
    "chat_clear_history",
}
MESSAGE_FIELDS = {"id", "sender", "text", "sticker_id", "ts", "batch_id"}


class InlineHTML(HTMLParser):
    scripts = 0
    styles = 0
    style = False

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "script":
            assert "src" not in attrs, "script has an external source"
            self.scripts += 1
        if tag == "style":
            self.styles += 1
            self.style = True
        if tag == "link":
            assert "stylesheet" not in attrs.get("rel", "").lower().split()

    def handle_endtag(self, tag):
        if tag == "style":
            self.style = False

    def handle_data(self, data):
        if self.style:
            assert not re.search(r"@import|url\(['\"]?https?://", data, re.IGNORECASE)


async def call(session, tool_name, **arguments):
    result = await session.call_tool(tool_name, arguments)
    assert not result.isError, (tool_name, result.content[0].text[:500] if result.content else "")
    return result


async def cancel_pending_load(session, data_dir):
    requests = data_dir / "threads"
    with exclusive_file(data_dir / ".sender.lock"):
        request_id = session._request_id
        pending = asyncio.create_task(session.call_tool("chat_load_state", {}))
        async with asyncio.timeout(8):
            while not any(requests.glob("*.conversation")):
                await asyncio.sleep(.01)
            await session.send_notification(types.ClientNotification(types.CancelledNotification(
                params=types.CancelledNotificationParams(requestId=request_id))))
            try:
                await pending
            except McpError as error:
                assert error.error.message == "Request cancelled"
            else:
                raise AssertionError("Host cancellation did not reach the tool")
            while any(requests.glob("*.conversation")):
                await asyncio.sleep(.01)
        assert (await session.list_tools()).tools
    print("PASS cancelling a pending chat load keeps the same MCP connection usable")


def run_hook(data_dir, transcript):
    command = [sys.executable, "-B", str(CHAT_APP.parent / "hooks" / "context_guard.py")]
    result = subprocess.run(
        command,
        env={**os.environ, "PLUGIN_DATA": str(data_dir)},
        input=json.dumps({"invocationNum": 0, "transcriptPath": str(transcript), "lastUserInput": "你好"}),
        text=True,
        capture_output=True,
        timeout=5,
        check=True,
    )
    return json.loads(result.stdout)


def remember_persona_step(transcript, message):
    with transcript.open("a", encoding="utf-8") as stream:
        stream.write(json.dumps({"type": "SYSTEM_MESSAGE", "content": message}, ensure_ascii=False) + "\n")


async def verify_pane_ownership(session, data_dir, storage):
    first = await call(session, "chatops_chat")
    second = await call(session, "chatops_chat")
    first_id, second_id = (item.structuredContent["panel_open_id"] for item in (first, second))
    assert first_id != second_id

    def tab(result, server="codex-chatops_chat"):
        return {"content": {"type": "mcpAppView", "mcpAppView": {
            "serverName": server, "toolName": "chatops_chat", "resourceUri": APP_URI,
            "invocation": {"argumentsJson": "{}", "callToolResultJson": result.model_dump_json(by_alias=True)},
        }}}

    def save(panes):
        storage.write_text(json.dumps({"aux-pane-v2-session": json.dumps({"conversationPanes": panes})}), encoding="utf-8")

    async def owner(open_id):
        state = (await call(session, "chat_load_state", panel_open_id=open_id, include_threads=False)).structuredContent
        assert state["conversation_id"] == "" and state["messages"] == []
        return state["panel_conversation_id"]

    assert await owner(first_id) == ""
    storage.parent.mkdir(parents=True)
    panes = {"pane-a": {"tabs": [tab(first)]}, "pane-b": {"tabs": [tab(second), tab(first, "other-server")]}}
    save(panes)
    assert await owner(second_id) == "pane-b" and await owner(first_id) == "pane-a"
    panes["pane-b"]["tabs"].append(tab(first))
    save(panes)
    assert await owner(first_id) == "" and await owner(second_id) == "pane-b"
    storage.write_text("{", encoding="utf-8")
    assert await owner(first_id) == ""

    before = set((data_dir / "threads").glob("*.json"))
    rejected = await session.call_tool("chatops_chat", {"bubbles": [{"text": "缺少宿主会话"}]})
    assert rejected.isError and set((data_dir / "threads").glob("*.json")) == before
    print("PASS simultaneous manual tabs resolve to their own conversations, ambiguous opens stay unbound, and no ad hoc thread is created")


def chat_hook_changes(cid, tool, arguments):
    root = CHAT_APP.parent
    config = json.loads((root / "hooks.json").read_text(encoding="utf-8"))
    group, = config["chatops-chat-conversation"]["PreToolUse"]
    assert re.fullmatch(group["matcher"], tool)
    hook, = group["hooks"]
    result = subprocess.run(hook["command"], cwd=root, input=json.dumps({
        "conversationId": cid, "toolCall": {"name": tool, "args": arguments},
    }), text=True, capture_output=True, timeout=5, check=True)
    response = json.loads(result.stdout)
    assert response["decision"] == "allow"
    return response.get("overwrite", {})


async def verify(data_dir):
    plugin_root = CHAT_APP.parent
    plugin = json.loads((plugin_root / "plugin.json").read_text(encoding="utf-8"))
    config = json.loads((plugin_root / "mcp_config.json").read_text(encoding="utf-8"))
    assert set(config["mcpServers"]) == {"chat"}
    assert f'{plugin["name"]}_{next(iter(config["mcpServers"]))}' == "codex-chatops_chat"
    server = config["mcpServers"]["chat"]
    assert server["command"] == "python"
    assert server["args"] == ["${PLUGIN_ROOT}/chat-app/server.py", "--data-dir=${PLUGIN_DATA}"]
    args = [
        arg.replace("${PLUGIN_ROOT}", str(plugin_root)).replace("${PLUGIN_DATA}", str(data_dir))
        for arg in server["args"]
    ]
    print("PASS mcp_config.json")

    roaming = data_dir.parent / "roaming"
    sticker_lib = data_dir.parent / "stickers"
    (sticker_lib / "test").mkdir(parents=True, exist_ok=True)
    (sticker_lib / ".cache").mkdir(parents=True, exist_ok=True)
    (sticker_lib / "index.json").write_text(
        json.dumps({"revision": 1, "collections": {"test": {"name": "测试", "path": "test", "count": 1}}}, ensure_ascii=False),
        encoding="utf-8",
    )
    (sticker_lib / "test" / "meta.json").write_text(
        json.dumps({"ryo-thumb": {"description": "测试点赞", "image_url": "https://example.invalid/ryo-thumb.jpg"}}, ensure_ascii=False),
        encoding="utf-8",
    )
    sticker_file = sticker_lib / ".cache" / "ryo-thumb.jpg"
    sticker_file.write_bytes((CHAT_APP / "ui" / "default-avatar.jpg").read_bytes())
    params = StdioServerParameters(
        command=sys.executable,
        args=["-B", *args],
        env={"APPDATA": str(roaming), "CHATOPS_STICKER_LIBRARY": str(sticker_lib)},
    )
    async with stdio_client(params) as (reader, writer):
        async with ClientSession(reader, writer) as session:
            initialized = await session.initialize()
            assert initialized.serverInfo.name == "Codex ChatOps"
            assert initialized.capabilities.tools is not None
            assert initialized.capabilities.resources is not None
            print(f"PASS initialize ({initialized.protocolVersion})")

            await cancel_pending_load(session, data_dir)
            items = (await session.list_tools()).tools
            tools = {item.name: item.model_dump(by_alias=True, exclude_none=True) for item in items}
            assert set(tools) == {"chatops_chat", "chatops_codex", "chatops_review", *APP_TOOLS}
            assert tools["chatops_review"]["_meta"]["ui"]["visibility"] == ["model"]
            assert set(tools["chatops_codex"]["_meta"]["ui"]["visibility"]) == {"app", "model"}
            chat = tools["chatops_chat"]
            assert not chat["inputSchema"].get("required")
            assert chat["_meta"]["ui"] == {"resourceUri": APP_URI}
            assert chat["_meta"]["com.google.antigravity/ui"]["entrypoints"] == [
                {"type": "aux_pane", "title": "Codex ChatOps"},
                {"type": "global", "title": "Codex ChatOps"},
            ]
            for name in APP_TOOLS:
                assert tools[name]["_meta"]["ui"]["visibility"] == ["app"], name
            assert tools["chat_list_projects"]["annotations"]["readOnlyHint"] is True
            assert tools["chat_composer_options"]["annotations"]["readOnlyHint"] is True
            print(f"PASS tools/list ({len(tools)} tools, 2 entrypoints, {len(APP_TOOLS)} app-only tools)")

            resource, = (await session.read_resource(APP_URI)).contents
            assert str(resource.uri) == APP_URI and resource.mimeType == MIME
            ui = resource.model_dump(by_alias=True)["_meta"]["ui"]
            assert ui["prefersBorder"] is False
            assert ui["csp"]["resourceDomains"] == ["https://www.gstatic.com"]
            html = resource.text
            size = len(html.encode("utf-8"))
            assert 0 < size < 10 * 1024 * 1024
            assert html == (CHAT_APP / "dist" / "chat-app.html").read_text(encoding="utf-8")
            parser = InlineHTML()
            parser.feed(html)
            assert parser.scripts == 1 and parser.styles == 1 and "<!-- app-bundle -->" not in html
            print(f"PASS resources/read ({MIME}, {size} bytes, inlined script and CSS)")

            defaults = (await call(session, "chat_profile")).structuredContent
            assert defaults["name"] == defaults["avatar"] == defaults["background"] == ""
            assert defaults["sticker_enthusiasm"] == "medium"
            assert defaults["persona"] == defaults["default_persona"]
            assert "聊天人设" in defaults["persona"] and "trigger:" not in defaults["persona"]
            assert not (data_dir / "profile.json").exists(), "Opening the panel must not write a profile"
            avatar = "data:image/jpeg;base64," + base64.b64encode(
                (CHAT_APP / "ui" / "default-avatar.jpg").read_bytes()
            ).decode("ascii")
            profile = (await call(session, "chat_profile", name=" 项目搭档 ", avatar=avatar)).structuredContent
            assert profile == {**defaults, "name": "项目搭档", "avatar": avatar}
            profile = (await call(session, "chat_profile", name="搭档")).structuredContent
            assert profile == {**defaults, "name": "搭档", "avatar": avatar}
            bad = await session.call_tool("chat_profile", {"name": "覆盖失败", "avatar": "data:image/png;base64,AAAA"})
            assert bad.isError and (await call(session, "chat_profile")).structuredContent == profile
            print("PASS chat_profile updates both fields, preserves the other field and rejects invalid images atomically")

            transcript = data_dir / "test-transcript.jsonl"
            default_step, = run_hook(data_dir, transcript)["injectSteps"]
            default_instruction = default_step["systemMessage"]["systemMessage"]
            assert "表情积极度：适中" in default_instruction
            remember_persona_step(transcript, default_instruction)
            assert run_hook(data_dir, transcript) == {}
            preference_log = data_dir / "sticker-preference-transcript.jsonl"
            profile_path = data_dir / "profile.json"
            positive = (await call(session, "chat_profile", sticker_enthusiasm="high")).structuredContent
            assert positive["sticker_enthusiasm"] == "high" and positive["persona"] == defaults["persona"]
            saved = json.loads(profile_path.read_text(encoding="utf-8"))
            assert saved["sticker_enthusiasm"] == "high"
            assert "persona" not in saved and "persona_revision" not in saved
            positive_step, = run_hook(data_dir, preference_log)["injectSteps"]
            instruction = positive_step["systemMessage"]["systemMessage"]
            assert "表情积极度：积极" in instruction
            assert "优先于聊天人设和 meme-stickers" in instruction
            remember_persona_step(preference_log, instruction)
            assert run_hook(data_dir, preference_log) == {}
            rejected = await session.call_tool("chat_profile", {"sticker_enthusiasm": "always"})
            assert rejected.isError
            assert (await call(session, "chat_profile")).structuredContent == positive
            # A preexisting profile can have a legacy suffix, even after an external revision update.
            compact_persona = "叫我舰长。\n\n表情积极度：积极。闲聊、接梗或表达情绪时优先考虑贴切的贴纸，保持回应清楚，避免连发刷屏。"
            saved.update(persona=compact_persona, persona_revision="compact-20261202")
            profile_path.write_text(json.dumps(saved, ensure_ascii=False), encoding="utf-8")
            for level, label in (("low", "克制"), ("medium", "适中")):
                changed = (await call(session, "chat_profile", sticker_enthusiasm=level)).structuredContent
                assert changed["persona"] == "叫我舰长。" and changed["sticker_enthusiasm"] == level
                assert json.loads(profile_path.read_text(encoding="utf-8")) == {**saved, "sticker_enthusiasm": level}
                updates = [step["systemMessage"]["systemMessage"] for step in run_hook(data_dir, preference_log)["injectSteps"]]
                if level == "low":
                    saved_marker = updates.pop(0)
                    assert "compact-20261202" in saved_marker
                    remember_persona_step(preference_log, saved_marker)
                new_instruction, = updates
                assert f"表情积极度：{label}" in new_instruction
                remember_persona_step(preference_log, new_instruction)
                assert run_hook(data_dir, preference_log) == {}
            print("PASS each sticker enthusiasm reaches the hook independently of the default or compacted persona")

            custom = "叫我舰长。\n语气轻松。🌙"
            profile = (await call(session, "chat_profile", persona=custom)).structuredContent
            assert profile == {**defaults, "name": "搭档", "avatar": avatar, "persona": custom}
            first_step, = run_hook(data_dir, transcript)["injectSteps"]
            first_instruction = first_step["systemMessage"]["systemMessage"]
            assert custom in first_instruction and "继续遵循既有规则" in first_instruction
            assert "表情积极度为准" in first_instruction
            remember_persona_step(transcript, first_instruction)
            assert run_hook(data_dir, transcript) == {}
            await call(session, "chat_profile", persona=custom)
            assert run_hook(data_dir, transcript) == {}, "Saving identical text must not make a new revision"
            with transcript.open("a", encoding="utf-8") as stream:
                stream.write(json.dumps({"type": "PLANNER_RESPONSE", "input_tokens": 176_000}) + "\n")
            profile = (await call(session, "chat_profile", persona="叫我队长。")).structuredContent
            persona_step, price_step = run_hook(data_dir, transcript)["injectSteps"]
            assert "叫我队长。" in persona_step["systemMessage"]["systemMessage"]
            assert "上下文预警" in price_step["systemMessage"]["metadata"]["user_markdown"]
            remember_persona_step(transcript, persona_step["systemMessage"]["systemMessage"])
            assert run_hook(data_dir, transcript) == {}
            print("PASS saved and edited persona reaches the next invocation once and coexists with the pricing warning")

            # Empty open without conversation_id must stay clean (no cross-chat leak)
            empty = (await call(session, "chatops_chat")).structuredContent
            assert empty["messages"] == empty["new_messages"] == [] and empty["conversation_id"] == ""
            assert "ryo-thumb" in {item["id"] for item in empty["stickers"]}

            # Isolated thread A
            conv_a = "conv-alpha-001"
            conv_b = "conv-beta-002"
            batch = await call(
                session,
                "chatops_chat",
                conversation_id=conv_a,
                bubbles=[{"text": "A会话第一句。" * 30}, {"sticker_id": "ryo-thumb"}],
            )
            payload = batch.structuredContent
            assert payload["conversation_id"] == conv_a
            assert payload["messages"] == [] and "stickers" not in payload
            first, second = payload["new_messages"]
            assert batch.content[0].text == "已发送 2 条气泡。"
            assert first["batch_id"] == second["batch_id"] and first["id"] != second["id"]
            assert set(first) == MESSAGE_FIELDS | {"speech_part"} and first["speech_part"] == 0
            assert set(second) == MESSAGE_FIELDS and first["sender"] == second["sender"] == "assistant"
            wire = batch.model_dump_json(by_alias=True, exclude_none=True).encode("utf-8")
            assert len(wire) < 1024 * 1024 and b";base64," not in wire
            print(f"PASS chatops_chat write (conv A, 2 bubbles, {len(wire)} bytes)")
            queried = (await call(session, "chatops_chat", conversation_id=conv_a)).structuredContent
            assert queried["messages"] == [first, second] and queried["stickers"] == empty["stickers"]

            items = [
                {"id": row["id"], "message_id": row["id"], "conversation_id": conv_a, "text": row["text"]}
                for row in (first, second)
            ]
            saved = (await call(session, "chat_update_favorites", change={"action": "add", "items": items})).structuredContent
            assert saved["added_count"] == len(saved["favorites"]) == 2
            await call(session, "chat_update_favorites", change={"action": "note", "favorite_id": first["id"], "note": "备注"})
            retried = (await call(session, "chat_update_favorites", change={"action": "add", "items": items[:1]})).structuredContent
            assert retried["added_count"] == 0
            assert [item["note"] for item in retried["favorites"] if item["id"] == first["id"]] == ["备注"]
            await call(session, "chat_update_favorites", change={"action": "remove", "ids": [second["id"]]})
            stored = (await call(session, "chat_list_favorites")).structuredContent
            assert [(item["id"], item["note"]) for item in stored["favorites"]] == [(first["id"], "备注")]
            print("PASS favorites share one mutation endpoint for add, note and remove")

            # Playback claim must allow once and block replay
            first_claim = (await call(session, "chat_claim_playback", batch_id=first["batch_id"])).structuredContent
            second_claim = (await call(session, "chat_claim_playback", batch_id=first["batch_id"])).structuredContent
            assert first_claim["animate"] is True and second_claim["animate"] is False
            print("PASS chat_claim_playback (once-only animation guard)")

            other_chat = await call(session, "chat_get_speech", conversation_id=conv_b, message_id=first["id"])
            assert other_chat.structuredContent == {"next_part": None}
            sticker_only = await call(
                session, "chatops_chat", conversation_id="sticker-only", bubbles=[{"sticker_id": "ryo-thumb"}],
                limit=1,
            )
            assert sticker_only.structuredContent["messages"] == sticker_only.structuredContent["new_messages"]
            assert "stickers" not in sticker_only.structuredContent
            sticker_id = sticker_only.structuredContent["new_messages"][0]["id"]
            silent = await call(session, "chat_get_speech", conversation_id="sticker-only", message_id=sticker_id)
            assert silent.structuredContent == {"next_part": None}
            await call(session, "chat_clear_history", conversation_id="sticker-only")
            print("PASS chat_get_speech skips another chat's reply and sticker-only replies")

            played = {"conversation_id": conv_a, "message_id": first["id"]}
            first_panel = {**played, "part": 0, "playback_id": "first-panel"}
            second_panel = {**played, "part": 0, "playback_id": "second-panel"}
            out_of_order = await call(session, "chat_speech_playback", **played, part=1, playback_id="ahead", action="start", duration=1)
            assert out_of_order.structuredContent == {"next_part": 0, "granted": False}
            async with stdio_client(params) as (peer_reader, peer_writer), ClientSession(peer_reader, peer_writer) as peer:
                await peer.initialize()
                claims = await asyncio.gather(
                    call(session, "chat_speech_playback", **first_panel, action="start", duration=1),
                    call(peer, "chat_speech_playback", **second_panel, action="start", duration=1),
                )
            assert sorted(claim.structuredContent["granted"] for claim in claims) == [False, True]
            owner, waiting = (first_panel, second_panel) if claims[0].structuredContent["granted"] else (second_panel, first_panel)
            live = (await call(session, "chat_load_state", conversation_id=conv_a)).structuredContent["messages"][0]
            assert "_speech_playback" not in live and live["speech_part"] == 0
            busy = await call(session, "chat_get_speech", **played)
            assert busy.structuredContent == {"next_part": 0}
            assert (await call(session, "chat_speech_playback", **waiting, action="skip")).structuredContent == {"next_part": 0}
            assert (await call(session, "chat_speech_playback", **owner, action="cancel")).structuredContent == {"next_part": 0}
            resumed = await call(session, "chat_speech_playback", **waiting, action="start", duration=1)
            assert resumed.structuredContent == {"next_part": 0, "granted": True}
            for _ in range(2):
                assert (await call(session, "chat_speech_playback", **waiting, action="finish")).structuredContent == {"next_part": 1}
            remaining = {**waiting, "part": 1}
            started = await call(session, "chat_speech_playback", **remaining, action="start", duration=1)
            assert started.structuredContent == {"next_part": 1, "granted": True}
            for _ in range(2):
                assert (await call(session, "chat_speech_playback", **remaining, action="skip")).structuredContent == {"next_part": None}
            finished = await call(session, "chat_get_speech", **played)
            assert finished.structuredContent == {"next_part": None}
            print("PASS playback ownership, release before start, completion, and skip of all remaining parts")

            unmounted = {"conversation_id": "unmounted-voice-panel"}
            replies = (await call(session, "chatops_chat", **unmounted, bubbles=[{"text": "语音测试。"}] * 3))
            path = data_dir / "threads" / f"{unmounted['conversation_id']}.json"
            for index, tool in enumerate(("chat_get_speech", "chat_speech_playback")):
                args = {**unmounted, "message_id": replies.structuredContent["new_messages"][index]["id"]}
                start = {"action": "start", "duration": 1, "part": 0}
                claimed = await call(session, "chat_speech_playback", **args, **start, playback_id="old-panel")
                assert claimed.structuredContent["granted"]
                with exclusive_file(data_dir / ".history.lock"):
                    rows = json.loads(path.read_text(encoding="utf-8"))
                    rows[index]["_speech_playback"]["until"] = 0
                    path.write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")
                if tool == "chat_get_speech":
                    assert (await call(session, tool, **args)).structuredContent == {"next_part": None}
                else:
                    result = await call(session, tool, **args, **start, playback_id="new-panel")
                    assert result.structuredContent == {"next_part": None, "granted": False}
            remaining = (await call(session, "chat_load_state", **unmounted)).structuredContent["messages"]
            assert [row["speech_part"] for row in remaining] == [None, None, 0]
            await call(session, "chat_clear_history", **unmounted)
            print("PASS interrupted audio cannot be synthesized or claimed after its panel disappears")

            # Thread B and unattached {} must NOT see Thread A messages
            state_b = (await call(session, "chat_load_state", conversation_id=conv_b)).structuredContent
            state_anon = (await call(session, "chatops_chat")).structuredContent
            assert state_b["messages"] == [] and state_anon["messages"] == []
            print("PASS strict conversation isolation (conv B & {} cannot read conv A)")

            user = (await call(session, "chat_record_user_msg", text="侧边栏回复", conversation_id=conv_a)).structuredContent
            assert user["sender"] == "user" and user["text"] == "侧边栏回复"
            state_a = (await call(session, "chat_load_state", conversation_id=conv_a)).structuredContent
            assert len(state_a["messages"]) == 3 and state_a["messages"][0]["speech_part"] is None
            print("PASS chat_record_user_msg & chat_load_state (conv A = 3 records)")

            reaction = {"message_id": first["id"], "sticker_id": "ryo-thumb"}
            rejected = await session.call_tool("chat_react_msg", {"conversation_id": conv_b, **reaction})
            assert rejected.isError
            added = (await call(session, "chat_react_msg", conversation_id=conv_a, **reaction)).structuredContent
            expected = [{"sticker_id": "ryo-thumb", "count": 1}]
            assert added["reactions"] == expected
            state_a = (await call(session, "chat_load_state", conversation_id=conv_a)).structuredContent
            assert len(state_a["messages"]) == 3 and state_a["messages"][0]["reactions"] == expected
            disk = json.loads((data_dir / "threads" / f"{conv_a}.json").read_text(encoding="utf-8"))
            stored_reaction, = disk[0]["reactions"]
            assert {key: stored_reaction[key] for key in expected[0]} == expected[0]
            assert stored_reaction["pending_id"]
            removed = (await call(session, "chat_react_msg", conversation_id=conv_a, **reaction)).structuredContent
            assert removed["reactions"] == []
            print("PASS reactions persist on the matching row, reject other conversations, and toggle off")

            recent = (await call(session, "chat_load_state", limit=80, include_threads=True)).structuredContent
            assert recent["messages"] == [] and [thread["id"] for thread in recent["threads"]] == [conv_a]
            window = (await call(
                session, "chat_load_state", conversation_id=conv_a, limit=1, include_threads=False,
            )).structuredContent
            assert window["has_older"] and [row["id"] for row in window["messages"]] == [user["id"]]
            older = (await call(
                session, "chat_load_state", conversation_id=conv_a,
                before_id=user["id"], include_threads=False,
            )).structuredContent
            assert not older["has_older"] and [row["id"] for row in older["messages"]] == [first["id"], second["id"]]
            print("PASS chat_load_state (history cards and pages use the pane's arguments)")

            search = (await call(session, "chat_search_conversations", query="a会话第一句")).structuredContent
            match, = [row for row in search["matches"] if row.get("message_id")]
            assert match["id"] == conv_a and match["message_id"] == first["id"]
            assert "A会话第一句" in match["excerpt"] and search["next_offset"] is None
            print("PASS chat_search_conversations finds a message outside the latest page")

            await call(
                session, "chatops_chat", conversation_id=conv_b, user_message="延迟同步验证",
                bubbles=[{"text": "延迟回复"}],
            )
            unbound = (await call(session, "chat_load_state")).structuredContent
            assert unbound["threads"][0]["id"] == conv_b
            assert unbound["conversation_id"] == "" and unbound["messages"] == []
            print("PASS recent activity never binds an anonymous panel")
            await verify_pane_ownership(session, data_dir, roaming / "Antigravity" / "app_storage.json")
            bubbles = [{"text": "来自实际调用的会话"}]
            wrapped = {"ServerName": "codex-chatops_chat", "ToolName": "chatops_chat"}
            hook_id = "hook-owner"
            direct = "mcp_codex-chatops_chat_chatops_chat"
            corrected = {"bubbles": bubbles, "conversation_id": hook_id}
            for raw in ({"bubbles": bubbles}, json.dumps({"bubbles": bubbles, "conversation_id": conv_a})):
                update = chat_hook_changes(hook_id, "call_mcp_tool", {**wrapped, "Arguments": raw})["Arguments"]
                payload = json.loads(update) if isinstance(raw, str) else update
                assert payload == corrected
                assert (await call(session, "chatops_chat", **payload)).structuredContent["conversation_id"] == hook_id
            assert chat_hook_changes(hook_id, direct, {}) == {"conversation_id": hook_id}
            assert chat_hook_changes(hook_id, direct, corrected) == {}
            assert chat_hook_changes(hook_id, "call_mcp_tool", {**wrapped, "ServerName": "other", "Arguments": {}}) == {}
            for tool, args in (("chatops_codex", {"message": "task"}), ("chatops_review", {"approval_id": "card"})):
                assert chat_hook_changes(hook_id, "mcp_codex-chatops_chat_" + tool,
                                         {"conversation_id": conv_a}) == {"conversation_id": hook_id}
                assert chat_hook_changes(hook_id, "call_mcp_tool", {
                    **wrapped, "ToolName": tool, "Arguments": args,
                })["Arguments"] == {**args, "conversation_id": hook_id}
            assert chat_hook_changes("", "mcp_codex-chatops_chat_chatops_review",
                                     {"conversation_id": conv_a}) == {"conversation_id": ""}
            print("PASS host hook binds chat, dispatch and approval review to their owning conversation")

            uri = (await call(session, "chat_get_sticker", sticker_id="ryo-thumb")).content[0].text
            prefix, encoded = uri.split(",", 1)
            image = base64.b64decode(encoded, validate=True)
            assert prefix == "data:image/jpeg;base64" and image == sticker_file.read_bytes()
            print(f"PASS chat_get_sticker (ryo-thumb, JPEG, {len(image)} bytes)")

            await call(session, "chat_clear_history", conversation_id=conv_a)
            assert (await call(session, "chat_load_state", conversation_id=conv_a)).structuredContent["messages"] == []
            cleared_speech = await call(session, "chat_get_speech", **played)
            assert cleared_speech.structuredContent == {"next_part": None}
            print("PASS chat_clear_history (conv A cleared)")

            bad_background = await session.call_tool("chat_profile", {
                "name": "不会覆盖", "background": avatar.replace("image/jpeg", "image/png", 1),
            })
            assert bad_background.isError and (await call(session, "chat_profile")).structuredContent == profile
            with_background = (await call(session, "chat_profile", background=avatar)).structuredContent
            assert with_background == {**profile, "background": avatar}
            disk_profile = json.loads((data_dir / "profile.json").read_text(encoding="utf-8"))
            assert disk_profile["background"] == avatar
            print("PASS validating and persisting a custom background preserves the other profile settings")

    async with stdio_client(params) as (reader, writer):
        async with ClientSession(reader, writer) as session:
            await session.initialize()
            assert (await call(session, "chat_profile")).structuredContent == with_background
            restored = (await call(
                session, "chat_profile", avatar="", background="", persona=defaults["persona"],
            )).structuredContent
            assert restored == {**defaults, "name": "搭档"}
            reset_step, = run_hook(data_dir, transcript)["injectSteps"]
            reset_instruction = reset_step["systemMessage"]["systemMessage"]
            assert "已恢复插件默认聊天人设" in reset_instruction
            remember_persona_step(transcript, reset_instruction)
            assert run_hook(data_dir, transcript) == {}
            new_step, = run_hook(data_dir, data_dir / "new-transcript.jsonl")["injectSteps"]
            assert "表情积极度：适中" in new_step["systemMessage"]["systemMessage"]
            print("PASS service restart preserves the profile and resetting persona, avatar, and background restores the defaults")


if __name__ == "__main__":
    os.environ.pop("ANTIGRAVITY_LS_ADDRESS", None)
    os.environ.pop("ANTIGRAVITY_CSRF_TOKEN", None)
    with TemporaryDirectory(prefix="chatops-chat-smoke-") as temporary:
        asyncio.run(asyncio.wait_for(verify(Path(temporary) / "data"), timeout=30))
