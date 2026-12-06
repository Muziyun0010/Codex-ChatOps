import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

from fastmcp import Client
from fastmcp.exceptions import ToolError

import server


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


class SearchTest(IsolatedAsyncioTestCase):
    async def test_sticker_metadata_uses_the_existing_catalog_and_refreshes(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            library = root / "library"
            write_json(library / "index.json", {
                "collections": {"daily": {"path": "daily/", "name": "日常", "count": 3, "aliases": ["Daily Pack"]}},
            })
            metadata = library / "daily" / "meta.json"
            entries = {
                "wave": {"description": "挥手", "image_url": "", "tags": ["招呼"], "aliases": ["Signal"]},
                "laugh": {"description": "偷笑", "image_url": "", "alias": "乐"},
                "old": {"description": "点头", "image_url": ""},
            }
            write_json(metadata, entries)
            with patch.object(server, "LIBRARY", library), \
                 patch.object(server, "manage_conversation", side_effect=OSError("offline")):
                async with Client(server.create_server(root / "data")) as client:
                    state = (await client.call_tool("chat_load_state", {"include_threads": False})).structured_content
                    items = (await client.call_tool("chat_get_sticker", {"action": "list"})).structured_content["stickers"]
                    detail = (await client.call_tool("chat_get_sticker", {
                        "action": "details", "sticker_id": "wave",
                    })).structured_content["sticker"]
                    self.assertEqual(items, state["stickers"])
                    self.assertEqual(items[0], detail)
                    self.assertEqual(detail["tags"], ["招呼"])
                    self.assertEqual(detail["aliases"], ["Signal", "Daily Pack"])
                    self.assertEqual(items[1]["aliases"], ["乐", "Daily Pack"])
                    self.assertNotIn("tags", items[2])
                    old_detail = (await client.call_tool("chat_get_sticker", {
                        "action": "details", "sticker_id": "old",
                    })).structured_content["sticker"]
                    self.assertEqual(old_detail["tags"], [])

                    entries["wave"].update(tags=["问好"], aliases=["Hello"])
                    write_json(metadata, entries)
                    changed = (await client.call_tool("chat_load_state", {
                        "include_threads": False, "state_after": state["state_revision"],
                    })).structured_content
                    self.assertNotEqual(changed["state_revision"], state["state_revision"])
                    self.assertEqual(changed["stickers"][0]["tags"], ["问好"])
                    self.assertEqual(changed["stickers"][0]["aliases"], ["Hello", "Daily Pack"])

    async def test_conversation_search_reads_old_messages_and_honors_list_scope(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            ts = "2025-05-01T12:00:00Z"
            threads = [
                {"id": "home", "preview": "新会话", "project_id": "one"},
                {"id": "release", "preview": "RELEASE 版本", "project_id": "one"},
                {"id": "old", "preview": "已归档", "project_id": "one", "archived": True},
                {"id": "other", "preview": "RELEASE 版本", "project_id": "two"},
            ]
            for item in threads:
                item["updated_at"] = ts
            oldest = {"id": "earliest", "sender": "user", "ts": ts,
                      "text": "前情" * 80 + " [PR]\n版本排查 " + "收尾" * 80}
            newest = {**oldest, "id": "later", "text": "[pr] 版本已确认"}
            fillers = [{**oldest, "id": str(i), "text": "常规检查"} for i in range(90)]
            write_json(root / "threads" / "release.json", [oldest, newest, *fillers])
            write_json(root / "threads" / "old.json", [{**newest, "id": "archived-match"}])
            write_json(root / "threads" / "other.json", [{**newest, "id": "other-project"}])
            with patch.object(server, "manage_conversation", return_value=threads):
                async with Client(server.create_server(root)) as client:
                    async def search(query, **args):
                        return (await client.call_tool("chat_search_conversations", {
                            "query": query, "conversation_id": "home", **args,
                        })).structured_content

                    title = await search("release 版本")
                    self.assertEqual([row["id"] for row in title["matches"]], ["release"])
                    self.assertNotIn("message_id", title["matches"][0])

                    first = await search("[pr] 版本", limit=1)
                    self.assertEqual(first["matches"][0]["message_id"], "later")
                    self.assertEqual(first["next_offset"], 1)
                    second = await search("[pr] 版本", limit=1, offset=first["next_offset"])
                    match, = second["matches"]
                    self.assertEqual((match["id"], match["message_id"], match["message_ts"]), ("release", "earliest", ts))
                    self.assertTrue(match["excerpt"].startswith("…"))
                    self.assertIn("[PR] 版本排查", match["excerpt"])
                    self.assertIsNone(second["next_offset"])

                    archived = await search("[pr] 版本", archived=True)
                    self.assertEqual([row["message_id"] for row in archived["matches"]], ["archived-match"])
                    self.assertEqual((await search(" \t "))["matches"], [])
                    self.assertEqual((await search("pr 绝无此字"))["matches"], [])
                    with self.assertRaises(ToolError):
                        await search("pr", offset=-1)

    async def test_conversation_search_uses_local_history_without_host_and_does_not_reconcile_it(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            native_id = "0e614865-456e-4911-8471-5b01014b57c0"
            path = root / "threads" / (native_id + ".json")
            write_json(path, [{"id": "one", "text": "离线草稿", "ts": "2025-05-01T12:00:00Z"}])
            with patch.object(server, "HOST_CONVERSATIONS", root / "host" / "conversations"), \
                 patch.object(server, "manage_conversation", side_effect=OSError("offline")) as manage:
                async with Client(server.create_server(root)) as client:
                    args = {"query": "离线"}
                    offline = (await client.call_tool("chat_search_conversations", args)).structured_content
                    self.assertTrue(any(row.get("message_id") == "one" for row in offline["matches"]))
                    manage.reset_mock(side_effect=True)
                    manage.return_value = []
                    online = (await client.call_tool("chat_search_conversations", args)).structured_content
                    self.assertEqual(online["matches"], [])
                    manage.assert_called_once_with(root, "list")
                    self.assertTrue(path.is_file())
