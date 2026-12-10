"""Persist Codex task events independently of the conversation transcript.

Dispatch, approval, terminal and control events retain stable IDs for the
sidebar projection. The terminal event, not a chat bubble, closes a job.
Callers serialize writes with the existing data-directory history lock.
"""
from pathlib import Path
import re

from storage import file_version, lock_held, read_rows, write_rows


def task_path(data_dir: Path, conversation: str) -> Path:
    return data_dir / "task-events" / f"{conversation}.json"


def task_path_for(chat_path: Path) -> Path:
    return task_path(chat_path.parent.parent, chat_path.stem)


def read_tasks(chat_path: Path) -> list[dict]:
    return read_rows(task_path_for(chat_path))


def write_tasks(chat_path: Path, events: list[dict]) -> None:
    write_rows(task_path_for(chat_path), events)


def chat_paths(data_dir: Path) -> list[Path]:
    """Union of conversations with messages or independent task events."""
    threads = data_dir / "threads"
    ids = {p.stem for p in threads.glob("*.json")}
    ids.update(p.stem for p in (data_dir / "task-events").glob("*.json"))
    return [threads / f"{cid}.json" for cid in sorted(ids)]


def timeline_version(chat_path: Path):
    return file_version(chat_path), file_version(task_path_for(chat_path))


def merge_timeline(chat: list[dict], tasks: list[dict]) -> list[dict]:
    # Preserve the host-reconciled chat order; only place task events at
    # their chronological positions. Do not mutate either domain.
    if not tasks:
        return list(chat)
    ordered = sorted(tasks, key=lambda row: row["ts"])
    result, cursor = [], 0
    for row in chat:
        while cursor < len(ordered) and ordered[cursor]["ts"] <= row["ts"]:
            result.append(ordered[cursor])
            cursor += 1
        result.append(row)
    result.extend(ordered[cursor:])
    return result


def read_timeline(chat_path: Path) -> list[dict]:
    return merge_timeline(read_rows(chat_path), read_tasks(chat_path))


def unfinished_dispatches(events):
    finished = {ref["job_id"] for row in events
                if (ref := row.get("codex", {})).get("done") and "job_id" in ref}
    return [row for row in events
            if (ref := row.get("codex", {})).get("job_id") and ref["job_id"] not in finished
            and not ref.get("done") and "request_id" not in ref]


def dispatch_owners(events):
    return frozenset(owner for row in unfinished_dispatches(events)
                     if (owner := row.get("_codex_owner")) and re.fullmatch(r"[0-9a-f]{32}", owner))


def owners_running(data_dir, owners, leases):
    for owner in owners:
        if owner not in leases:
            leases[owner] = lock_held(data_dir / ".codex-owners" / owner)
        if leases[owner]:
            return True
    return False


def migrate_task_records(data_dir: Path) -> None:
    """Move legacy task cards once, retaining every ID and receipt.

    Write the destination before removing the old records. If a process
    exits between writes, the next migration deduplicates by stable ID.
    An older live task owner must finish before its records can move.
    """
    for path in (data_dir / "threads").glob("*.json"):
        history = read_rows(path)
        task_ids = {row["id"]: row["codex"]["job_id"] for row in history
                    if row.get("codex", {}).get("job_id")}
        if not task_ids:
            continue
        events, messages = [], []
        for row in history:
            if row["id"] in task_ids:
                events.append(row)
            elif (job_id := task_ids.get(row.get("feedback", {}).get("message_id"))) and row.get("sender") == "user":
                events.append({**row, "_task_feedback": job_id})
            else:
                messages.append(row)
        if owners_running(data_dir, dispatch_owners(events), {}):
            raise RuntimeError("旧版 Codex 任务仍在运行，请结束任务后重新加载插件与后台投递。")
        existing = read_tasks(path)
        ids = {row["id"] for row in existing}
        write_tasks(path, sorted([*existing, *(row for row in events if row["id"] not in ids)],
                                 key=lambda row: row["ts"]))
        write_rows(path, messages)
