"""Locate and confirm Antigravity conversation-only rewinds against its committed history."""

import json
import re
import sqlite3
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from time import time

from host_conversations import host_call


def _varint(data, pos):
    result = 0
    for shift in range(0, 70, 7):
        if pos >= len(data):
            break
        byte = data[pos]
        pos += 1
        result |= (byte & 127) << shift
        if byte < 128:
            return result, pos
    raise ValueError("反重力记录的编码无法识别。")


def _fields(data):
    """Read the few scalar fields needed from a SQLite protobuf payload."""
    pos = 0
    while pos < len(data):
        key, pos = _varint(data, pos)
        number, wire = divmod(key, 8)
        if wire == 0:
            value, pos = _varint(data, pos)
        else:
            if wire == 2:
                size, pos = _varint(data, pos)
            elif wire in (1, 5):
                size = 8 if wire == 1 else 4
            else:
                raise ValueError("反重力记录的格式无法识别。")
            if pos + size > len(data):
                raise ValueError("反重力记录不完整。")
            value, pos = data[pos:pos + size], pos + size
        yield number, value


def _trajectory(db, conversation):
    rows = db.execute("SELECT trajectory_id FROM trajectory_meta WHERE cascade_id = ? LIMIT 2",
                      (conversation,)).fetchall()
    return rows[0][0] if len(rows) == 1 else None


def _input(idx, payload, metadata):
    step = dict(_fields(payload or b""))
    user = dict(_fields(step.get(19, b"")))
    meta = dict(_fields(metadata or b""))
    raw = user.get(2) or user.get(1)
    stamp = dict(_fields(meta.get(1, b"")))
    if not raw or not stamp or meta.get(3, 4) != 4:  # USER_EXPLICIT
        return None
    native_id = user.get(19, b"").decode() or f"{idx}-{stamp.get(1, 0)}-{stamp.get(2, 0)}"
    return idx, raw.decode().replace("\r\n", "\n").strip(), stamp.get(1, 0) + stamp.get(2, 0) / 1e9, native_id, bool(user.get(6))


def _parents(db, conversation):
    cutoffs = {}
    for (data,) in db.execute("SELECT data FROM parent_references ORDER BY idx DESC"):
        ref = dict(_fields(data))
        if ref.get(6, conversation.encode()) != conversation.encode() or ref.get(5, 2) != 2:
            break
        step = ref.get(2, 0)
        if step >= 1 << 63:
            step -= 1 << 64
        cutoff = min(cutoff, step) if cutoffs else step
        cutoffs[ref[1].decode()] = cutoff
    return cutoffs


def _anchored_groups(history, wire_text):
    groups = {}
    for i, row in enumerate(history):
        anchor = row.get("_native_before")
        if anchor and row["sender"] == "user":
            groups.setdefault(anchor["group"], []).append(i)
    by_text = {}
    for indices in groups.values():
        prompt = "\n\n".join(wire_text(history[i]) for i in indices)
        by_text.setdefault(prompt, []).append(indices)
    return by_text


def _matching_groups(groups, history, turn, trajectory, parents):
    idx, prompt, created, native_id = turn[:4]
    matches = []
    for indices in groups.get(prompt, []):
        row = history[indices[0]]
        if row.get("_native_turn", {}).get("id") not in (None, native_id):
            continue
        a = row["_native_before"]
        if (idx > a["after"] and (a["trajectory"] == trajectory or idx <= parents.get(a["trajectory"], -1))
                and -1 <= created - datetime.fromisoformat(row["ts"]).timestamp() <= 30):
            matches.append(indices)
    return matches


def sync_inputs(path, history, wire_text, strip_feedback, make_user, since, previous, *, rescan=False, queued=None, mutable_history=None):
    """Reconcile the plugin's rows against one committed snapshot of the selected conversation."""
    conversation = path.stem
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=0)) as db:
        db.execute("BEGIN")
        trajectory = _trajectory(db, conversation)
        if not trajectory:
            return None, False
        head = db.execute("SELECT max(idx) FROM steps WHERE step_type=14").fetchone()[0]
        if not rescan and previous and (trajectory, head) == previous[:2]:
            if queued is None:
                queued = any(r.get("_native_turn", {}).get("queued") for r in history)
            if not queued:
                return previous, False
        if mutable_history is not None:
            history = mutable_history()
        parents = _parents(db, conversation)
        version = trajectory, head, next(iter(parents.values()), None)
        rewind_ids = set(previous[3]) if previous and previous[0] == trajectory else set()
        groups = _anchored_groups(history, wire_text)
        links = {r["_native_turn"]["id"]: r["_native_turn"] for r in history
                 if r["sender"] == "user" and r.get("_native_turn", {}).get("id")}
        positions = {r["id"]: i for i, r in enumerate(history)}
        def retained_start(branch, step):
            return min(step, parents[branch] + 1) if branch in parents else step

        starts = [retained_start(a["trajectory"], a["after"] + 1) for r in history if (a := r.get("_native_before"))]
        starts.extend(retained_start(link["trajectory"], link["step"]) for link in links.values())
        floor = min(starts, default=0)
        # Don't backfill pre-plugin messages into a pre-existing history or resurrect a cleared panel.
        if history and not starts:
            since = max(since, datetime.fromisoformat(history[0]["ts"]).timestamp())
        active = []
        for idx, payload, metadata in db.execute(
                "SELECT idx,step_payload,metadata FROM steps WHERE step_type=14 AND idx>=? ORDER BY idx", (floor,)):
            turn = _input(idx, payload, metadata)
            if turn and turn[2] >= since:
                active.append((idx, strip_feedback(turn[1]), *turn[2:]))
        # A duplicated prompt can be bound only if the native turn and the panel send identify each other.
        candidates = [_matching_groups(groups, history, turn, trajectory, parents) for turn in active]
        claimed = {}
        for matches in candidates:
            for group in matches:
                key = group[0]
                claimed[key] = claimed.get(key, 0) + 1
        changed = False
        additions = []
        turn_states = {t[3]: (t[0], t[4]) for t in active}
        for (idx, prompt, created, native_id, queued), matches in zip(active, candidates):
            if not native_id or native_id in links:
                continue
            indices = matches[0] if len(matches) == 1 and claimed[matches[0][0]] == 1 else []
            if not indices:
                # Model-echoed rows from an older panel have no send anchor.
                for i, row in enumerate(history):
                    if (row["sender"] == "user" and not row.get("_native_turn") and wire_text(row) == prompt
                            and abs(created - datetime.fromisoformat(row["ts"]).timestamp()) <= 600):
                        ids = _acknowledged_bubbles(db, conversation, idx, row["id"])
                        if ids and all(key in positions for key in ids):
                            indices = [positions[key] for key in ids]
                            break
            link = {"trajectory": trajectory, "step": idx, "id": native_id}
            if queued:
                link["queued"] = True
            if indices:
                for i in indices:
                    history[i]["_native_turn"] = link
            elif matches:
                continue  # Keep separate panel bubbles intact while their host receipt is ambiguous.
            else:
                row = make_user(prompt)
                if row is None:
                    continue
                row.update(id="native-" + native_id, ts=datetime.fromtimestamp(created, UTC).isoformat(timespec="microseconds"),
                           _native_turn=link)
                additions.append(row)
            changed = True
        retired = set()
        for i, row in enumerate(history):
            owner = positions.get(row.get("_native_reply_to"))
            if owner is not None and (source := history[owner].get("_native_turn")):
                row["_native_turn"] = source
                del row["_native_reply_to"]
                changed = True
            link = row.get("_native_turn", {})
            current = turn_states.get(link.get("id"))
            if current and current != (link["step"], bool(link.get("queued"))):
                row["_native_turn"] = {**link, "step": current[0], "queued": current[1]}
                changed = True
            if link.get("id") not in turn_states and (link.get("queued") or
                    (link.get("trajectory") in parents and link["step"] > parents[link["trajectory"]])):
                retired.add(i)
                if row["sender"] == "user" and version[2] is not None and link.get("step") == version[2] + 1 and link["trajectory"] in parents:
                    rewind_ids.add(row["id"])
        # For legacy panel sends predating native IDs, use the archived transcript only to confirm
        # removal from an old branch. It must never supply the step for a native rewind request.
        abandoned = {prompt: [g for g in gs if (a := history[g[0]]["_native_before"])["trajectory"] in parents
                              and a["after"] <= parents[a["trajectory"]]
                              and not any(history[i].get("_native_turn") for i in g)]
                     for prompt, gs in groups.items()}
        abandoned = {text: gs for text, gs in abandoned.items() if gs}
        if abandoned:
            log = path.parent.parent / "brain" / conversation / ".system_generated" / "logs" / "transcript.jsonl"
            try:
                with log.open("rb") as stream:
                    for line in stream:
                        if b'"USER_INPUT"' not in line:
                            continue
                        event = json.loads(line)
                        if event.get("source") != "USER_EXPLICIT" or event.get("type") != "USER_INPUT":
                            continue
                        body = event.get("content", "").partition("\n</USER_REQUEST>")[0].removeprefix("<USER_REQUEST>\n")
                        gs = abandoned.get(body, [])
                        found = [g for g in gs if event.get("step_index") == parents[history[g[0]]["_native_before"]["trajectory"]] + 1
                                 and event["step_index"] > history[g[0]]["_native_before"]["after"]
                                 and abs(datetime.fromisoformat(event["created_at"]).timestamp()
                                         - datetime.fromisoformat(history[g[0]]["ts"]).timestamp()) < 1]
                        if len(found) == 1:
                            retired.update(found[0])
                            if event["step_index"] == version[2] + 1:
                                rewind_ids.update(history[i]["id"] for i in found[0])
            except (OSError, ValueError, TypeError, KeyError):
                pass
        # A pending native rewind commits its entire recorded range atomically in finish_recall.
        retired = {i for i in retired if history[i].get("_recall", {}).get("state") not in ("working", "submitted", "cancelled")}
        if retired:
            retired.update(i for i, r in enumerate(history) if positions.get(r.get("_native_reply_to")) in retired)
            history[:] = [r for i, r in enumerate(history) if i not in retired]
        if additions:
            history.extend(additions)
            history.sort(key=lambda r: r["ts"])
        # Panel save times and native commit times can disagree. Keep local-only rows in their
        # slots, and order confirmed turns by host step, with each turn's bubbles before its replies.
        slots = [i for i, r in enumerate(history) if (link := r.get("_native_turn"))
                 and (link["trajectory"] == trajectory or link["step"] <= parents.get(link["trajectory"], -1))]
        ordered = sorted((history[i] for i in slots), key=lambda r: (r["_native_turn"]["step"], r["sender"] != "user"))
        for i, row in zip(slots, ordered):
            if history[i] is not row:
                history[i] = row
                changed = True
        return (*version, tuple(sorted(rewind_ids))), bool(changed or retired)


def _acknowledged_bubbles(db, conversation, step, message_id):
    # Antigravity persists chatops_chat's MCP result in the tool step of the same user turn.
    rows = db.execute("""SELECT step_payload FROM steps WHERE step_type = 132 AND idx > ?
                         AND idx < coalesce((SELECT min(idx) FROM steps WHERE step_type = 14 AND idx > ?), 2147483647)
                         AND instr(step_payload, ?) > 0""", (step, step, message_id.encode()))
    for (payload,) in rows:
        call = list(_fields(dict(_fields(payload)).get(140, b"")))
        args = [dict(_fields(part)) for number, part in call if number == 1]
        if not any(a.get(1) == b"ToolName" and a.get(2) == b"chatops_chat" for a in args):
            continue
        data = dict(call).get(2, b"")
        for field in (6, 2):
            data = dict(_fields(data)).get(field, b"")
        result = dict(_fields(data))
        if result.get(1) != b"codex-chatops_chat":
            continue
        resource = dict(_fields(result.get(8, b"")))
        if resource.get(1) != b"ui://codex-chatops/app.html":
            continue
        state = json.loads(resource.get(2, b"{}")).get("structuredContent", {})
        ids = state.get("user_message_ids", [])
        if state.get("conversation_id") == conversation and message_id in ids:
            return ids
    return []


def locate_turn(db_path, history, target, wire_text, strip_feedback, trajectory):
    """Match the complete host user input, including bubbles delivered in a single batch."""
    message = history[target]
    text = wire_text(message)
    positions = {r["id"]: i for i, r in enumerate(history)}
    groups = _anchored_groups(history, wire_text)
    matches = []
    saw_prompt = False
    with closing(sqlite3.connect(db_path.as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("BEGIN")
        if not trajectory or _trajectory(db, db_path.stem) != trajectory:
            raise ValueError("会话已变化，请刷新后再撤回。")
        # USER_INPUT = 14. Match the input field itself, never a quotation in tool output or context.
        head = db.execute("SELECT max(idx) FROM steps WHERE step_type = 14").fetchone()[0]
        parents = _parents(db, db_path.stem)
        for idx, payload, meta in db.execute(
                "SELECT idx, step_payload, metadata FROM steps WHERE step_type = 14 AND instr(step_payload, ?) > 0",
                (text.encode(),)):
            turn = _input(idx, payload, meta)
            if not turn:
                continue
            if message.get("_native_turn", {}).get("id") and message["_native_turn"]["id"] != turn[3]:
                continue
            prompt = strip_feedback(turn[1])
            # Old bubbles can be identified by the IDs that Codex ChatOps acknowledged in the host's tool result.
            ids = _acknowledged_bubbles(db, db_path.stem, idx, message["id"])
            candidates = [[positions[i] for i in ids]] if ids and all(i in positions for i in ids) else []
            bound = _matching_groups(groups, history, (idx, prompt, *turn[2:]), trajectory, parents)
            if any(target in group for group in bound):
                saw_prompt = True
            if len(bound) == 1 and bound[0] not in candidates:
                candidates.append(bound[0])
            link = message.get("_native_turn", {})
            if turn[3] and link.get("id") == turn[3] and link.get("step") == idx:
                linked = [i for i, r in enumerate(history) if r["sender"] == "user" and r.get("_native_turn") == link]
                if linked not in candidates:
                    candidates.append(linked)
            for indices in candidates:
                if (indices and target in indices and indices == list(range(indices[0], indices[-1] + 1))
                        and all(history[i]["sender"] == "user" for i in indices)
                        and prompt == "\n\n".join(wire_text(history[i]) for i in indices)):
                    position = {"queued_input": turn[3]} if turn[4] else {"step": idx - 1, "head": head}
                    matches.append((position, indices[0], indices[-1]))
    if not matches and not saw_prompt and message.get("_native_before", {}).get("trajectory") == trajectory:
        group = [i for i, r in enumerate(history) if r.get("_native_before") == message["_native_before"]]
        if group == list(range(group[0], group[-1] + 1)):
            return {"trajectory": trajectory, "queued_input": ""}, group[0], group[-1]
    if len(matches) != 1:
        raise ValueError("无法唯一对应反重力里的原消息，已保留会话。")
    position, start, end = matches[0]
    return {"trajectory": trajectory, **position}, start, end


def rewind_state(path, request):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("BEGIN")
        trajectory = _trajectory(db, path.stem)
        if trajectory == request["trajectory"]:
            head = db.execute("SELECT max(idx) FROM steps WHERE step_type = 14").fetchone()[0]
            return "ready" if head == request["head"] else "changed"
        if trajectory:
            row = db.execute("SELECT data FROM parent_references ORDER BY idx DESC LIMIT 1").fetchone()
            if row:
                ref = dict(_fields(row[0]))
                if (ref.get(1) == request["trajectory"].encode() and ref.get(2, 0) == request["step"] % (1 << 64)
                        and ref.get(6, path.stem.encode()) == path.stem.encode()):
                    return "confirmed"
        return "changed"


def revert_conversation(conversation, step):
    host_call("RevertToCascadeStep", {"cascadeId": conversation, "stepIndex": step, "conversationOnly": True})


def recall_live_input(path, history, target, request, wire_text, strip_feedback):
    row = history[target]
    trajectory = request["trajectory"]
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        if _trajectory(db, path.stem) != trajectory:
            raise ValueError("会话已变化，请刷新后再撤回。")
    offset = row.get("_native_before", {}).get("after", -1) + 1
    if request["queued_input"] and row.get("_native_turn"):
        offset = row["_native_turn"]["step"]
    groups = _anchored_groups(history, wire_text)
    found = []
    newest = 0
    head = None
    for _ in range(16):
        page = host_call("GetCascadeTrajectorySteps", {"cascadeId": path.stem, "stepOffset": offset,
                                                       "trajectoryVerbosity": 2}).get("steps", [])
        if not page:
            break
        for idx, step in enumerate(page, offset):
            user = step.get("userInput", {})
            if not user:
                continue
            stamp = step["metadata"]["createdAt"]
            instant = datetime.fromisoformat(stamp)
            created = instant.timestamp()
            newest, head = max(newest, created), idx
            prompt = strip_feedback((user.get("userResponse") or user.get("query") or "").replace("\r\n", "\n").strip())
            key = user.get("clientMessageId")
            if not key:
                fraction = re.search(r"\.(\d+)", stamp)
                nanos = int(fraction[1].ljust(9, "0")) if fraction else 0
                key = f"{idx}-{int(instant.replace(microsecond=0).timestamp())}-{nanos}"
            if request["queued_input"]:
                matched = key == request["queued_input"]
            else:
                matches = _matching_groups(groups, history, (idx, prompt, created, key), trajectory, {})
                matched = len(matches) == 1 and target in matches[0]
            if matched:
                found.append((idx, user.get("isQueuedMessage")))
        offset += len(page)
    else:
        raise ValueError("反重力的实时记录已变化，请刷新后再撤回。")
    if len(found) != 1:
        raise ValueError("反重力队列中无法确认这条消息，请刷新后查看。")
    if time() > request["expires"]:
        raise ValueError("撤回请求已过期，请重试。")
    idx, queued = found[0]
    if queued:
        host_call("DeleteQueuedUserInputStep", {"cascadeId": path.stem, "stepIndex": idx})
        return {"state": "cancelled", "removed": request["group"]}
    if request["queued_input"] or request["queue_only"] or newest > request["clicked"]:
        raise ValueError("反重力队列已变化，请刷新后查看。")
    revert_conversation(path.stem, idx - 1)
    candidates = set(request["removed"])
    removed = [r["id"] for r in history if r["id"] in candidates and r.get("_native_turn", {}).get("step", idx) >= idx]
    return {"state": "submitted", "step": idx - 1, "head": head, "removed": removed}
