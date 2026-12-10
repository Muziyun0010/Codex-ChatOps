"""Explicit setup and same-process launch for the host's stdio and sidecar."""
import argparse
import importlib.metadata
import json
import os
from pathlib import Path
import runpy
import shlex
import site
import subprocess
import sys
import tempfile

from runtime_paths import MANIFEST, REQUIREMENTS, dependency_dir, find_codex_exe, load_runtime, plugin_data_dir


DEPENDENCIES = {"fastmcp": "fastmcp", "watchfiles": "watchfiles", "Pillow": "PIL"}


def setup_command(data_dir: Path) -> str:
    args = [sys.executable, str(Path(__file__).resolve()), "--setup", "--data-dir", str(data_dir)]
    return subprocess.list2cmdline(args) if os.name == "nt" else shlex.join(args)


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


def runtime_status(data_dir: Path) -> dict:
    installed = dependency_dir(data_dir)
    active = str(installed) in sys.path
    versions = {}
    for name in DEPENDENCIES:
        try:
            versions[name] = importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            versions[name] = ""
    configured = ""
    detected = None
    error = ""
    try:
        configured = load_runtime(data_dir).get("codex_exe", "")
        detected = find_codex_exe(data_dir)
    except (ValueError, OSError) as exc:
        error = str(exc)
    return {
        "version": MANIFEST["version"],
        "python": sys.executable,
        "python_version": ".".join(map(str, sys.version_info[:3])),
        "data_dir": str(data_dir),
        "dependencies": versions,
        "isolated": active,
        "runtime_ready": (installed / ".ready").is_file(),
        "setup_command": setup_command(data_dir),
        "codex_exe": configured,
        "codex_detected": str(detected) if detected else "",
        "codex_error": error,
    }


def setup(data_dir: Path) -> Path:
    target = dependency_dir(data_dir)
    if (target / ".ready").is_file():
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
        imports = "; ".join(f"import {module}" for module in DEPENDENCIES.values())
        subprocess.run(
            [sys.executable, "-S", "-c",
             "import sys,site; sys.path.insert(0,sys.argv[1]); site.addsitedir(sys.argv[1]); " + imports,
             str(stage)],
            check=True,
        )
        (stage / ".ready").write_text(MANIFEST["version"], encoding="utf-8")
        try:
            stage.rename(target)
        except OSError:
            if not (target / ".ready").is_file():
                raise
    return target


def main() -> None:
    if sys.version_info < (3, 11):
        raise SystemExit("Codex ChatOps requires Python 3.11 or newer.")
    parser = argparse.ArgumentParser(description="Codex ChatOps runtime")
    parser.add_argument("--data-dir", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--setup", action="store_true", help="Install/update isolated dependencies")
    mode.add_argument("--doctor", action="store_true", help="Inspect the current runtime")
    mode.add_argument("--send-queued", action="store_true", help="Host-managed delivery sidecar")
    args = parser.parse_args()
    data_dir = plugin_data_dir(args.data_dir)
    if args.setup:
        print(f"Runtime ready: {setup(data_dir)}")
        return
    activate_dependencies(data_dir)
    if args.doctor:
        print(json.dumps(runtime_status(data_dir), ensure_ascii=False, indent=2))
        return
    # Preserve the host parent PID, stdin/stdout and sidecar environment.
    # In particular, do not launch a second long-lived Python wrapper.
    os.environ["PLUGIN_DATA"] = str(data_dir)
    sys.argv = [str(Path(__file__).with_name("server.py")), "--data-dir", str(data_dir)]
    if args.send_queued:
        sys.argv.append("--send-queued")
    try:
        runpy.run_path(sys.argv[0], run_name="__main__")
    except ModuleNotFoundError as exc:
        print(f"Codex ChatOps dependency unavailable: {exc}. Run: {setup_command(data_dir)}", file=sys.stderr)
        raise SystemExit(1) from exc


if __name__ == "__main__":
    main()
