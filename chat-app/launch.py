"""Explicit setup and same-process launch for the host's stdio and sidecar."""
import argparse
import importlib.metadata
import json
import os
from pathlib import Path
import runpy
import shlex
import shutil
import site
import subprocess
import sys
import tempfile

if sys.version_info < (3, 11):
    print("Codex ChatOps requires Python 3.11 or newer.", file=sys.stderr)
    raise SystemExit(0 if "--send-queued" in sys.argv else 1)

from runtime_paths import CODEX_HOME, MANIFEST, REQUIREMENTS, dependency_dir, find_codex_exe, load_runtime, plugin_data_dir


DEPENDENCIES = ["fastmcp", "watchfiles", "Pillow"]
if sys.version_info < (3, 14):
    DEPENDENCIES.append("backports.zstd")


def terminal_command(*args: str) -> str:
    if os.name == "nt":
        # A quoted executable path needs PowerShell's call operator.
        return "& " + " ".join("'" + arg.replace("'", "''") + "'" for arg in args)
    return shlex.join(args)


def setup_command(data_dir: Path) -> str:
    return terminal_command(sys.executable, "-B", str(Path(__file__).resolve()), "--setup", "--data-dir", str(data_dir))


def activate_dependencies(data_dir: Path) -> Path | None:
    target = dependency_dir(data_dir)
    if (target / ".ready").is_file():
        # -S keeps global site-packages out of the isolated runtime.
        sys.path.insert(0, str(target))
        site.addsitedir(str(target))
        return target
    # Preserve working pre-bootstrap installations. No implicit installs.
    if sys.flags.no_site:
        site.main()
    return None


def runtime_status(data_dir: Path, *, probe=False, cwd=None, configured=None) -> dict:
    installed = dependency_dir(data_dir)
    active = str(installed) in sys.path
    versions = {}
    for name in DEPENDENCIES:
        try:
            versions[name] = importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            versions[name] = ""
    detected = None
    error = ""
    try:
        if configured is None:
            configured = load_runtime(data_dir).get("codex_exe", "")
        detected = find_codex_exe(configured=configured)
    except (ValueError, OSError, RuntimeError) as exc:
        error = str(exc)
    result = {
        "version": MANIFEST["version"],
        "python": sys.executable,
        "python_version": ".".join(map(str, sys.version_info[:3])),
        "data_dir": str(data_dir),
        "dependencies": versions,
        "isolated": active,
        "runtime_ready": (installed / ".ready").is_file(),
        "setup_command": setup_command(data_dir),
        "codex_home": str(CODEX_HOME),
        "codex_exe": configured or "",
        "codex_detected": str(detected) if detected else "",
        "codex_error": error,
    }
    if probe and detected:
        scripts = str(Path(__file__).resolve().parents[1] / "skills" / "codex-overseer" / "scripts")
        if scripts not in sys.path:
            sys.path.insert(0, scripts)
        try:
            from codex_app_server import inspect_codex
            result["codex_probe"] = inspect_codex(detected, cwd=cwd)
            if result["codex_probe"]["requires_login"]:
                result["login_command"] = terminal_command(str(detected), "login")
        except (ImportError, OSError, RuntimeError, ValueError, KeyError, TypeError, AttributeError) as exc:
            result["codex_error"] = str(exc)
    return result


def check_imports():
    import server
    importlib.import_module("PIL.Image")
    importlib.import_module("backports.zstd" if sys.version_info < (3, 14) else "compression.zstd")
    if not server.APP_HTML.is_file():
        raise FileNotFoundError(f"Missing UI bundle: {server.APP_HTML}")
    return server


def check_install(packages: Path) -> None:
    # Import the actual MCP and sidecar entry points without global site-packages.
    subprocess.run(
        [sys.executable, "-S", "-B", "-c",
         "import sys, site, launch; site.addsitedir(sys.argv[1]); launch.check_imports()", str(packages)],
        cwd=Path(__file__).parent, check=True,
    )


def doctor(data_dir: Path) -> dict:
    status = runtime_status(data_dir, probe=True)
    issues = []
    python = shutil.which("python")
    status["python_on_path"] = python or ""
    try:
        same_python = python and os.path.samefile(python, sys.executable)
    except OSError:
        same_python = False
    if not same_python:
        issues.append("The plugin invokes python. Ensure the host PATH selects this Python 3.11+ interpreter.")
    try:
        from workflow_config import load_workflow, workflow_view
        workflow = workflow_view(load_workflow(data_dir))
        status["workflow"] = {key: workflow[key] for key in ("reviewer", "reply_target", "is_default")}
    except (ImportError, OSError, ValueError) as exc:
        issues.append(f"Check {data_dir / 'workflow.json'} and the installed workflow preset. {exc}")
    try:
        server = check_imports()
    except (ImportError, OSError, RuntimeError, ValueError, AttributeError) as exc:
        if status["isolated"]:
            issues.append(f"Plugin runtime: {exc}. Check the plugin files. If the runtime is damaged, "
                          f"stop the plugin, move {dependency_dir(data_dir)} aside, then run setup_command.")
        else:
            issues.append(f"Plugin runtime: {exc}. Check the plugin files and run setup_command.")
    else:
        status["sender"] = server.sender_status(data_dir, server.host_config_path(data_dir))
        if "error" in status["sender"]:
            issues.append(status["sender"]["error"])
    if status["codex_error"]:
        issues.append(status["codex_error"])
    elif not status["codex_detected"]:
        issues.append("Codex CLI not found. Set its path in Settings → Runtime environment.")
    elif status["codex_probe"]["requires_login"]:
        issues.append("Sign in using login_command, then run this check again.")
    elif not status["codex_probe"]["models"]:
        issues.append("Codex returned no visible models. Check the account and model provider.")
    status["issues"] = issues
    return status


def setup(data_dir: Path) -> Path:
    target = dependency_dir(data_dir)
    if (target / ".ready").is_file():
        check_install(target)
        return target
    target.parent.mkdir(parents=True, exist_ok=True)
    # Staging is private and on the same filesystem. A failed install never
    # becomes the active runtime; concurrent successful installers can share it.
    with tempfile.TemporaryDirectory(prefix=".install-", dir=target.parent) as directory:
        stage = Path(directory) / "packages"
        subprocess.run(
            [sys.executable, "-m", "pip", "--disable-pip-version-check",
             "install", "--target", str(stage), "-r", str(REQUIREMENTS)],
            check=True,
        )
        check_install(stage)
        (stage / ".ready").write_text(MANIFEST["version"], encoding="utf-8")
        try:
            stage.rename(target)
        except OSError:
            if not (target / ".ready").is_file():
                raise
    return target


def main() -> None:
    sys.stderr.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Codex ChatOps runtime")
    parser.add_argument("--data-dir", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--setup", action="store_true", help="Install/update isolated dependencies")
    mode.add_argument("--doctor", action="store_true", help="Inspect the current runtime")
    mode.add_argument("--send-queued", action="store_true", help="Host-managed delivery sidecar")
    mode.add_argument("--codex-mcp", action="store_true", help="Independent Codex task MCP service")
    args = parser.parse_args()
    data_dir = plugin_data_dir(args.data_dir)
    os.environ["PLUGIN_DATA"] = str(data_dir)
    if args.setup:
        try:
            target = setup(data_dir)
        except (OSError, subprocess.CalledProcessError) as exc:
            raise SystemExit(f"Setup failed for {dependency_dir(data_dir)}. {exc}") from exc
        print(f"Runtime ready: {target}")
        print(terminal_command(sys.executable, "-B", "-S", str(Path(__file__).resolve()), "--doctor", "--data-dir", str(data_dir)))
        return
    if args.doctor and not sys.flags.no_site and (dependency_dir(data_dir) / ".ready").is_file():
        # Match the host's -S even if the user ran python launch.py --doctor.
        raise SystemExit(subprocess.call([sys.executable, "-S", "-B", *sys.argv]))
    activate_dependencies(data_dir)
    if args.doctor:
        status = doctor(data_dir)
        sys.stdout.reconfigure(encoding="utf-8")
        print(json.dumps(status, ensure_ascii=False, indent=2))
        raise SystemExit(1 if status["issues"] else 0)
    # Preserve the host parent PID, stdin/stdout and sidecar environment.
    # In particular, do not launch a second long-lived Python wrapper.
    try:
        if args.codex_mcp:
            from codex_mcp import create_server
            create_server(data_dir).run(transport="stdio", show_banner=False)
            return
        sys.argv = [str(Path(__file__).with_name("server.py")), "--data-dir", str(data_dir)]
        if args.send_queued:
            sys.argv.append("--send-queued")
        runpy.run_path(sys.argv[0], run_name="__main__")
    except ImportError as exc:
        print(f"Codex ChatOps dependency unavailable: {exc}. Run: {setup_command(data_dir)}", file=sys.stderr)
        # The host restarts the sidecar on failure. A missing dependency needs user action.
        raise SystemExit(0 if args.send_queued else 1) from exc


if __name__ == "__main__":
    main()
