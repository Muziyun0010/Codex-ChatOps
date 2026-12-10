"""Shared atomic JSON file storage."""
import json
import errno
import os
from contextlib import contextmanager
from os import fsync
from pathlib import Path
import tempfile


@contextmanager
def exclusive_file(path: Path, *, blocking=True):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as handle:
        handle.seek(0)
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK if blocking else msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle, fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB))
        yield


def lock_held(path: Path) -> bool:
    if path.is_file():
        try:
            with exclusive_file(path, blocking=False):
                pass
        except OSError as error:
            if error.errno in {errno.EACCES, errno.EAGAIN}:
                return True
            raise
    return False


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def atomic_write(path: Path, data: bytes, *, expected=...) -> bool:
    path.parent.mkdir(parents=True, exist_ok=True)
    file = tempfile.NamedTemporaryFile(dir=path.parent, prefix=f".{path.name}-", delete=False)
    temporary = Path(file.name)
    try:
        with file:
            file.write(data)
            file.flush()
            fsync(file.fileno())
        if expected is not ...:
            try:
                current = path.read_bytes()
            except FileNotFoundError:
                current = None
            if current != expected:
                return False
        temporary.replace(path)
        return True
    finally:
        temporary.unlink(missing_ok=True)


def read_rows(path: Path) -> list[dict]:
    try:
        return read_json(path)
    except FileNotFoundError:
        return []


def write_rows(path: Path, rows: list[dict]) -> None:
    atomic_write(path, json.dumps(rows, ensure_ascii=False).encode("utf-8"))


def file_version(path: Path):
    try:
        st = path.stat()
    except FileNotFoundError:
        return None
    return st.st_mtime_ns, st.st_size, st.st_ino
