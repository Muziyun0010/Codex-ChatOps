"""Resolve the writable plugin instance independently of its installed source."""
import json
import os
import platform
import shutil
import sys
from hashlib import sha256
from pathlib import Path


PLUGIN_ROOT = Path(__file__).resolve().parents[1]
MANIFEST = json.loads((PLUGIN_ROOT / "plugin.json").read_text(encoding="utf-8"))
PLUGIN_NAME = MANIFEST["name"]
REQUIREMENTS = Path(__file__).with_name("requirements.txt")


def plugin_data_dir(explicit: Path | None = None) -> Path:
    if explicit is not None:
        return explicit.expanduser().resolve()
    if data := os.environ.get("PLUGIN_DATA"):
        return Path(data).expanduser().resolve()
    if runtime := os.environ.get("ANTIGRAVITY_EXECUTABLE_DATA_DIR"):
        path = Path(runtime).expanduser().resolve()
        # Host sidecars receive sidecar_data/<plugin>/<sidecar>/data.
        if (len(path.parents) >= 3 and path.name == "data"
                and path.parents[2].name == "sidecar_data"
                and path.parents[1].name == PLUGIN_NAME):
            return path.parents[2].parent / "plugin_data" / PLUGIN_NAME
    return Path.home() / ".gemini" / "antigravity" / "plugin_data" / PLUGIN_NAME


def sticker_library(data_dir: Path) -> Path:
    if override := os.environ.get("CHATOPS_STICKER_LIBRARY"):
        return Path(override).expanduser().resolve()
    return data_dir / "stickers"


def dependency_dir(data_dir: Path) -> Path:
    # Never modify the dependency directory used by a running service.
    # Interpreter ABI, platform and requirements identify an install.
    digest = sha256(REQUIREMENTS.read_bytes()).hexdigest()[:12]
    tag = f"{sys.implementation.cache_tag}-{sys.platform}-{platform.machine()}-{digest}"
    return data_dir / "runtime" / tag


def load_runtime(data_dir: Path) -> dict:
    try:
        config = json.loads((data_dir / "runtime.json").read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        return {}
    if not isinstance(config, dict) or not isinstance(config.get("codex_exe", ""), str):
        raise ValueError("运行环境配置格式无效。")
    return config


def validate_codex_path(value: str) -> Path:
    path = Path(value).expanduser()
    if not path.is_absolute() or not path.is_file():
        raise ValueError(f"配置的 Codex 可执行文件不存在：{path}")
    if sys.platform == "win32" and path.suffix.lower() != ".exe":
        raise ValueError("Windows 请指定实际 codex.exe，而不是命令脚本。")
    if sys.platform != "win32" and not os.access(path, os.X_OK):
        raise ValueError(f"配置的 Codex 文件没有执行权限：{path}")
    return path.resolve()


def find_codex_exe(data_dir: Path | None = None) -> Path | None:
    data_dir = plugin_data_dir(data_dir)
    value = load_runtime(data_dir).get("codex_exe") or os.environ.get("CODEX_EXE")
    if value:
        return validate_codex_path(value)
    local_app = os.environ.get("LOCALAPPDATA")
    if local_app:
        local = Path(local_app)
        versions = (path for path in (local / "OpenAI/Codex/bin").rglob("codex.exe") if path.is_file())
        newest = max(versions, key=lambda path: path.stat().st_mtime, default=None)
        if newest is not None:
            return newest
        for relative in ("Programs/Codex/resources/codex.exe", "Programs/Codex/resources/codex-cli/bin/codex.exe"):
            path = local / relative
            if path.is_file():
                return path
    packaged = Path.home() / ".codex" / "plugins" / ".plugin-appserver" / "codex.exe"
    if packaged.is_file():
        return packaged
    command = shutil.which("codex")
    return Path(command) if command else None
