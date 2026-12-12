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
CODEX_HOME = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex").expanduser()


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
    path = data_dir / "runtime.json"
    try:
        config = json.loads(path.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        return {}
    except ValueError as exc:
        raise ValueError(f"无法读取 {path}：{exc}") from exc
    if not isinstance(config, dict) or not isinstance(config.get("codex_exe", ""), str):
        raise ValueError(f"运行环境配置格式无效，请检查 {path}。")
    return config


def validate_codex_path(value: str) -> Path:
    path = Path(value).expanduser()
    if not path.is_absolute() or not path.is_file():
        raise ValueError(f"配置的 Codex 可执行文件不存在：{path}")
    if sys.platform == "win32" and path.suffix.lower() != ".exe":
        raise ValueError("Windows 请指定实际 codex.exe，而不是命令脚本。")
    if sys.platform != "win32" and not os.access(path, os.X_OK):
        raise ValueError(f"配置的 Codex 文件没有执行权限：{path}")
    # Keep the installer-managed link so a Codex update can switch its target.
    return path


def find_codex_exe(data_dir: Path | None = None, *, configured: str | None = None) -> Path | None:
    if configured is None:
        configured = load_runtime(plugin_data_dir(data_dir)).get("codex_exe")
    value = configured or os.environ.get("CODEX_EXE")
    if value:
        return validate_codex_path(value)
    executable = "codex.exe" if sys.platform == "win32" else "codex"
    if install_dir := os.environ.get("CODEX_INSTALL_DIR"):
        candidate = Path(install_dir).expanduser() / executable
        if candidate.is_absolute() and candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate
    if sys.platform != "win32":
        if command := shutil.which(executable):
            return Path(command).absolute()
        directories = [Path.home() / ".local/bin", Path("/usr/local/bin")]
        if sys.platform == "darwin":
            directories.append(Path("/opt/homebrew/bin"))
        return next((path for root in directories
                     if (path := root / executable).is_file() and os.access(path, os.X_OK)), None)
    local_app = os.environ.get("LOCALAPPDATA")
    if local_app:
        local = Path(local_app)
        standalone = local / "Programs/OpenAI/Codex/bin/codex.exe"
        if standalone.is_file():
            return standalone
        versions = (path for path in (local / "OpenAI/Codex/bin").rglob("codex.exe") if path.is_file())
        newest = max(versions, key=lambda path: path.stat().st_mtime, default=None)
        if newest is not None:
            return newest
        for relative in ("Programs/Codex/resources/codex.exe", "Programs/Codex/resources/codex-cli/bin/codex.exe"):
            path = local / relative
            if path.is_file():
                return path
    packaged = CODEX_HOME / "plugins" / ".plugin-appserver" / "codex.exe"
    if packaged.is_file():
        return packaged
    if command := shutil.which("codex.exe"):
        return Path(command).absolute()
    # npm's .cmd launcher would send task text through cmd.exe. Use its native binary.
    if shim := shutil.which("codex.cmd"):
        packages = Path(shim).absolute().parent / "node_modules/@openai"
        arm = platform.machine().lower() in {"arm64", "aarch64"}
        package = "codex-win32-arm64" if arm else "codex-win32-x64"
        target = "aarch64-pc-windows-msvc" if arm else "x86_64-pc-windows-msvc"
        for root in (packages / "codex/node_modules/@openai" / package, packages / package, packages / "codex"):
            path = root / "vendor" / target / "bin/codex.exe"
            if path.is_file():
                return path
        raise ValueError("找到了 codex.cmd，但未找到对应的 codex.exe。请在运行环境中指定 Codex CLI 可执行文件。")
    return None
