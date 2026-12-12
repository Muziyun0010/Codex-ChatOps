"""Deliver queued Codex ChatOps messages inside the Antigravity sidecar's own session."""

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from time import monotonic
from watchfiles import Change, watch
from host_conversations import host_call
from storage import exclusive_file, lock_held
from task_records import chat_paths, task_path


USER_DELIVERY_TITLE = "Codex ChatOps · 用户消息"
SLASH_TOKEN = re.compile(r"[/／]([^\s/／@＠\\]+)(?:\s+|$)")
QUOTE_PREFIX = re.compile(r"(?:>[^\n]*\n)+\n")


def slash_commands(conversation_id, workspace_uris=None):
    if workspace_uris is None:
        metadata = host_call("GetConversationMetadata", {"conversationId": conversation_id}).get("metadata", {})
        workspace_uris = metadata.get("workspaceUris", [])
    request = {"workspaceUris": workspace_uris}
    if conversation_id:
        request["cascadeId"] = conversation_id
    else:
        model = host_call("GetCascadeModelConfigData", {})["defaultOverrideModelConfig"]["modelOrAlias"]
        request["cascadeConfig"] = {"plannerConfig": {"requestedModel": model}}
    return host_call("GetSlashCommands", request).get("commands", [])


def slash_message_items(conversation_id, text):
    quote = QUOTE_PREFIX.match(text)
    start = quote.end() if quote else 0
    tokens = []
    while match := SLASH_TOKEN.match(text, start):
        tokens.append(match)
        start = match.end()
    if not tokens:
        return None

    definitions = {definition["info"]["name"]: definition for definition in slash_commands(conversation_id)
                   if definition.get("info", {}).get("name")}
    items = []
    end = 0
    for match in tokens:
        definition = definitions.get(match[1])
        if definition is None:
            continue
        scope = {"info": definition["info"]}
        arguments = definition.get("arguments", [])
        values = {arg["name"]: arg["defaultValue"] for arg in arguments if "defaultValue" in arg}
        if any(arg.get("required") and not values.get(arg["name"]) for arg in arguments):
            # Commands that open an argument form require the host composer.
            raise ValueError("该斜杠命令需要在反重力主输入框填写参数。")
        if values:
            scope["argumentValues"] = values
        if end < match.start():
            items.append({"text": text[end:match.start()]})
        items.append({"item": {"slashCommand": scope}})
        end = match.start(1) + len(match[1])
    if not items:
        return None
    if end < len(text):
        items.append({"text": text[end:]})
    return items


def sender_online(data_dir):
    return lock_held(data_dir / ".sender.lock")


def agentapi_command():
    executable = shutil.which("agentapi")
    if not executable:
        raise RuntimeError("Antigravity did not provide agentapi to the sidecar.")
    path = Path(executable)
    if path.suffix.lower() not in {".bat", ".cmd"}:
        return [str(path)]
    # The Windows launcher forwards %* through cmd.exe. Invoke its executable
    # directly so quotes, percent signs and shell operators remain chat text.
    match = re.search(r'(?im)^\s*@?"([^"\r\n]+[\\/]language_server\.exe)"\s+agentapi\s+%\*\s*$',
                      path.read_text(encoding="utf-8-sig"))
    if not match or not Path(match[1]).is_file():
        raise RuntimeError("Cannot resolve the native Antigravity agentapi executable.")
    return [match[1], "agentapi"]


def send_to_agent(command, conversation_id, title, text):
    if title == USER_DELIVERY_TITLE:
        try:
            items = slash_message_items(conversation_id, text)
        except (OSError, ValueError, KeyError):
            return "failed"
        if items is not None:
            try:
                host_call("SendUserCascadeMessage", {"cascadeId": conversation_id, "items": items}, timeout=20)
            except (OSError, ValueError):
                return "unconfirmed"
            return "sent"
    args = [*command, "send-message", "--title=" + title, conversation_id, text]
    if os.name == "nt" and len(subprocess.list2cmdline(args).encode("utf-16-le")) >= 32767 * 2:
        return "too_long"
    try:
        result = subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, timeout=20,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except subprocess.TimeoutExpired:
        return "unconfirmed"
    except (OSError, ValueError):
        return "failed"
    if result.returncode == 0:
        return "sent"
    if re.search(rb"code = (NotFound|InvalidArgument|PermissionDenied|Unauthenticated|FailedPrecondition)\b", result.stdout):
        return "failed"
    return "unconfirmed"


def run_sender(data_dir, deliver_thread, config, enabled, conversations, handle_request, purge_missing, recover):
    if not enabled():
        return
    if not os.environ.get("ANTIGRAVITY_LS_ADDRESS") or not os.environ.get("ANTIGRAVITY_CSRF_TOKEN"):
        print("Start the codex-chatops/chat-sender sidecar from Antigravity.", file=sys.stderr)
        return
    try:
        command = agentapi_command()
    except (OSError, ValueError, RuntimeError) as exc:
        # Exit cleanly for a missing host prerequisite (restart policy is on-failure).
        print(f"Cannot start Codex ChatOps delivery: {exc}", file=sys.stderr)
        return
    threads = (data_dir / "threads").resolve()
    threads.mkdir(parents=True, exist_ok=True)
    tasks = task_path(data_dir, "").parent.resolve()
    tasks.mkdir(parents=True, exist_ok=True)
    config = config.resolve()
    annotations = conversations.parent / "annotations"
    host_dirs = [p for p in (conversations, annotations) if p.is_dir()]
    with exclusive_file(data_dir / ".sender.lock", blocking=False):
        # Register the OS watcher before the first backlog scan. Events that arrive
        # during the scan or an agentapi call will be in the next batch.
        startup = True
        next_recovery = 0
        retry_paths = set()
        for changes in watch(threads, tasks, config.parent, *host_dirs, recursive=False, watch_filter=None,
                             debounce=100, step=25, rust_timeout=500, yield_on_timeout=True):
            # The host owns process startup. A disabled sender should exit
            # normally even if the host has not stopped its process yet.
            # Keep the existing per-delivery authorization check for races
            # with an in-flight batch.
            if not enabled():
                return
            recovery_due = startup or monotonic() >= next_recovery
            if recovery_due:
                try:
                    recover(startup)
                except (OSError, ValueError, KeyError, RuntimeError) as error:
                    if startup:
                        raise
                    print(f"Codex receipt recovery: {error}", file=sys.stderr)
                next_recovery = monotonic() + 15
            if not startup and not changes and not (recovery_due and retry_paths):
                continue
            events = [(change, Path(name)) for change, name in changes]
            paths = {path for _, path in events}
            rescan = startup or config in paths
            startup = False
            annotation_ids = {p.stem for p in paths if p.parent == annotations and p.suffix == ".pbtxt"}
            native_changes = {path for change, path in events if change != Change.modified
                              and path.parent == conversations and path.suffix == ".db"}
            if annotation_ids or native_changes:
                os.utime(data_dir / ".sender.lock", None)
            paths.update(threads / (cid + ".json") for cid in annotation_ids)
            thread_paths = list(threads.iterdir()) if rescan else [p for p in paths if p.parent == threads]
            histories = chat_paths(data_dir) if rescan else sorted({
                threads / p.name for p in paths if p.parent in (threads, tasks) and p.suffix == ".json"
            })
            if recovery_due and retry_paths:
                histories = sorted(set(histories) | retry_paths)
            requests = [p for p in thread_paths if p.suffix == ".conversation" and p.is_file()]
            if (rescan or native_changes or requests) and enabled():
                if rescan:
                    missing = [p for p in histories if not (conversations / (p.stem + ".db")).exists()]
                else:
                    missing = [threads / (p.stem + ".json") for p in native_changes if not p.is_file()]
                for path in missing:
                    try:
                        purge_missing(path)
                    except (OSError, ValueError, KeyError) as error:
                        print(f"Cannot reconcile conversation {path.stem}: {error}", file=sys.stderr)
                for path in requests:
                    try:
                        handle_request(path)
                    except FileNotFoundError:
                        pass
            for path in histories:
                retry_paths.discard(path)
                try:
                    if deliver_thread(path, lambda title, text: send_to_agent(command, path.stem, title, text), enabled):
                        retry_paths.add(path)
                except FileNotFoundError:
                    continue
                except (ValueError, KeyError) as error:
                    print(f"Cannot read queued messages for {path.stem}: {error}", file=sys.stderr)
                except OSError as error:
                    # A failed write leaves either an unclaimed queue entry or an
                    # interrupted claim. The next pass never replays the latter.
                    retry_paths.add(path)
                    print(f"Codex delivery {path.stem}: {error}", file=sys.stderr)
