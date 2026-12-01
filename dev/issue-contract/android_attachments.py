"""Opt-in binary attachment and private chat fixture for Android acceptance."""
import json
import re
import uuid
from dataclasses import dataclass
from email import policy
from email.parser import BytesParser
from urllib.parse import parse_qs

from service import Failure, timestamp


CHAT = "93000000-0000-4000-8000-000000000004"
RECEIVED_MESSAGE = "93000000-0000-4000-8000-000000000005"
RECEIVED_FILE = "93000000-0000-4000-8000-000000000006"
RECEIVED_BYTES = "Android 联调回执\r\n已核对传输内容。\n".encode()
CHAT_PATH = "/api/chat/sessions/" + CHAT
MAX_BYTES = 100 * 1024 * 1024
METADATA = "id,workspace_id,issue_id,chat_session_id,chat_message_id,uploader_type,uploader_id,filename,content_type,size_bytes,created_at"


def configure(db, workspace):
    db.execute("""CREATE TABLE IF NOT EXISTS lab_chat_message (
        id TEXT PRIMARY KEY, role TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL,
        submission TEXT UNIQUE, signature TEXT, receipt TEXT)""")
    db.execute("""CREATE TABLE IF NOT EXISTS lab_file (
        id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, issue_id TEXT, chat_session_id TEXT, chat_message_id TEXT,
        uploader_type TEXT NOT NULL, uploader_id TEXT NOT NULL, filename TEXT NOT NULL, content_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL, created_at TEXT NOT NULL, content BLOB NOT NULL)""")
    db.execute("INSERT OR IGNORE INTO lab_chat_message VALUES(?,?,?,?,NULL,NULL,NULL)",
               (RECEIVED_MESSAGE, "assistant", "请核对本次联调回执。", timestamp()))
    db.execute("INSERT OR IGNORE INTO lab_file VALUES(?,?,NULL,?,?,?,?,?,?,?,?,?)",
               (RECEIVED_FILE, workspace, CHAT, RECEIVED_MESSAGE, "agent", "review-agent",
                "回执.txt", "text/plain; charset=utf-8", len(RECEIVED_BYTES), timestamp(), RECEIVED_BYTES))


@dataclass(frozen=True)
class Upload:
    field: str
    target: str
    filename: str
    data: bytes


def read_upload(headers, stream):
    if headers.get("Transfer-Encoding") or not headers.get("Content-Length"):
        raise Failure(411, "content_length_required")
    length = int(headers["Content-Length"])
    if not 0 < length <= MAX_BYTES + 65536:
        raise Failure(413, "upload_too_large")
    content_type = headers.get("Content-Type", "")
    if not content_type.lower().startswith("multipart/form-data;") or "\r" in content_type or "\n" in content_type:
        raise Failure(400, "invalid_multipart")
    raw = stream.read(length)
    if len(raw) != length:
        raise Failure(400, "incomplete_upload")
    message = BytesParser(policy=policy.default).parsebytes(
        b"Content-Type: " + content_type.encode("ascii") + b"\r\n\r\n" + raw)
    parts = list(message.iter_parts())
    if message.defects or len(parts) != 2 or any(
        part.is_multipart() or part.get_content_disposition() != "form-data" for part in parts
    ):
        raise Failure(400, "invalid_multipart")
    fields = {part.get_param("name", header="content-disposition"): part for part in parts}
    if "file" not in fields or len(fields) != 2:
        raise Failure(400, "invalid_upload_fields")
    part = fields.pop("file")
    field, target_part = fields.popitem()
    filename, data = part.get_filename(), part.get_payload(decode=True)
    if not filename or re.search(r"[\x00-\x1f\x7f/\\]", filename) or len(filename.encode()) > 255:
        raise Failure(400, "invalid_filename")
    if data is None or len(data) > MAX_BYTES:
        raise Failure(413, "upload_too_large")
    if field not in ("issue_id", "chat_session_id") or target_part.get_filename() is not None:
        raise Failure(400, "invalid_upload_target")
    return Upload(field, target_part.get_payload(decode=True).decode("ascii"), filename, data)


@dataclass(frozen=True)
class Download:
    mime: str
    data: bytes


def detect_mime(data, filename):
    for prefix, mime in ((b"\x89PNG\r\n\x1a\n", "image/png"), (b"\xff\xd8\xff", "image/jpeg"),
                         (b"%PDF-", "application/pdf"), (b"PK\x03\x04", "application/zip")):
        if data.startswith(prefix):
            return mime
    if filename.lower().endswith(".md"):
        return "text/markdown"
    if not any(byte < 32 and byte not in (9, 10, 12, 13) for byte in data[:512]):
        return "text/plain; charset=utf-8"
    return "application/octet-stream"


def metadata(row):
    path = f"/api/attachments/{row['id']}/download"
    return {**dict(row), "comment_id": None, "url": path, "markdown_url": path, "download_url": path}


def session(actor, role):
    if actor != "alice" or role not in ("member", "admin", "owner"):
        raise Failure(404, "chat_session_unavailable")


def send_message(db, body, workspace):
    submission, content, files = body.get("submission_id"), body.get("content"), body.get("attachment_ids", [])
    if not isinstance(submission, str) or str(uuid.UUID(submission)) != submission or not isinstance(content, str):
        raise Failure(400, "invalid_message")
    if not isinstance(files, list) or any(not isinstance(item, str) for item in files) or len(set(files)) != len(files):
        raise Failure(400, "invalid_attachments")
    previous = db.execute("SELECT signature,receipt FROM lab_chat_message WHERE submission=?", (submission,)).fetchone()
    signature = json.dumps([content, files], ensure_ascii=False)
    if previous:
        if previous["signature"] != signature:
            raise Failure(409, "submission_id was already accepted with a different payload")
        return 200, json.loads(previous["receipt"])
    if not content.strip():
        raise Failure(400, "content is required")
    if len(content) > 8000:
        raise Failure(400, "invalid_message")
    message_id = str(uuid.uuid4())
    for file_id in files:
        updated = db.execute("""UPDATE lab_file SET chat_message_id=? WHERE id=? AND workspace_id=?
            AND chat_session_id=? AND uploader_id='alice' AND chat_message_id IS NULL""",
                             (message_id, file_id, workspace, CHAT))
        if updated.rowcount != 1:
            raise Failure(400, "attachment_unavailable")
    receipt = {"message_id": message_id, "task_id": str(uuid.uuid4()), "supports_queue": True,
               "queued": True, "attachment_ids": files}
    db.execute("INSERT INTO lab_chat_message VALUES(?,?,?,?,?,?,?)",
               (message_id, "user", content, timestamp(), submission, signature, json.dumps(receipt)))
    return 201, receipt


def messages(db, query):
    limit = max(1, min(int(query.get("limit", ["20"])[0]), 100))
    before = query.get("before_id", [None])[0]
    anchor = db.execute("SELECT rowid FROM lab_chat_message WHERE id=?", (before,)).fetchone() if before else None
    if before and not anchor:
        raise Failure(400, "invalid_cursor")
    rows = db.execute("""SELECT id,role,content,created_at FROM lab_chat_message
        WHERE (? IS NULL OR rowid < ?) ORDER BY rowid DESC LIMIT ?""",
                      (before, anchor[0] if anchor else None, limit + 1)).fetchall()
    items = []
    for row in reversed(rows[:limit]):
        files = db.execute(f"SELECT {METADATA} FROM lab_file WHERE chat_message_id=? ORDER BY rowid", (row["id"],))
        items.append({**dict(row), "chat_session_id": CHAT, "attachments": [metadata(file) for file in files]})
    page = {"messages": items, "has_more": len(rows) > limit, "limit": limit}
    if page["has_more"]:
        page["next_cursor"] = {key: items[0][key] for key in ("id", "created_at")}
    return page


def route(db, method, url, actor, role, body, workspace, issue):
    path = url.path
    if method == "POST" and path == "/api/upload-file":
        if not isinstance(body, Upload):
            raise Failure(400, "invalid_multipart")
        if role not in ("member", "admin", "owner"):
            raise Failure(403, "member_required")
        if body.field == "chat_session_id":
            session(actor, role)
            if body.target != CHAT:
                raise Failure(404, "chat_session_unavailable")
        elif body.target != issue:
            raise Failure(403, "invalid_issue_id")
        file_id = str(uuid.uuid4())
        issue_id = issue if body.field == "issue_id" else None
        db.execute("INSERT INTO lab_file VALUES(?,?,?,?,NULL,'member',?,?,?,?,?,?)",
                   (file_id, workspace, issue_id, None if issue_id else CHAT, actor, body.filename,
                    detect_mime(body.data, body.filename), len(body.data), timestamp(), body.data))
        if issue_id:
            db.execute("UPDATE issue SET revision=revision+1 WHERE workspace=? AND id=?", (workspace, issue_id))
        return 200, metadata(db.execute(f"SELECT {METADATA} FROM lab_file WHERE id=?", (file_id,)).fetchone())
    if method == "GET" and path == f"/api/issues/{issue}/attachments":
        rows = db.execute(f"SELECT {METADATA} FROM lab_file WHERE workspace_id=? AND issue_id=? ORDER BY rowid DESC",
                          (workspace, issue))
        return 200, [metadata(row) for row in rows]
    if method == "GET" and path == f"/api/issues/{issue}/children":
        return 200, {"issues": []}
    if method == "GET" and path == f"/api/issues/{issue}/duplicates":
        return 200, {"duplicate_of": None, "duplicates": []}
    file_match = re.fullmatch(r"/api/attachments/([a-f0-9-]{36})(/download)?", path)
    if method == "GET" and file_match:
        row = db.execute(f"SELECT {METADATA} FROM lab_file WHERE workspace_id=? AND id=?", (workspace, file_match[1])).fetchone()
        if not row:
            raise Failure(404, "attachment_unavailable")
        if row["chat_session_id"]:
            session(actor, role)
        if file_match[2]:
            data = db.execute("SELECT content FROM lab_file WHERE id=?", (row["id"],)).fetchone()[0]
            return 200, Download(row["content_type"], data)
        return 200, metadata(row)
    summary = {"id": CHAT, "workspace_id": workspace, "creator_id": "alice", "title": "附件联调",
               "status": "active", "updated_at": "2026-12-01T00:00:00Z", "unread_count": 0}
    if method == "GET" and path == "/api/chat/sessions":
        return 200, [summary] if actor == "alice" and role != "guest" else []
    if path == CHAT_PATH or path.startswith(CHAT_PATH + "/"):
        session(actor, role)
        if method == "GET" and path == CHAT_PATH:
            return 200, summary
        if method == "GET" and path == CHAT_PATH + "/messages/page":
            return 200, messages(db, parse_qs(url.query))
        if method == "POST" and path == CHAT_PATH + "/messages":
            return send_message(db, body, workspace)
    return None
