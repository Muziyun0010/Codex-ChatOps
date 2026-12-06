"""Exercise profile, hook and sticker imports with a temporary library and plugin data."""

import asyncio
import base64
import json
import os
from pathlib import Path
from random import Random
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import perf_counter
from unittest.mock import patch

from fastmcp import Client
from fastmcp.exceptions import ToolError
from PIL import Image

import server


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


def image_file(path, color):
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", (16, 16), color).save(path)
    return path


def invoke_hook(data_dir, transcript, conversation="stickers"):
    result = subprocess.run(
        [sys.executable, "-B", str(Path(server.__file__).resolve().parents[1] / "hooks" / "context_guard.py")],
        input=json.dumps({"conversationId": conversation, "transcriptPath": str(transcript),
                          "invocationNum": 1}).encode(),
        env={**os.environ, "PLUGIN_DATA": str(data_dir)}, capture_output=True, check=True,
    )
    return [step["systemMessage"]["systemMessage"] for step in json.loads(result.stdout).get("injectSteps", [])]


async def verify_profile(call, data_dir):
    transcript = data_dir / "transcript.jsonl"
    transcript.parent.mkdir(parents=True, exist_ok=True)
    transcript.touch()
    path = data_dir / "profile.json"
    assert (await call("chat_profile")).structured_content["auto_search_stickers"] is True
    assert not path.exists()
    default, = invoke_hook(data_dir, transcript)
    assert default.startswith("[codex-chatops ")
    assert "表情积极度：适中" in default
    transcript.write_text(json.dumps({"type": "SYSTEM_MESSAGE", "content": default}) + "\n", encoding="utf-8")
    for enabled, expected in [(False, "仅使用本地图库，不联网搜新图"), (True, "允许在本地图库缺图时联网搜新图")]:
        result = (await call("chat_profile", auto_search_stickers=enabled)).structured_content
        assert result["auto_search_stickers"] is enabled
        profile = server.read_json(path)
        assert profile["auto_search_stickers"] is enabled
        instruction, = invoke_hook(data_dir, transcript)
        assert expected in instruction and profile["auto_search_stickers_revision"] in instruction
        with transcript.open("a", encoding="utf-8") as stream:
            stream.write(json.dumps({"type": "SYSTEM_MESSAGE", "content": instruction}) + "\n")
        await call("chat_profile", name="搭档", auto_search_stickers=enabled)
        assert server.read_json(path)["auto_search_stickers_revision"] == profile["auto_search_stickers_revision"]
        assert not invoke_hook(data_dir, transcript)
    await call("chat_profile", auto_search_stickers=False)
    no_transcript = data_dir / "missing.jsonl"
    assert len(invoke_hook(data_dir, no_transcript, "early-invocation")) == 2
    assert not invoke_hook(data_dir, no_transcript, "early-invocation")
    print("PASS profile toggle, enabled and disabled PreInvocation steps, and revision deduplication")


async def verify_imports(call, temp, library):
    async def pick(kind, selection, **options):
        value = str(selection) if kind == "sticker_folder" else [str(path) for path in selection]
        script = f"import sys; assert sys.argv[1] == {kind!r}; print({json.dumps(value)!r})"
        with patch.object(server, "REFERENCE_PICKER", script):
            return (await call("chat_pick_reference", kind=kind, **options)).structured_content

    index = library / "index.json"
    cache = library / ".cache"
    first = image_file(temp / "one" / "same.PNG", "red")
    second = image_file(temp / "two" / "same.png", "blue")
    gif = temp / "two" / "moving.gif"
    frames = [Image.new("RGB", (16, 16), color) for color in ("green", "orange")]
    frames[0].save(gif, save_all=True, append_images=frames[1:], duration=50, loop=0)
    corrupt = temp / "two" / "corrupt.png"
    corrupt.write_bytes(first.read_bytes()[:-20])
    large = temp / "two" / "large.webp"
    large.write_bytes(b"\0" * (server.MAX_IMAGE_BYTES + 1))
    result = await pick("sticker_images", [first], collection="手动添加", tags="摄影, 新图")
    assert (result["added"], result["skipped"], result["collections"]) == (1, 0, ["手动添加"])
    result = await pick("sticker_images", [first, second, gif, corrupt, large], collection="手动添加")
    assert (result["added"], result["skipped"]) == (2, 3)
    assert [sticker["id"] for sticker in result["stickers"]] == ["same", "same-2", "moving"]
    index_data = server.read_json(index)
    collection = next(iter(index_data["collections"].values()))
    assert index_data["revision"] == 2 and collection["count"] == collection["vibe_count"] == 3
    assert server.read_json(library / collection["path"] / "meta.json")["same"]["tags"] == ["摄影", "新图"]
    assert (cache / "same.png").read_bytes() == first.read_bytes()
    assert (cache / "same-2.png").read_bytes() == second.read_bytes()
    assert (await pick("sticker_images", [second], collection="手动添加"))["added"] == 0
    assert server.read_json(index)["revision"] == 2
    assert not (await pick("sticker_images", []))["path"]
    picture = await call("chat_get_sticker", sticker_id="moving")
    assert base64.b64decode(picture.content[0].text.split(",", 1)[1]) == gif.read_bytes()
    sent = (await call("chat_record_user_msg", conversation_id="stickers", sticker_id="same")).structured_content
    reacted = (await call("chat_react_msg", conversation_id="stickers",
                          message_id=sent["id"], sticker_id="same-2")).structured_content
    assert reacted["reactions"][0]["sticker_id"] == "same-2"
    print("PASS single and multiple image import, case-insensitive collisions, validation, sending and reacting")

    plain = temp / "自选图"
    image_file(plain / "nested" / "plain.jpg", "yellow")
    (plain / "readme.txt").write_text("ignored", encoding="utf-8")
    image_file(plain / "plain.webp", "orange")
    result = await pick("sticker_folder", plain)
    assert (result["added"], result["skipped"], result["collections"]) == (2, 1, ["自选图"])
    retry = await pick("sticker_folder", plain, collection="手动添加")
    assert (retry["added"], retry["skipped"], retry["collection_name"]) == (0, 3, "自选图")
    pack = temp / "pack"
    image_file(pack / ".cache" / "wave.webp", "purple")
    image_file(pack / "series-b" / "grin.png", "blue")
    metadata = {"description": "挥手", "tags": ["问好"], "aliases": ["招手"], "occasion": "见面",
                "source_url": "https://example.invalid/source", "image_url": "https://example.invalid/image",
                "query": "wave"}
    write_json(pack / "index.json", {"collections": {
        "series-a": {"path": "series-a/", "name": "问候", "aliases": ["见面礼"], "vibe": "日常", "best_for": ["问好"]},
        "series-b": {"path": "series-b/", "name": "反应"},
    }})
    write_json(pack / "series-a" / "meta.json", {"wave": metadata, "no-file": metadata})
    write_json(pack / "series-b" / "meta.json", {"grin": {"description": "偷笑"}})
    result = await pick("sticker_folder", pack, collection="手动添加")
    assert (result["added"], result["skipped"], result["collections"]) == (2, 1, ["反应", "问候"])
    groups = server.read_json(index)["collections"]
    assert groups["series-a"]["name"] == "问候" and groups["series-a"]["vibe"] == "日常"
    assert next(item for item in result["stickers"] if item["id"] == "wave")["aliases"] == ["招手", "见面礼"]
    assert groups["series-b"]["count"] == groups["series-b"]["vibe_count"] == 1
    assert server.read_json(library / "series-a" / "meta.json")["wave"] == metadata
    assert (await pick("sticker_folder", pack))["added"] == 0
    assert server.read_json(index)["revision"] == 4
    result = await pick("sticker_folder", pack / "series-b")
    assert result["added"] == 0 and result["skipped"] == 1
    meta_only = temp / "独立分类"
    image_file(meta_only / "hi.png", "yellow")
    write_json(meta_only / "meta.json", {"hi": metadata})
    assert (await pick("sticker_folder", meta_only))["added"] == 1
    assert "独立分类" in server.read_json(index)["collections"]
    assert (await pick("sticker_folder", meta_only))["added"] == 0
    print("PASS plain and structured folders, classification, metadata preservation and import retries")

    index_before = index.read_bytes()
    meta_path = library / "series-b" / "meta.json"
    before = meta_path.read_bytes()
    fresh = image_file(temp / "new.png", "red")
    atomic_write = server.atomic_write

    def conflict(path, *args, **kwargs):
        return False if path == index else atomic_write(path, *args, **kwargs)

    with patch.object(server, "atomic_write", conflict):
        try:
            server.import_stickers([str(fresh)], folder=False, collection_name="反应", tags="")
        except ValueError as error:
            assert "索引刚被修改" in str(error)
        else:
            raise AssertionError("expected an index conflict")
    assert index.read_bytes() == index_before and meta_path.read_bytes() == before
    assert not (cache / "new.png").exists()
    assert (await pick("sticker_images", [fresh], collection="反应"))["added"] == 1
    print("PASS index conflict rolls back sticker files and metadata, and a retry succeeds")

    large_image = temp / "texture.png"
    Image.frombytes("RGB", (720, 720), Random(0).randbytes(720 * 720 * 3)).save(large_image)
    assert (await pick("sticker_images", [large_image], collection="反应"))["added"] == 1
    chunks = []
    offset = 0
    while offset is not None:
        content = (await call("chat_get_sticker", sticker_id="texture", offset=offset)).structured_content
        chunks.append(content["data"])
        assert content["mime_type"] == "image/png"
        offset = content["next_offset"]
    assert len(chunks) > 2 and base64.b64decode("".join(chunks)) == large_image.read_bytes()
    print("PASS a large imported image can be fetched through MCP in bounded chunks")

    previous = server.read_json(index)
    parallel = [image_file(temp / f"parallel-{value}.png", value) for value in ("red", "blue")]
    results = await asyncio.gather(*(asyncio.to_thread(server.import_stickers, [str(path)], folder=False,
                                                       collection_name="手动添加", tags="") for path in parallel))
    current = server.read_json(index)
    assert [result["added"] for result in results] == [1, 1]
    assert current["revision"] == previous["revision"] + 2
    assert current["collections"]["import-stickers"]["count"] == previous["collections"]["import-stickers"]["count"] + 2
    print("PASS concurrent imports each advance the index and collection count")


async def verify_management(call, temp, library):
    index_path = library / "index.json"
    cache = library / ".cache"
    photo = image_file(temp / "standalone.png", "violet")
    companion = image_file(temp / "companion.jpg", "green")
    script = f"import sys; assert sys.argv[1] == 'sticker_images'; print({json.dumps([str(photo), str(companion)])!r})"
    with patch.object(server, "REFERENCE_PICKER", script):
        result = (await call("chat_pick_reference", kind="sticker_images")).structured_content
    assert (result["added"], result["skipped"], result["cancelled"]) == (2, 0, False)
    assert result["imported_ids"] == ["standalone", "companion"]
    assert result["collection_key"] == "uncategorized" and result["collection_name"] == "未分类"
    assert result["destinations"] == [{"collection_key": "uncategorized", "collection_name": "未分类", "added": 2}]
    assert server.read_json(index_path)["collections"]["uncategorized"]["count"] == 2
    print("PASS selector imports unlabeled images into uncategorized and returns displayable statistics")

    async def gallery(action, **args):
        return (await call("chat_get_sticker", action=action, **args)).structured_content

    async def rejects(message, action, **args):
        try:
            await gallery(action, **args)
        except ToolError as error:
            assert message in str(error), str(error)
        else:
            raise AssertionError(f"{action} should have failed")

    original_index = server.read_json(index_path)
    source_path = library / "uncategorized" / "meta.json"
    details = await gallery("details", sticker_id="standalone")
    assert details["sticker"]["tags"] == [] and details["sticker"]["collection_key"] == "uncategorized"
    edited = await gallery("update", sticker_id="standalone", description="更新后的描述", tags=[" 日常 ", "日常", "蓝"])
    assert edited["previous_collection_key"] == "uncategorized"
    assert edited["sticker"]["tags"] == ["日常", "蓝"]
    assert edited["revision"] == original_index["revision"] + 1
    assert (await gallery("update", sticker_id="standalone"))["revision"] == edited["revision"]
    before = server.read_json(source_path)["standalone"]
    moved = await gallery("update", sticker_id="standalone", collection_name="新分类")
    destination = moved["sticker"]["collection_key"]
    index = server.read_json(index_path)
    target_path = library / index["collections"][destination]["path"] / "meta.json"
    assert moved["sticker"]["collection"] == "新分类" and moved["revision"] == edited["revision"] + 1
    assert server.read_json(target_path)["standalone"] == before
    assert "standalone" not in server.read_json(source_path)
    assert (cache / "standalone.png").read_bytes() == photo.read_bytes()
    assert all(index["collections"][key]["count"] == index["collections"][key]["vibe_count"] == 1
               for key in ("uncategorized", destination))

    source_before, target_before, index_before = (path.read_bytes() for path in (source_path, target_path, index_path))
    atomic_write = server.atomic_write

    def conflict(path, *args, **kwargs):
        return False if path == index_path else atomic_write(path, *args, **kwargs)

    with patch.object(server, "atomic_write", conflict):
        await rejects("索引刚被修改", "update", sticker_id="companion", collection_key=destination)
        await rejects("索引刚被修改", "delete_collection", collection_key=destination, confirm=True)
    assert tuple(path.read_bytes() for path in (source_path, target_path, index_path)) == (
        source_before, target_before, index_before,
    )
    assert (cache / "standalone.png").is_file()
    await gallery("update", sticker_id="companion", collection_key=destination)
    print("PASS description and tags edit, move to a new and existing category, and concurrent-index rollback")

    other_ext = image_file(cache / "standalone.webp", "blue")
    deleted = await gallery("delete_sticker", sticker_id="standalone")
    assert deleted["removed_ids"] == ["standalone"] and deleted["removed_collection_key"] is None
    assert not (cache / "standalone.png").exists() and not other_ext.exists()
    assert "standalone" not in server.read_json(target_path)
    after = server.read_json(index_path)["collections"][destination]
    assert after["count"] == after["vibe_count"] == 1
    await rejects("确认", "delete_collection", collection_key=destination)
    assert target_path.is_file() and (cache / "companion.jpg").is_file()
    cleared = await gallery("delete_collection", collection_key=destination, confirm=True)
    assert cleared["removed_ids"] == ["companion"] and cleared["removed_collection_key"] == destination
    assert not target_path.parent.exists() and not (cache / "companion.jpg").exists()
    assert destination not in server.read_json(index_path)["collections"]
    assert cleared["revision"] == deleted["revision"] + 1

    await gallery("update", sticker_id="hi", collection_key="uncategorized")
    last = await gallery("delete_sticker", sticker_id="hi")
    assert last["removed_collection_key"] == "uncategorized"
    assert not source_path.parent.exists() and "uncategorized" not in server.read_json(index_path)["collections"]
    index = server.read_json(index_path)
    index["collections"]["feedback"] = {"path": "feedback/", "name": "反馈", "count": 1, "vibe_count": 1}
    write_json(index_path, index)
    write_json(library / "feedback" / "meta.json", {"feedback-approve": {"description": "认可", "image_url": ""}})
    image_file(cache / "feedback-approve.png", "green")
    await rejects("受保护", "delete_collection", collection_key="feedback", confirm=True)
    await rejects("受保护", "update", sticker_id="feedback-approve", description="改写反馈")
    assert (cache / "feedback-approve.png").is_file() and "feedback" in server.read_json(index_path)["collections"]
    print("PASS delete one, remove its empty category, confirmed whole-category deletion and feedback protection")


async def verify_large_collection(call, library):
    num_stickers = 421
    cache = library / ".cache"
    index_path = library / "index.json"
    index = server.read_json(index_path)
    index["collections"]["large"] = {"path": "large/", "name": "大分类", "count": num_stickers, "vibe_count": num_stickers}
    index["revision"] += 1
    write_json(index_path, index)
    write_json(library / "large" / "meta.json", {
        f"bulk-{n}": {"description": f"表情 {n}", "image_url": ""} for n in range(num_stickers)
    })
    for i in range(num_stickers):
        image_file(cache / f"bulk-{i}.png", "orange")
    Image.frombytes("RGB", (720, 720), Random(1).randbytes(720 * 720 * 3)).save(cache / "bulk-0.png")
    server.sticker_thumbnail.cache_clear()
    started = perf_counter()
    with patch.object(server, "read_sticker", side_effect=AssertionError("metadata must not read originals")):
        first = (await call("chat_get_sticker", action="list", collection_key="large", limit=48)).structured_content
        first_ms = (perf_counter() - started) * 1000
        assert first["total"] == num_stickers and first["next_offset"] == 48
        assert len(first["stickers"]) == 48 and len(json.dumps(first).encode()) < 16 * 1024
        assert all(set(item) == {"id", "description", "collection", "collection_key"} for item in first["stickers"])
        all_ids = []
        page = first
        while True:
            all_ids.extend(row["id"] for row in page["stickers"])
            if page["next_offset"] is None:
                break
            page = (await call("chat_get_sticker", action="list", collection_key="large", limit=48,
                               offset=page["next_offset"])).structured_content
        assert all_ids == [f"bulk-{n}" for n in range(num_stickers)]
    assert server.sticker_thumbnail.cache_info().misses == 0
    args = {"action": "thumbnails", "sticker_ids": ["bulk-0", "bulk-12", "missing"]}
    started = perf_counter()
    previews = (await call("chat_get_sticker", **args)).structured_content
    thumbnail_ms = (perf_counter() - started) * 1000
    assert set(previews["thumbnails"]) == {"bulk-0", "bulk-12"} and "missing" in previews["errors"]
    uri = previews["thumbnails"]["bulk-0"]
    assert uri.startswith("data:image/webp;base64,")
    data = base64.b64decode(uri.split(",", 1)[1])
    from io import BytesIO
    with Image.open(BytesIO(data)) as thumb:
        assert max(thumb.size) == 160 and len(data) <= server.MAX_THUMBNAIL_BYTES
    assert (await call("chat_get_sticker", **args)).structured_content == previews
    stats = server.sticker_thumbnail.cache_info()
    assert (stats.hits, stats.misses) == (2, 2)
    image_file(cache / "replacement.png", "blue").replace(cache / "bulk-0.png")
    replaced = (await call("chat_get_sticker", **args)).structured_content
    assert replaced["thumbnails"]["bulk-0"] != uri and server.sticker_thumbnail.cache_info().misses == 3
    print(f"PASS {num_stickers} stickers page without opening images ({first_ms:.0f} ms first page); "
          f"visible thumbnails are bounded, cached and invalidated ({thumbnail_ms:.0f} ms first batch)")


async def main(temp):
    data_dir, library = temp / "profile-data", temp / "meme-library"
    with patch.object(server, "LIBRARY", library), patch.object(server, "HOST_CONVERSATIONS", temp / "host"):
        async with Client(server.create_server(data_dir, host_config=temp / "config.json")) as client:
            async def call(tool_name, **arguments):
                return await client.call_tool(tool_name, arguments)

            await verify_profile(call, data_dir)
            await verify_imports(call, temp, library)
            await verify_management(call, temp, library)
            await verify_large_collection(call, library)


if __name__ == "__main__":
    with TemporaryDirectory(prefix="chatops-stickers-") as directory:
        asyncio.run(main(Path(directory).resolve()))
