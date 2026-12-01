"""Disposable issue-write contract. Python 3.11+, stdlib only. Loopback only."""
import argparse
import hashlib
import hmac
import json
import re
import secrets
import sqlite3
import tempfile
import time
import uuid
from contextlib import closing
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


SCHEMA = """
CREATE TABLE account (id TEXT PRIMARY KEY, salt BLOB NOT NULL, password BLOB NOT NULL);
CREATE TABLE session (digest BLOB PRIMARY KEY, actor TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE member (workspace TEXT, actor TEXT, role TEXT NOT NULL, PRIMARY KEY(workspace,actor));
CREATE TABLE workflow (workspace TEXT, target TEXT, version INTEGER, handler TEXT, enqueue INTEGER,
                       PRIMARY KEY(workspace,target));
CREATE TABLE issue (id TEXT PRIMARY KEY, workspace TEXT NOT NULL, revision INTEGER, status TEXT, handler TEXT);
CREATE TABLE comment (id TEXT PRIMARY KEY, issue TEXT NOT NULL, author TEXT NOT NULL, parent TEXT,
                      content TEXT NOT NULL, created_at TEXT NOT NULL, operation TEXT REFERENCES plan(id));
CREATE TABLE plan (id TEXT PRIMARY KEY, actor TEXT, workspace TEXT, issue TEXT, snapshot TEXT, expires INTEGER, result TEXT);
CREATE TABLE queue (operation TEXT PRIMARY KEY REFERENCES plan(id), handler TEXT NOT NULL);
"""


class Failure(Exception):
    def __init__(self, status, reason):
        super().__init__(reason)
        self.status = status
        self.reason = reason


def encoded(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def password_hash(password, salt):
    return hashlib.scrypt(password.encode(), salt=salt, n=16384, r=8, p=1)


def ensure_transition_invalidation(db):
    # Invalidate at the workflow edit itself, so a read-only receipt check can return a
    # final answer even if a later edit restores the original assignee and queue.
    db.execute("""CREATE TABLE IF NOT EXISTS invalidated_transition (
                      operation TEXT PRIMARY KEY REFERENCES plan(id))""")
    invalidate = """
        INSERT OR IGNORE INTO invalidated_transition
        SELECT id FROM plan WHERE workspace=OLD.workspace AND result IS NULL
          AND json_extract(snapshot, '$.draft.kind')='transition'
          AND json_extract(snapshot, '$.draft.target')=OLD.target;
    """
    db.execute(f"""CREATE TRIGGER IF NOT EXISTS invalidate_changed_transition AFTER UPDATE ON workflow
                   WHEN NEW.version IS NOT OLD.version OR NEW.handler IS NOT OLD.handler
                     OR NEW.enqueue IS NOT OLD.enqueue OR NEW.target IS NOT OLD.target
                     OR NEW.workspace IS NOT OLD.workspace
                   BEGIN {invalidate} END""")
    db.execute(f"""CREATE TRIGGER IF NOT EXISTS invalidate_removed_transition AFTER DELETE ON workflow
                   BEGIN {invalidate} END""")


def initialize(path, workspace="lab", issue="sample", *, setup=None):
    credentials = {}
    with closing(sqlite3.connect(path)) as db, db:
        db.executescript(SCHEMA)
        ensure_transition_invalidation(db)
        for actor, role in [("alice", "member"), ("bob", "member"), ("visitor", "guest")]:
            salt = secrets.token_bytes(16)
            password = secrets.token_urlsafe(20)
            credentials[actor] = password
            db.execute("INSERT INTO account VALUES(?,?,?)", (actor, salt, password_hash(password, salt)))
            db.execute("INSERT INTO member VALUES(?,?,?)", (workspace, actor, role))
        db.execute("INSERT INTO issue VALUES (?, ?, 1, 'todo', NULL)", (issue, workspace))
        if setup is None:
            db.execute("INSERT INTO workflow VALUES (?,'review',1,'review-agent',1)", (workspace,))
        else:
            setup(db)
    return credentials


def login(db, body):
    if set(body) != {"account", "password"} or not all(isinstance(v, str) for v in body.values()):
        raise Failure(400, "login_fields")
    account = db.execute("SELECT * FROM account WHERE id=?", (body["account"],)).fetchone()
    if not account or not hmac.compare_digest(account["password"], password_hash(body["password"], account["salt"])):
        raise Failure(401, "sign_in")
    return 200, {"token": issue_session(db, account["id"])}


def issue_session(db, actor):
    token = secrets.token_urlsafe(32)
    db.execute("INSERT INTO session VALUES(?,?,?)", (token_digest(token), actor, time.time() + 3600))
    return token


def token_digest(token):
    return hashlib.sha256(token.encode()).digest()


def session_actor(db, auth):
    token = auth.removeprefix("Bearer ") if auth.startswith("Bearer ") else ""
    session = db.execute("SELECT actor FROM session WHERE digest=? AND expires>?",
                         (token_digest(token), time.time())).fetchone()
    return session["actor"] if session else None


def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def insert_comment(db, issue, actor, parent, content, operation=None, *, comment_id=None):
    comment_id = comment_id or str(uuid.uuid4())
    db.execute("INSERT INTO comment VALUES(?,?,?,?,?,?,?)",
               (comment_id, issue, actor, parent, content, timestamp(), operation))
    return comment_id


def snapshot(db, issue, draft):
    base = {"issue": issue["id"], "workspace": issue["workspace"], "revision": issue["revision"]}
    kind = draft.get("kind")
    if kind == "comment" and set(draft) == {"kind", "content", "parent"}:
        content, parent = draft["content"], draft["parent"]
        if not isinstance(content, str) or not content.strip() or len(content) > 8000 or "\0" in content:
            raise Failure(400, "invalid_text")
        if parent is not None and (not isinstance(parent, str) or not db.execute(
            "SELECT 1 FROM comment WHERE id=? AND issue=?", (parent, issue["id"])
        ).fetchone()):
            raise Failure(404, "parent_unavailable")
        return {**base, "draft": draft, "queue": []}
    if kind == "transition" and set(draft) == {"kind", "target"} and isinstance(draft["target"], str):
        row = db.execute("SELECT * FROM workflow WHERE workspace=? AND target=?",
                         (issue["workspace"], draft["target"])).fetchone()
        if not row or issue["status"] == row["target"]:
            raise Failure(409, "transition_unavailable")
        return {**base, "draft": draft, "from": issue["status"], "workflow_version": row["version"],
                "handler": row["handler"], "queue": [row["handler"]] if row["enqueue"] else []}
    raise Failure(400, "invalid_draft")


def route(db, method, path, auth, body, *, required_kind=None):
    if method == "POST" and path == "/login":
        return login(db, body)
    match = re.fullmatch(r"/v1/workspaces/([\w-]+)/issues/([\w-]+)/(preview|confirm|receipt)(?:/([a-f0-9-]{36}))?", path)
    if not match:
        raise Failure(404, "route_unavailable")
    workspace, issue_id, action, key = match.groups()
    actor = session_actor(db, auth)
    if not actor:
        raise Failure(401, "sign_in")
    member = db.execute("SELECT role FROM member WHERE workspace=? AND actor=?", (workspace, actor)).fetchone()
    if not member or member["role"] not in ("owner", "admin", "member"):
        raise Failure(403, "member_required")
    issue = db.execute("SELECT * FROM issue WHERE workspace=? AND id=?", (workspace, issue_id)).fetchone()
    if not issue:
        raise Failure(404, "issue_unavailable")
    if action == "preview" and method == "POST" and key is None:
        if required_kind and body.get("kind") != required_kind:
            raise Failure(400, "invalid_draft")
        view = snapshot(db, issue, body)
        key = str(uuid.uuid4())
        db.execute("INSERT INTO plan VALUES(?,?,?,?,?,?,NULL)",
                   (key, actor, workspace, issue_id, encoded(view), time.time()+600))
        return 200, {"operation": key, "preview": view}
    if not key or method != ("GET" if action == "receipt" else "POST") or action == "preview" or body:
        raise Failure(400, "invalid_operation")
    plan = db.execute("SELECT * FROM plan WHERE id=? AND actor=? AND workspace=? AND issue=?",
                      (key, actor, workspace, issue_id)).fetchone()
    if not plan:
        raise Failure(404, "operation_unavailable")
    view = json.loads(plan["snapshot"])
    draft = view["draft"]
    if required_kind and draft["kind"] != required_kind:
        raise Failure(404, "operation_unavailable")
    if plan["result"] is not None:
        return 200, json.loads(plan["result"])
    if action == "receipt" and required_kind != "transition":
        raise Failure(404, "no_receipt")
    if plan["expires"] <= time.time():
        raise Failure(409, "preview_expired")
    if draft["kind"] == "transition" and db.execute(
        "SELECT 1 FROM invalidated_transition WHERE operation=?", (key,)
    ).fetchone():
        raise Failure(409, "preview_changed")
    try:
        current = snapshot(db, issue, draft)
    except Failure as error:
        if error.reason == "transition_unavailable":
            raise Failure(409, "preview_changed") from error
        raise
    if view != current:
        raise Failure(409, "preview_changed")
    if action == "receipt":
        raise Failure(404, "no_receipt")
    result = {"operation": key, "actor": actor, "workspace": workspace, "issue": issue_id,
              "revision": issue["revision"]+1, "kind": draft["kind"]}
    if draft["kind"] == "comment":
        comment_id = insert_comment(db, issue_id, actor, draft["parent"], draft["content"], key)
        result.update(id=comment_id, parent=draft["parent"], content=draft["content"])
    else:
        db.execute("UPDATE issue SET status=?, handler=? WHERE id=?", (draft["target"], view["handler"], issue_id))
        for handler in view["queue"]:
            db.execute("INSERT INTO queue VALUES(?,?)", (key, handler))
        result.update({"from": view["from"], "workflow_version": view["workflow_version"],
                       "status": draft["target"], "handler": view["handler"], "queue": view["queue"]})
    db.execute("UPDATE issue SET revision=revision+1 WHERE id=?", (issue_id,))
    db.execute("UPDATE plan SET result=? WHERE id=?", (encoded(result), key))
    return 201, result


class Handler(BaseHTTPRequestHandler):
    def process(self, body, length):
        with closing(sqlite3.connect(self.server.database, timeout=5)) as db, db:
            db.row_factory = sqlite3.Row
            # Reserve the writer before reading session, role, parent or workflow.
            db.execute("BEGIN" if self.command == "GET" else "BEGIN IMMEDIATE")
            return route(db, self.command, self.path, self.headers.get("Authorization", ""), body)

    def deliver(self, status, result):
        payload = encoded(result).encode()
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
        except (ConnectionError, TimeoutError):
            self.close_connection = True

    def dispatch(self):
        try:
            if self.headers.get("Transfer-Encoding"):
                self.close_connection = True
                raise Failure(400, "unsupported_transfer_encoding")
            length = int(self.headers.get("Content-Length", 0))
            if length < 0 or length > 65536:
                self.close_connection = True
                raise Failure(413, "body_too_large")
            raw = self.rfile.read(length)
            if len(raw) != length:
                self.close_connection = True
                raise Failure(400, "incomplete_body")
            body = json.loads(raw) if raw else {}
            if not isinstance(body, dict):
                raise Failure(400, "json_object_required")
            status, result = self.process(body, length)
        except Failure as error:
            status, result = error.status, {"error": error.reason}
        except (ValueError, UnicodeError, RecursionError):
            self.close_connection = True
            status, result = 400, {"error": "invalid_body"}
        except sqlite3.Error:
            status, result = 503, {"error": "database_unavailable"}
        self.deliver(status, result)

    do_GET = dispatch
    do_POST = dispatch

    def log_message(self, *args):
        pass


def server(database, port=0):
    http = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    http.database = database
    return http


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=0)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as directory:
        database = Path(directory) / "contract.db"
        users = initialize(database)
        with server(database, args.port) as http:
            print(f"Local synthetic service at http://127.0.0.1:{http.server_port}", flush=True)
            print("One-run synthetic login for alice:", users["alice"], flush=True)
            try:
                http.serve_forever()
            except KeyboardInterrupt:
                pass
