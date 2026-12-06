"""Exercise conditional polling through the same MCP entry point used by the panel."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import IsolatedAsyncioTestCase, main
from unittest.mock import patch

from fastmcp import Client
import server
from codex_diff import CodexDiffs, patch_files


class StatePollTest(IsolatedAsyncioTestCase):
    async def test_idle_disk_reads_payload_and_independent_diff(self):
        with TemporaryDirectory() as directory:
            data = Path(directory)
            path = server.thread_path(data, "panel")
            rows = [dict(id=str(i), sender="user", ts="2026-01-01T00:00:00Z", text="x" * 256)
                    for i in range(10000)]
            rows[-1].update(sender="codex", codex={"job_id": "job", "thread_id": "child", "done": False})
            server.write_history(path, rows)
            args = dict(conversation_id="panel", include_threads=False, include_votes=True)
            with (patch.object(server, "LIBRARY", data / "stickers"),
                  patch.object(server, "HOST_CONVERSATIONS", data / "host")):
                async with Client(server.create_server(data, host_config=data / "config.json")) as client:
                    async def load(**options):
                        return (await client.call_tool("chat_load_state", args | options)).structured_content

                    full = await load()
                    self.assertEqual(len(full["messages"]), 80)
                    cursor = dict(state_after=full["state_revision"], diff_after=full["diff_cursor"])
                    with patch.object(server, "read_history", wraps=server.read_history) as reads:
                        for _ in range(5):
                            idle = await load(**cursor)
                            self.assertTrue(idle["messages_unchanged"])
                            self.assertEqual(idle["messages"], [])
                            self.assertNotIn("stickers", idle)
                        reads.assert_not_called()

                        diff = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n"
                        CodexDiffs(data).replace("panel", rows[-1]["id"], patch_files(diff))
                        delta = await load(**cursor)
                        self.assertTrue(delta["messages_unchanged"])
                        self.assertEqual(delta["codex_diffs"][rows[-1]["id"]]["added"], 1)
                        reads.assert_not_called()

                    # A sidecar can atomically replace an equal-length file between two polls.
                    rows[0]["text"] = "y" * 256
                    server.write_history(path, rows)
                    changed = await load(**cursor)
                    self.assertNotIn("messages_unchanged", changed)
                    self.assertNotEqual(full["state_revision"], changed["state_revision"])
                    page = await load(before_id="1", **cursor)
                    self.assertEqual(page["messages"][0]["text"], rows[0]["text"])
                    size = lambda value: len(json.dumps(value, ensure_ascii=False).encode())
                    print(f"10000 rows, 5 idle polls: 0 history reads, {size(full)} -> {size(idle)} payload bytes")


if __name__ == "__main__":
    main()
