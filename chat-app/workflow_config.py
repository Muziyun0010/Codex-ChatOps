"""Persisted collaboration preferences, shared by MCP and the invocation hook."""
from hashlib import sha256
import json
from pathlib import Path


PRESET = Path(__file__).resolve().parents[1] / "presets" / "overseer.md"
MAX_INSTRUCTION_LENGTH = 20000
DEFAULTS = {
    "reply_target": "sidebar",
    "reviewer": "assistant",
    "instruction": None,
    "context_limit": 200000,
}


def validate_workflow(value: dict) -> dict:
    if not isinstance(value, dict):
        raise ValueError("工作流配置必须是 JSON 对象。")
    config = DEFAULTS | value
    if config["reply_target"] not in ("sidebar", "host"):
        raise ValueError("回复位置必须为侧栏或反重力主窗。")
    if config["reviewer"] not in ("assistant", "user"):
        raise ValueError("请选择有效的审批人。")
    instruction = config["instruction"]
    if instruction is not None and (
            not isinstance(instruction, str) or len(instruction) > MAX_INSTRUCTION_LENGTH):
        raise ValueError(f"工作流指令最多 {MAX_INSTRUCTION_LENGTH} 字。")
    limit = config["context_limit"]
    if type(limit) is not int or (limit != 0 and not 1000 <= limit <= 10000000):
        raise ValueError("上下文提醒阈值须为 1000–10000000 token；0 表示关闭。")
    return config


def load_workflow(data_dir: Path) -> dict:
    try:
        value = json.loads((data_dir / "workflow.json").read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        value = {}
    return validate_workflow(value)


def workflow_view(config: dict) -> dict:
    preset = PRESET.read_text(encoding="utf-8-sig").strip()
    return {
        **config,
        "instruction": preset if config["instruction"] is None else config["instruction"],
        "default_instruction": preset,
        "is_default": config["instruction"] is None,
    }


def workflow_instruction(config: dict) -> tuple[str, str]:
    policy = workflow_view(config)["instruction"]
    route = (
        "默认用 chatops_chat 在右侧回复用户，传当前 conversation_id；"
        "左窗只承载代码、长文档、详细分析及必要链接，不重复右侧已发内容。"
        if config["reply_target"] == "sidebar" else
        "默认在反重力原生主窗回复用户，不自动复制聊天气泡到侧栏。"
        "Codex 派单、审批、回执和子线程操作仍正常使用；用户明确要求侧栏消息时可按需发送。"
    )
    reviewer = "助手按明确授权审查" if config["reviewer"] == "assistant" else "用户亲自审批"
    text = (
        "以下是当前用户选定的 Codex ChatOps 协作配置。它替换此前本插件的工作流、回复路由及默认模型分工；"
        "技能中的接口约束、项目规则和实际用户授权仍有效。\n"
        f"回复渠道：{route}\n默认审批人：{reviewer}。续聊继承原线程审批人；本轮明确授权优先。\n\n"
        + policy
    )
    return sha256(text.encode("utf-8")).hexdigest()[:24], text
