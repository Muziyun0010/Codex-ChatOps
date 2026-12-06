"""Index Codex's cumulative turn patch for the chat card and its per-file reader."""
from contextlib import closing
import re
import sqlite3


FILE_PAGE = 48
CARD_FILES = 4
FILE_FIELDS = "path, previous_path, kind, binary, added, removed"
GIT_HEADER = re.compile(r"^diff --git (.+)$", re.M)
QUOTED = r'"(?:\\.|[^"\\])*"'
ESCAPES = {b"a": b"\a", b"b": b"\b", b"t": b"\t", b"n": b"\n", b"v": b"\v",
           b"f": b"\f", b"r": b"\r", b'"': b'"', b"\\": b"\\"}


def path_text(text, prefix=""):
    text = text.partition("\t")[0].rstrip("\r")
    if text.startswith('"') and text.endswith('"'):
        def unescape(match):
            value = match[1]
            return bytes([int(value, 8)]) if value[:1].isdigit() else ESCAPES[value]
        raw = re.sub(rb'\\([0-3][0-7]{2}|[abtnvfr"\\])', unescape, text[1:-1].encode("utf-8"))
        text = raw.decode("utf-8", "replace")
    return text.removeprefix(prefix)


def header_paths(text):
    # Git leaves spaces unquoted. For an unchanged name the matching pair is unambiguous.
    for separator in re.finditer(r' (?=(?:b/|"b/))', text):
        old = path_text(text[:separator.start()], "a/")
        new = path_text(text[separator.end():], "b/")
        if old == new:
            return old, new
    pair = re.fullmatch(rf'({QUOTED}|.+?) ({QUOTED}|b/.+)', text)
    return (path_text(pair[1], "a/"), path_text(pair[2], "b/")) if pair else ("", "")


def patch_files(text):
    headers = list(GIT_HEADER.finditer(text))
    for index, header in enumerate(headers):
        end = headers[index + 1].start() if index + 1 < len(headers) else len(text)
        section = text[header.end() + 1:end]
        hunk = re.search(r"^@@ ", section, re.M)
        metadata = section[:hunk.start()] if hunk else section
        patch = section[hunk.start():] if hunk else ""
        old, new = header_paths(header[1].rstrip("\r"))
        kind, binary = "modify", False
        attributes = []
        for line in metadata.split("\n"):
            if line.startswith(("old mode ", "new mode ", "new file mode ", "deleted file mode ", "rename ", "copy ")):
                attributes.append(line)
            if line.startswith("--- "):
                old = path_text(line[4:], "a/")
            elif line.startswith("+++ "):
                new = path_text(line[4:], "b/")
            elif line.startswith(("rename from ", "copy from ")):
                kind, _, name = line.split(" ", 2)
                old = path_text(name)
            elif line.startswith(("rename to ", "copy to ")):
                new = path_text(line.split(" ", 2)[2])
            elif line.startswith("new file mode "):
                kind = "add"
            elif line.startswith("deleted file mode "):
                kind = "delete"
            elif line.startswith(("Binary files ", "GIT binary patch")):
                binary = True
                break
        if old == "/dev/null":
            kind = "add"
        elif new == "/dev/null":
            kind = "delete"
        path = old if kind == "delete" else new
        if path:
            if attributes and not binary:
                patch = "\n".join(attributes) + "\n" + patch
            yield (path, old if kind in {"rename", "copy"} else "", kind, binary,
                   len(re.findall(r"^\+", patch, re.M)), len(re.findall(r"^-", patch, re.M)), patch)


class CodexDiffs:
    def __init__(self, data_dir):
        self.path = data_dir / "codex-diffs.sqlite3"

    def connect(self):
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        return db

    def replace(self, conversation, anchor, files):
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("""CREATE TABLE IF NOT EXISTS snapshots (
                revision INTEGER PRIMARY KEY AUTOINCREMENT, conversation TEXT NOT NULL, anchor TEXT NOT NULL UNIQUE)""")
            db.execute("CREATE INDEX IF NOT EXISTS conversation_revisions ON snapshots(conversation, revision)")
            db.execute("""CREATE TABLE IF NOT EXISTS files (
                revision INTEGER NOT NULL REFERENCES snapshots ON DELETE CASCADE, ordinal INTEGER NOT NULL,
                path TEXT NOT NULL, previous_path TEXT NOT NULL, kind TEXT NOT NULL, binary INTEGER NOT NULL,
                added INTEGER NOT NULL, removed INTEGER NOT NULL, patch TEXT NOT NULL, PRIMARY KEY (revision, ordinal))""")
            db.execute("DELETE FROM snapshots WHERE anchor=? AND conversation=?", (anchor, conversation))
            revision = db.execute("INSERT INTO snapshots(conversation, anchor) VALUES(?,?)",
                                  (conversation, anchor)).lastrowid
            db.executemany("INSERT INTO files VALUES(?,?,?,?,?,?,?,?,?)",
                           ((revision, index, *file) for index, file in enumerate(files)))

    def move(self, conversation, anchors):
        if not anchors or not self.path.is_file():
            return
        with closing(self.connect()) as db, db:
            rows = dict(db.execute("SELECT anchor, revision FROM snapshots WHERE conversation=?", (conversation,)))
            for source, destination in anchors.items():
                if source not in rows:
                    continue
                old = rows[source]
                target = rows.get(destination, 0)
                if old > target:
                    if target:
                        db.execute("DELETE FROM snapshots WHERE revision=?", (target,))
                    # A new revision tells clients that already read the source about the destination.
                    revision = db.execute("INSERT INTO snapshots(conversation, anchor) VALUES(?,?)",
                                          (conversation, destination)).lastrowid
                    db.execute("UPDATE files SET revision=? WHERE revision=?", (revision, old))
                db.execute("DELETE FROM snapshots WHERE revision=?", (old,))

    def updates(self, conversation, anchors, after):
        if not self.path.is_file():
            return {}, 0
        updates = {}
        with closing(self.connect()) as db:
            db.execute("BEGIN")
            cursor = db.execute("SELECT COALESCE(MAX(revision),0) FROM snapshots WHERE conversation=?",
                                (conversation,)).fetchone()[0]
            if cursor == after or (after is None and not anchors):
                return {}, cursor
            query = "SELECT anchor, revision FROM snapshots WHERE conversation=? AND revision>?"
            params = [conversation, after or 0]
            if after is None and len(anchors) <= 900:
                query += " AND anchor IN (" + ",".join("?" for _ in anchors) + ")"
                params.extend(anchors)
            for anchor, rev in db.execute(query + " ORDER BY revision", params):
                if after is None and anchor not in anchors:
                    continue
                count, added, removed = db.execute(
                    "SELECT COUNT(*), COALESCE(SUM(added),0), COALESCE(SUM(removed),0) FROM files WHERE revision=?",
                    (rev,)).fetchone()
                updates[anchor] = dict(revision=rev, count=count, added=added, removed=removed,
                                       files=self.file_list(db, rev, 0, CARD_FILES))
        return updates, cursor

    @staticmethod
    def file_list(db, revision, offset, limit):
        return [dict(row) for row in db.execute(
            f"SELECT {FILE_FIELDS} FROM files WHERE revision=? ORDER BY ordinal LIMIT ? OFFSET ?",
            (revision, limit, offset))]

    def read(self, conversation, anchor, revision, file, offset):
        if not self.path.is_file():
            raise ValueError("这段会话里找不到这份改动。")
        with closing(self.connect()) as db:
            db.execute("BEGIN")
            row = db.execute("SELECT revision FROM snapshots WHERE conversation=? AND anchor=?",
                             (conversation, anchor)).fetchone()
            if not row:
                raise ValueError("这段会话里找不到这份改动。")
            if row[0] != revision:
                return {"revision": row[0], "changed": True}
            if file is None:
                files = self.file_list(db, revision, offset, FILE_PAGE)
                return {"revision": revision, "files": files}
            row = db.execute(f"SELECT {FILE_FIELDS}, length(patch) AS size, substr(patch,?,16384) AS chunk "
                             "FROM files WHERE revision=? AND path=?",
                             (offset + 1, revision, file)).fetchone()
            if not row:
                return {"revision": revision, "absent": True}
            info = dict(row)
            size, chunk = info.pop("size"), info.pop("chunk")
            # Bound both transport size and the number of DOM rows per page.
            lines = chunk.split("\n", 120)
            if len(lines) > 120 or (offset + len(chunk) < size and len(lines) > 1):
                chunk = "\n".join(lines[:-1]) + "\n"
            next_offset = offset + len(chunk)
            return {"revision": revision, "file": info, "text": chunk, "next": next_offset if next_offset < size else None}

    def clear(self, conversation):
        if self.path.is_file():
            with closing(self.connect()) as db, db:
                db.execute("DELETE FROM snapshots WHERE conversation=?", (conversation,))
