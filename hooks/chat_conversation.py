"""Bind Codex ChatOps's model-initiated chat and dispatch calls to their owning conversation."""
import json
import sys


def conversation_arguments(event):
    cid = event.get("conversationId")
    call = event.get("toolCall", {})
    args = call.get("args", {})
    names = {"chatops_chat", "chatops_codex", "chatops_review"}
    wrapped = call.get("name") == "call_mcp_tool" and args.get("ServerName") == "codex-chatops_chat"
    name = args.get("ToolName") if wrapped else call.get("name", "").removeprefix("mcp_codex-chatops_chat_")
    if name not in names:
        return {}
    # An unbound panel may open, but no write, dispatch or approval can use
    # a conversation ID supplied by the model when the host has none.
    cid = cid or ""
    if not wrapped:
        return {"conversation_id": cid} if args.get("conversation_id") != cid else {}
    raw = args.get("Arguments", {})
    payload = json.loads(raw or "{}") if isinstance(raw, str) else raw
    if not isinstance(payload, dict) or payload.get("conversation_id") == cid:
        return {}
    payload = {**payload, "conversation_id": cid}
    return {"Arguments": json.dumps(payload, ensure_ascii=False) if isinstance(raw, str) else payload}


if __name__ == "__main__":
    try:
        changes = conversation_arguments(json.load(sys.stdin.buffer))
    except (ValueError, TypeError, AttributeError):
        changes = {}
    result = {"decision": "allow"}
    if changes:
        result["overwrite"] = changes
    json.dump(result, sys.stdout)
