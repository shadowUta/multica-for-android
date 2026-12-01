"""HTTPS fixture for Android issue comments, direct replies and opt-in transitions."""
import argparse
import hmac
import re
import secrets
import socket
import sqlite3
import ssl
import time
from collections import defaultdict
from contextlib import closing
from datetime import datetime, timezone
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
import android_attachments

from service import (
    Failure, Handler, ensure_transition_invalidation, initialize, insert_comment, issue_session, password_hash, route,
    session_actor, timestamp, token_digest,
)

PORT = 19893
WORKSPACE = "93000000-0000-4000-8000-000000000001"
ISSUE = "93000000-0000-4000-8000-000000000002"
PARENT = "93000000-0000-4000-8000-000000000003"
SLUG = "aethera94"
EMAILS = {f"{actor}@aethera94.invalid": actor for actor in ("alice", "bob", "visitor")}
NAMES = {"alice": "Alice (test)", "bob": "Bob (test)", "visitor": "Visitor (test)"}
CONTRACT = f"/v1/workspaces/{WORKSPACE}/issues/{ISSUE}/"
TRANSITIONS = CONTRACT + "transitions/"
STATUS_NAMES = {"todo": "Todo", "review": "Review"}
ISSUE_API = f"/api/issues/{ISSUE}"
MEMBERS = f"/api/workspaces/{WORKSPACE}/members"
OPERATION_ID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
CONTRACT_PATH = re.compile(r"(preview|confirm|receipt)(?:/(" + OPERATION_ID.pattern + r"))?")
SOURCES = ("android", "node", "python", "other")
FAULTS = ("drop-before", "drop-after", "timeout-after")
TIMEOUT_DELAY = 20

ANDROID_SCHEMA = (
    """CREATE TABLE code_challenge (
           actor TEXT PRIMARY KEY, salt BLOB NOT NULL, digest BLOB NOT NULL,
           expires INTEGER NOT NULL, remaining INTEGER NOT NULL)""",
    """CREATE TABLE confirm_fault (
           operation TEXT NOT NULL REFERENCES plan(id), source TEXT NOT NULL,
           mode TEXT NOT NULL, PRIMARY KEY(operation, source))""",
    """CREATE TABLE http_event (
           seq INTEGER PRIMARY KEY, at TEXT NOT NULL, source TEXT NOT NULL,
           actor TEXT, method TEXT NOT NULL, action TEXT NOT NULL, operation TEXT,
           status INTEGER, error TEXT, fault TEXT, body_bytes INTEGER NOT NULL,
           submitted_sha256 TEXT, submitted_parent TEXT)""",
    """CREATE TABLE role_event (
           seq INTEGER PRIMARY KEY, at TEXT NOT NULL, actor TEXT NOT NULL,
           previous_role TEXT NOT NULL, role TEXT NOT NULL)""",
    "CREATE INDEX http_event_operation ON http_event(operation)",
    "CREATE INDEX comment_operation ON comment(operation)",
)


def setup(db):
    for statement in ANDROID_SCHEMA:
        db.execute(statement)
    insert_comment(db, ISSUE, "bob", None, "Synthetic parent for direct replies.", comment_id=PARENT)


def initialize_android(path):
    initialize(path, WORKSPACE, ISSUE, setup=setup)


def connect(path, *, read_only=False):
    mode = "ro" if read_only else "rw"
    db = sqlite3.connect(Path(path).resolve().as_uri() + f"?mode={mode}", uri=True, timeout=5)
    db.row_factory = sqlite3.Row
    return db


def user(actor):
    return {"id": actor, "name": NAMES[actor], "email": f"{actor}@aethera94.invalid"}


def send_code(db, body, deliveries):
    if set(body) != {"email"} or not isinstance(body["email"], str):
        raise Failure(400, "login_fields")
    actor = EMAILS.get(body["email"].lower())
    if actor:
        code = f"{secrets.randbelow(1_000_000):06}"
        salt = secrets.token_bytes(16)
        db.execute("INSERT OR REPLACE INTO code_challenge VALUES(?,?,?,?,5)",
                   (actor, salt, password_hash(code, salt), time.time() + 300))
        deliveries.append((user(actor)["email"], code))
    return 200, {"message": "Code requested"}


def verify_code(db, body):
    if set(body) != {"email", "code"} or not all(isinstance(value, str) for value in body.values()):
        raise Failure(400, "login_fields")
    if not re.fullmatch(r"[0-9]{6}", body["code"]):
        raise Failure(400, "login_fields")
    actor = EMAILS.get(body["email"].lower())
    challenge = db.execute("SELECT * FROM code_challenge WHERE actor=? AND expires>? AND remaining>0",
                           (actor, time.time())).fetchone()
    if not challenge:
        raise Failure(401, "sign_in")
    if not hmac.compare_digest(challenge["digest"], password_hash(body["code"], challenge["salt"])):
        db.execute("UPDATE code_challenge SET remaining=remaining-1 WHERE actor=?", (actor,))
        return 401, {"error": "sign_in"}
    db.execute("DELETE FROM code_challenge WHERE actor=?", (actor,))
    return 200, {"token": issue_session(db, actor), "user": user(actor)}


def issue_response(db):
    issue = db.execute("SELECT * FROM issue WHERE id=? AND workspace=?", (ISSUE, WORKSPACE)).fetchone()
    return {
        "id": issue["id"], "workspace_id": issue["workspace"], "revision": issue["revision"],
        "status": issue["status"], "status_name": STATUS_NAMES.get(issue["status"], issue["status"]), "project_id": None,
        "identifier": "LOCAL-93", "title": "Android comment acceptance",
        "description": "Synthetic issue for root comments and direct replies.",
        "assignee_id": issue["handler"], "assignee_type": "agent" if issue["handler"] is not None else None,
    }


def list_issues(db, query):
    issue = issue_response(db)
    search = query.get("q", [""])[0].casefold()
    statuses = query.get("statuses", [issue["status"]])[0].split(",")
    matches = (not query.get("project_id") and issue["status"] in statuses and
               any(search in issue[field].casefold() for field in ("title", "identifier", "description")))
    offset = query_integer(query, "offset", 0, 1_000_000)
    limit = query_integer(query, "limit", 30, 100)
    return {"total": int(matches), "issues": [issue] if matches and offset == 0 and limit else []}


def query_integer(query, field, default, maximum):
    try:
        value = int(query.get(field, [default])[0])
    except ValueError:
        raise Failure(400, "invalid_query") from None
    if not 0 <= value <= maximum:
        raise Failure(400, "invalid_query")
    return value


def cursor(query):
    before = query.get("before", [None])[0]
    before_id = query.get("before_id", [None])[0]
    if before is None and before_id is None:
        return None
    if not before or not before_id or not OPERATION_ID.fullmatch(before_id):
        raise Failure(400, "invalid_cursor")
    try:
        moment = datetime.fromisoformat(before)
        if moment.tzinfo is None:
            raise ValueError
        return moment.astimezone(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z"), before_id
    except (ValueError, OverflowError):
        raise Failure(400, "invalid_cursor") from None


def comment_key(row):
    return row["created_at"], row["id"]


def comment_response(row):
    return {
        "id": row["id"], "issue_id": row["issue"], "workspace_id": WORKSPACE,
        "author_id": row["author"], "author_type": "member", "parent_id": row["parent"],
        "content": row["content"], "created_at": row["created_at"], "type": "comment",
    }


def discussion(db, query, response_headers):
    rows = db.execute("SELECT * FROM comment WHERE issue=? ORDER BY rowid", (ISSUE,)).fetchall()
    by_id = {row["id"]: row for row in rows}
    root_by_id = {}
    replies = defaultdict(list)
    roots = []
    for row in rows:
        root = root_by_id[row["parent"]] if row["parent"] else row["id"]
        root_by_id[row["id"]] = root
        if row["parent"]:
            replies[root].append(row)
        else:
            roots.append(row)

    thread = query.get("thread", [None])[0]
    before = cursor(query)
    if thread is not None:
        if thread not in root_by_id:
            raise Failure(404, "thread anchor not found in this issue")
        root = by_id[root_by_id[thread]]
        prefix = [root]
        entries = replies[root["id"]]
        limit = query_integer(query, "tail", 19, 100)
    else:
        prefix = []
        entries = roots
        limit = query_integer(query, "recent", 10, 100)
    eligible = sorted((row for row in entries if before is None or comment_key(row) < before),
                      key=comment_key, reverse=True)
    page = eligible[:limit]
    if page and len(eligible) > limit:
        response_headers["X-Multica-Next-Before"], response_headers["X-Multica-Next-Before-Id"] = comment_key(page[-1])
    if thread is None:
        page = [row for root in page for row in (root, *replies[root["id"]])]
    return [comment_response(row) for row in prefix + page]


def read_workspace(db, path, query, headers, transitions):
    if path == MEMBERS:
        members = db.execute("SELECT actor, role FROM member WHERE workspace=? ORDER BY actor", (WORKSPACE,))
        return [{**user(row["actor"]), "user_id": row["actor"],
                 "workspace_id": WORKSPACE, "role": row["role"]} for row in members]
    if path in ("/api/issues", "/api/issues/search"):
        return list_issues(db, query)
    if path == ISSUE_API:
        return issue_response(db)
    if path == ISSUE_API + "/comments":
        return discussion(db, query, headers)
    if path == ISSUE_API + "/active-task":
        return {"tasks": []}
    if path == "/api/issue-statuses":
        keys = STATUS_NAMES if transitions else (issue_response(db)["status"],)
        return {"statuses": [{"key": key, "name": STATUS_NAMES[key], "workspace_id": WORKSPACE} for key in keys]}
    if path in ("/api/projects", "/api/projects/search"):
        return {"projects": [], "total": 0, "has_more": False}
    if path == "/api/inbox/unread-count":
        return {"count": 0}
    if path in ("/api/runtimes", "/api/agents", "/api/inbox", ISSUE_API + "/task-runs"):
        return []
    raise Failure(404, "route_unavailable")


def android_route(db, method, url, auth, body, actor, slug, deliveries, response_headers, transitions, attachments, length):
    path = url.path
    if method == "POST" and path == "/auth/send-code":
        return send_code(db, body, deliveries)
    if method == "POST" and path == "/auth/verify-code":
        return verify_code(db, body)
    if not actor:
        raise Failure(401, "sign_in")
    if method == "GET" and path == "/api/me":
        return 200, user(actor)
    if method == "POST" and path == "/api/auth/refresh" and not body:
        digest = token_digest(auth.removeprefix("Bearer "))
        db.execute("UPDATE session SET expires=? WHERE digest=?", (time.time() + 3600, digest))
        return 200, {"renewed": False, "check_again_in_seconds": 1800}

    member = db.execute("SELECT role FROM member WHERE workspace=? AND actor=?", (WORKSPACE, actor)).fetchone()
    if method == "GET" and path == "/api/workspaces":
        return 200, [{"id": WORKSPACE, "slug": SLUG, "name": "Android Local Lab"}] if member else []
    if not member:
        raise Failure(403, "member_required")
    # The app can read the membership directory by workspace ID without a slug.
    if slug != SLUG and not (slug is None and method == "GET" and path == MEMBERS):
        raise Failure(403, "workspace_required")
    if attachments:
        result = android_attachments.route(db, method, url, actor, member["role"], body, WORKSPACE, ISSUE)
        if result is not None:
            return result
    if path.startswith(TRANSITIONS):
        action = CONTRACT_PATH.fullmatch(path[len(TRANSITIONS):])
        if not transitions or not action or url.query:
            raise Failure(404, "route_unavailable")
        if action[1] != "preview" and length:
            raise Failure(400, "invalid_operation")
        return route(db, method, CONTRACT + action[0], auth, body, required_kind="transition")
    if path.startswith(CONTRACT) and CONTRACT_PATH.fullmatch(path[len(CONTRACT):]) and not url.query:
        return route(db, method, path, auth, body, required_kind="comment")
    if method == "GET" and not body:
        return 200, read_workspace(db, path, parse_qs(url.query), response_headers, transitions)
    raise Failure(404, "route_unavailable")


def request_source(headers):
    if headers.get("X-Client-Platform") == "mobile" and headers.get("X-Client-OS") == "android":
        return "android"
    hint = headers.get("X-AETHERA94-Source")
    return hint if hint in ("node", "python") else "other"


def request_action(method, path):
    if path.startswith(CONTRACT):
        prefix = TRANSITIONS if path.startswith(TRANSITIONS) else CONTRACT
        match = CONTRACT_PATH.fullmatch(path[len(prefix):])
        if match:
            return match.groups()
        return "contract_other", None
    if path.startswith("/v1/"):
        return "contract_other", None
    if path.startswith(ISSUE_API + "/comments") and method != "GET":
        return "discussion_write", None
    return None, None


class AndroidHandler(Handler):
    protocol_version = "HTTP/1.1"

    def handle_one_request(self):
        self.response_headers = {}
        self.fault = None
        super().handle_one_request()

    def process(self, body, length):
        deliveries = []
        url = urlsplit(self.path)
        auth = self.headers.get("Authorization", "")
        source = request_source(self.headers)
        action, operation = request_action(self.command, url.path)
        with closing(connect(self.server.database)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            actor = session_actor(db, auth)
            db.execute("SAVEPOINT request")
            try:
                status, result = android_route(db, self.command, url, auth, body, actor,
                                               self.headers.get("X-Workspace-Slug"), deliveries, self.response_headers,
                                               self.server.transitions, self.server.attachments, length)
            except Failure as error:
                db.execute("ROLLBACK TO request")
                status, result = error.status, {"error": error.reason}
            if action == "confirm" and status == 201:
                armed = db.execute("SELECT mode FROM confirm_fault WHERE operation=? AND source=?",
                                   (operation, source)).fetchone()
                if armed:
                    self.fault = armed["mode"]
                    if self.fault == "drop-before":
                        db.execute("ROLLBACK TO request")
                    db.execute("DELETE FROM confirm_fault WHERE operation=? AND source=?", (operation, source))
            db.execute("RELEASE request")
            if action:
                self.record(db, action, operation or result.get("operation"), source, actor,
                            status, result.get("error"), body, length)
        for email, code in deliveries:
            self.server.deliver_code(email, code)
        return status, result

    def record(self, db, action, operation, source, actor, status, error, body, length):
        text = body.get("content")
        parent = body.get("parent", body.get("parent_id"))
        parent = parent if isinstance(parent, str) and OPERATION_ID.fullmatch(parent) else None
        digest = token_digest(text).hex() if isinstance(text, str) else None
        db.execute("""INSERT INTO http_event
            (at,source,actor,method,action,operation,status,error,fault,body_bytes,submitted_sha256,submitted_parent)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""",
                   (timestamp(), source, actor, self.command, action, operation,
                    None if self.fault == "drop-before" else status, error, self.fault, length, digest, parent))

    def deliver(self, status, result):
        if isinstance(result, android_attachments.Download):
            self.send_response(status)
            self.send_header("Content-Type", result.mime)
            self.send_header("Content-Length", str(len(result.data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            try:
                self.wfile.write(result.data)
            except (ConnectionError, TimeoutError):
                self.close_connection = True
            return
        if self.fault:
            if self.fault == "timeout-after":
                time.sleep(self.server.fault_delay)
            self.close_connection = True
            try:
                self.connection.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            return
        super().deliver(status, result)

    def end_headers(self):
        if self.close_connection:
            self.send_header("Connection", "close")
        for name, value in self.response_headers.items():
            self.send_header(name, value)
        super().end_headers()

    def do_PUT(self):
        self.dispatch()

    def do_POST(self):
        if self.path != "/api/upload-file":
            return self.dispatch()
        if not self.server.attachments:
            self.close_connection = True
            return self.deliver(404, {"error": "route_unavailable"})
        try:
            # Reject unauthenticated bodies before allocating the bounded multipart buffer.
            # Re-read membership in the write transaction when the upload finishes.
            with closing(connect(self.server.database, read_only=True)) as db:
                actor = session_actor(db, self.headers.get("Authorization", ""))
                if not actor:
                    raise Failure(401, "sign_in")
                if self.headers.get("X-Workspace-Slug") != SLUG:
                    raise Failure(403, "workspace_required")
                member = db.execute("SELECT role FROM member WHERE workspace=? AND actor=?", (WORKSPACE, actor)).fetchone()
                if not member or member["role"] not in ("member", "admin", "owner"):
                    raise Failure(403, "member_required")
            upload = android_attachments.read_upload(self.headers, self.rfile)
            status, result = self.process(upload, int(self.headers["Content-Length"]))
        except Failure as error:
            self.close_connection = True
            status, result = error.status, {"error": error.reason}
        except (ValueError, UnicodeError):
            self.close_connection = True
            status, result = 400, {"error": "invalid_upload"}
        except sqlite3.Error:
            status, result = 503, {"error": "database_unavailable"}
        self.deliver(status, result)


def print_code(email, code):
    print(f"One-time local code for {email}: {code}", flush=True)


def android_server(database, cert, key, *, port=PORT, deliver_code=print_code, fault_delay=TIMEOUT_DELAY,
                   transitions=False, attachments=False):
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(cert, key)
    with closing(connect(database, read_only=not (transitions or attachments))) as db, db:
        db.execute("SELECT 1 FROM http_event LIMIT 1")
        if attachments:
            android_attachments.configure(db, WORKSPACE)
        if transitions:
            ensure_transition_invalidation(db)
            db.executemany("INSERT OR IGNORE INTO workflow VALUES (?,?,1,?,?)",
                           [(WORKSPACE, "todo", None, 0), (WORKSPACE, "review", "review-agent", 1)])
    http = ThreadingHTTPServer(("127.0.0.1", port), AndroidHandler)
    try:
        http.socket = context.wrap_socket(http.socket, server_side=True, do_handshake_on_connect=False)
    except Exception:
        http.server_close()
        raise
    http.database = database
    http.deliver_code = deliver_code
    http.fault_delay = fault_delay
    http.transitions = transitions
    http.attachments = attachments
    return http


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, required=True)
    parser.add_argument("--cert", type=Path, required=True)
    parser.add_argument("--key", type=Path, required=True)
    parser.add_argument("--transitions", action="store_true", help="enable isolated status transition endpoints")
    parser.add_argument("--attachments", action="store_true", help="enable local issue and private chat files")
    parser.add_argument("--port", type=int, default=PORT, help="host loopback port for adb reverse (device port 19893)")
    args = parser.parse_args()
    if not args.db.exists():
        initialize_android(args.db)
    with android_server(args.db, args.cert, args.key, port=args.port,
                        transitions=args.transitions, attachments=args.attachments) as http:
        print(f"Android fixture at https://127.0.0.1:{http.server_port}, parent {PARENT}", flush=True)
        try:
            http.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
