import http.client
import json
import os
import ssl
import subprocess
import sys
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from urllib.parse import urlencode

from android_service import (
    CONTRACT, ISSUE, ISSUE_API, MEMBERS, PARENT, SLUG, TRANSITIONS, WORKSPACE, android_server, connect,
    initialize_android,
)
from android_tls import generate_tls
from service import token_digest

DIRECTORY = Path(__file__).resolve().parent
ANDROID_HEADERS = {"X-Client-Platform": "mobile", "X-Client-OS": "android"}


class AndroidFixtureCase(unittest.TestCase):
    attachments = False
    @classmethod
    def setUpClass(cls):
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(folder.cleanup)
        cls.tls = Path(folder.name) / "tls"
        generate_tls(cls.tls, os.environ.get("AETHERA94_OPENSSL", "openssl"))
        cls.context = ssl.create_default_context(cafile=str(cls.tls / "ca.pem"))

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.db = Path(folder.name) / "android.sqlite"
        initialize_android(self.db)
        self.codes = {}
        self.transitions = False
        self.start()
        self.addCleanup(self.stop)
        self.token = self.login()

    def start(self):
        self.server = android_server(
            self.db, self.tls / "server.crt", self.tls / "server.key", port=0,
            deliver_code=self.codes.__setitem__, fault_delay=0.8, transitions=self.transitions,
            attachments=self.attachments,
        )
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.02})
        self.thread.start()

    def stop(self):
        self.server.shutdown()
        self.thread.join()
        self.server.server_close()

    def enable_transitions(self):
        self.stop()
        self.transitions = True
        self.start()

    def request(self, method, path, body=None, *, bearer="", timeout=5, source="android", slug=SLUG):
        headers = (ANDROID_HEADERS if source == "android" else {"X-AETHERA94-Source": source}).copy()
        if slug:
            headers["X-Workspace-Slug"] = slug
        if bearer:
            headers["Authorization"] = "Bearer " + bearer
        if body is not None:
            headers["Content-Type"] = "application/json"
        conn = http.client.HTTPSConnection("127.0.0.1", self.server.server_port, timeout=timeout, context=self.context)
        try:
            conn.request(method, path, json.dumps(body).encode() if body is not None else None, headers)
            response = conn.getresponse()
            return response.status, json.load(response), dict(response.getheaders())
        finally:
            conn.close()

    def login(self, actor="alice"):
        email = f"{actor}@aethera94.invalid"
        self.assertEqual(self.request("POST", "/auth/send-code", {"email": email})[0], 200)
        status, login, _ = self.request("POST", "/auth/verify-code", {"email": email, "code": self.codes[email]})
        self.assertEqual((status, login["user"]["id"]), (200, actor))
        return login["token"]

    def get(self, path, **kwargs):
        return self.request("GET", path, bearer=self.token, **kwargs)

    def post(self, path, body=None, **kwargs):
        return self.request("POST", path, body, bearer=self.token, **kwargs)

    def preview(self, parent, content="  exact body 范例\n"):
        status, reply, _ = self.post(CONTRACT + "preview", {"kind": "comment", "content": content, "parent": parent})
        self.assertEqual(status, 200, reply)
        self.assertEqual(reply["preview"]["draft"], {"kind": "comment", "content": content, "parent": parent})
        return reply["operation"]

    def admin(self, *args):
        run = subprocess.run(
            [sys.executable, "-B", str(DIRECTORY / "android_admin.py"), "--db", str(self.db), *args],
            check=True, capture_output=True,
        )
        return json.loads(run.stdout)

    def evidence(self, operation, *, expected_count, parent=None):
        report = self.admin("ledger", "--operation", operation)
        row, = report["operations"]
        self.assertEqual((row["comment_count"], row["receipt_count"], row["queue_count"]), (expected_count, expected_count, 0))
        self.assertEqual(row["parent"], parent)
        if expected_count == 1:
            comment, = row["comments"]
            receipt = row["receipt"]
            self.assertEqual(comment, {key: receipt[key] for key in comment})
            self.assertEqual((comment["actor"], comment["parent"], comment["sha256"]),
                             ("alice", parent, row["preview_sha256"]))
        return report

class AndroidContractTest(AndroidFixtureCase):
    def test_login_and_scoped_android_reads(self):
        email = "alice@aethera94.invalid"
        self.assertEqual(self.request("POST", "/auth/verify-code", {"email": email, "code": self.codes[email]})[0], 401)
        self.assertEqual(self.request("GET", "/api/me")[0], 401)
        self.assertEqual(self.get("/api/me")[1]["email"], email)
        self.assertFalse(self.post("/api/auth/refresh")[1]["renewed"])
        self.assertEqual(self.get("/api/workspaces", slug=None)[1][0]["id"], WORKSPACE)
        self.assertEqual(self.get(MEMBERS, slug=None)[1][0]["role"], "member")
        self.assertEqual(self.get(MEMBERS, slug="wrong")[0], 403)
        self.assertEqual(self.get(ISSUE_API)[1]["revision"], 1)
        self.assertEqual(self.get("/api/issues?limit=30&offset=0")[1]["issues"][0]["id"], ISSUE)
        self.assertEqual(self.get("/api/issues?limit=30&offset=30")[1], {"issues": [], "total": 1})
        self.assertEqual(self.get("/api/issues/search?q=LOCAL-93")[1]["issues"][0]["id"], ISSUE)
        self.assertEqual(self.get("/api/projects?limit=30&offset=0")[1],
                         {"projects": [], "total": 0, "has_more": False})
        self.assertEqual(self.get(ISSUE_API + "/active-task")[1], {"tasks": []})
        self.assertEqual(self.get(ISSUE_API + "/task-runs")[1], [])
        root, = self.get(ISSUE_API + "/comments?thread=" + PARENT + "&tail=0&summary=true")[1]
        self.assertEqual((root["id"], root["author_id"], root["parent_id"]), (PARENT, "bob", None))

    def test_comment_only_and_workspace_boundary(self):
        transition = {"kind": "transition", "target": "review"}
        self.assertEqual(self.post(CONTRACT + "preview", transition)[0], 400)
        self.assertEqual(self.post(TRANSITIONS + "preview", transition)[0], 404)
        self.assertEqual(self.post("/v1/workspaces/lab/issues/sample/preview", transition)[0], 404)
        self.assertEqual(self.post(ISSUE_API + "/comments", {"content": "Legacy write"})[0], 404)
        self.assertEqual(self.request("PUT", ISSUE_API, {"status": "review"}, bearer=self.token)[0], 404)
        self.assertEqual(self.post(CONTRACT + "preview", {"kind": "comment", "parent": ISSUE, "content": "wrong parent"})[0], 404)
        self.assertEqual(self.admin("ledger")["totals"],
                         {"seed_comments": 1, "submitted_comments": 0, "receipts": 0, "queue": 0, "issue_revision": 1})

    def test_read_then_bodyless_confirm_reuse_one_tls_connection(self):
        self.enable_transitions()
        operation = self.post(TRANSITIONS + "preview", {"kind": "transition", "target": "review"})[1]["operation"]
        headers = {"X-Workspace-Slug": SLUG, "Authorization": "Bearer " + self.token}
        conn = http.client.HTTPSConnection("127.0.0.1", self.server.server_port, context=self.context, timeout=3)
        self.addCleanup(conn.close)
        conn.request("GET", ISSUE_API + "/comments?recent=1", headers=headers)
        reply = conn.getresponse()
        self.assertEqual((reply.version, reply.status), (11, 200))
        reply.read()
        live_socket = conn.sock
        self.assertIsNotNone(live_socket)
        conn.request("POST", TRANSITIONS + "confirm/" + operation, headers=headers)
        confirmed = conn.getresponse()
        self.assertIs(conn.sock, live_socket)
        self.assertIsNone(confirmed.getheader("X-Multica-Next-Before"))
        self.assertEqual((confirmed.status, json.load(confirmed)["operation"]), (201, operation))

    def test_transitions_readback_replay_and_queue_intent(self):
        self.enable_transitions()
        statuses = self.get("/api/issue-statuses")[1]["statuses"]
        self.assertEqual([(row["key"], row["workspace_id"]) for row in statuses],
                         [("todo", WORKSPACE), ("review", WORKSPACE)])
        for revision, old, target, handler, queue in (
            (1, "todo", "review", "review-agent", ["review-agent"]), (2, "review", "todo", None, []),
        ):
            draft = {"kind": "transition", "target": target}
            status, plan, _ = self.post(TRANSITIONS + "preview", draft)
            self.assertEqual(status, 200)
            op = plan["operation"]
            self.assertEqual(plan["preview"], {"draft": draft, "from": old, "workflow_version": 1, "handler": handler,
                                              "queue": queue, "issue": ISSUE, "workspace": WORKSPACE, "revision": revision})
            receipt_path = TRANSITIONS + "receipt/" + op
            confirm_path = TRANSITIONS + "confirm/" + op
            self.assertEqual(self.get(receipt_path)[:2], (404, {"error": "no_receipt"}))
            self.assertEqual(self.post(confirm_path, {})[0], 400)
            with ThreadPoolExecutor(max_workers=2) as pool:
                calls = [pool.submit(self.post, confirm_path) for _ in range(2)]
                responses = [call.result() for call in calls]
            self.assertEqual(sorted(r[0] for r in responses), [200, 201])
            receipt = {"operation": op, "actor": "alice", "kind": "transition", "issue": ISSUE,
                       "workspace": WORKSPACE, "revision": revision + 1, "from": old, "workflow_version": 1,
                       "status": target, "handler": handler, "queue": queue}
            self.assertEqual([r[1] for r in responses], [receipt, receipt])
            self.assertEqual(self.get(receipt_path)[:2], (200, receipt))
            issue = self.get(ISSUE_API)[1]
            self.assertEqual((issue["status"], issue["status_name"], issue["assignee_id"], issue["revision"]),
                             (target, target.capitalize(), handler, revision + 1))
            self.assertEqual(issue["assignee_type"], "agent" if handler else None)
            self.assertEqual(self.get("/api/issues?statuses=" + target)[1]["issues"], [issue])
            evidence, = self.admin("ledger", "--operation", op)["operations"]
            self.assertEqual((evidence["receipt"], evidence["queued_handlers"]), (receipt, queue))
        self.assertEqual(self.admin("ledger")["totals"],
                         {"seed_comments": 1, "submitted_comments": 0, "receipts": 2, "queue": 1, "issue_revision": 3})

    def test_transition_paths_and_receipts_are_scoped_to_kind_and_actor(self):
        self.enable_transitions()
        draft = {"kind": "transition", "target": "review"}
        comment = self.preview(None)
        self.assertEqual(self.post(CONTRACT + "preview", draft)[0], 400)
        self.assertEqual(self.post(TRANSITIONS + "preview", {"kind": "comment", "content": "test", "parent": None})[0], 400)
        self.assertEqual(self.post(TRANSITIONS + "confirm/" + comment)[0], 404)
        self.assertEqual(self.get(TRANSITIONS + "receipt/" + comment)[0], 404)
        op = self.post(TRANSITIONS + "preview", draft)[1]["operation"]
        confirm = TRANSITIONS + "confirm/" + op
        receipt = TRANSITIONS + "receipt/" + op
        self.assertEqual(self.post(CONTRACT + "confirm/" + op)[0], 404)
        self.assertEqual(self.get(CONTRACT + "receipt/" + op)[0], 404)
        bob = self.login("bob")
        self.assertEqual(self.request("POST", confirm, bearer=bob)[0], 404)
        self.admin("role", "alice", "guest")
        self.assertEqual(self.post(confirm)[0], 403)
        self.assertEqual(self.get(receipt)[0], 403)
        self.assertEqual(self.admin("ledger")["totals"]["issue_revision"], 1)
        self.admin("role", "alice", "member")
        self.admin("fault", op, "drop-after")
        with self.assertRaises(http.client.RemoteDisconnected):
            self.post(confirm)
        self.stop()
        self.start()
        self.assertEqual(self.get(receipt)[1]["operation"], op)
        self.assertEqual(self.request("GET", receipt, bearer=bob)[0], 404)
        self.assertEqual(self.get(CONTRACT + "receipt/" + op)[0], 404)
        self.assertEqual(self.admin("ledger")["totals"]["queue"], 1)

    def test_transition_read_only_recovery_identifies_expired_and_changed_uncommitted_plans(self):
        self.enable_transitions()
        draft = {"kind": "transition", "target": "review"}
        for edit, reason in (("version=version+1", "preview_changed"),
                             ("handler='new-agent'", "preview_changed"), ("enqueue=0", "preview_changed"),
                             (None, "preview_expired")):
            op = self.post(TRANSITIONS + "preview", draft)[1]["operation"]
            self.admin("fault", op, "drop-before")
            with self.assertRaises(http.client.RemoteDisconnected):
                self.post(TRANSITIONS + "confirm/" + op)
            with closing(connect(self.db)) as db, db:
                if edit:
                    db.execute("UPDATE workflow SET " + edit + " WHERE workspace=? AND target='review'", (WORKSPACE,))
                else:
                    db.execute("UPDATE plan SET expires=0 WHERE id=?", (op,))
            self.assertEqual(self.get(TRANSITIONS + "receipt/" + op)[:2], (409, {"error": reason}))
            if edit == "handler='new-agent'":
                with closing(connect(self.db)) as db, db:
                    db.execute("UPDATE workflow SET handler='review-agent' WHERE target='review'")
                self.assertEqual(self.post(TRANSITIONS + "confirm/" + op)[:2], (409, {"error": "preview_changed"}))
            self.assertEqual(self.admin("ledger")["totals"],
                             {"seed_comments": 1, "submitted_comments": 0, "receipts": 0, "queue": 0, "issue_revision": 1})
        old = self.post(TRANSITIONS + "preview", draft)[1]["operation"]
        second = self.post(TRANSITIONS + "preview", draft)[1]["operation"]
        self.assertEqual(self.post(TRANSITIONS + "confirm/" + second)[0], 201)
        self.assertEqual(self.get(TRANSITIONS + "receipt/" + old)[:2], (409, {"error": "preview_changed"}))
        self.assertEqual(self.post(TRANSITIONS + "confirm/" + old)[:2], (409, {"error": "preview_changed"}))
        self.assertEqual(self.get(TRANSITIONS + "receipt/" + second)[0], 200)

    def test_root_and_exact_direct_reply_in_discussion(self):
        parent = None
        for revision in (2, 3, 4):
            operation = self.preview(parent)
            status, result, _ = self.post(CONTRACT + "confirm/" + operation)
            self.assertEqual((status, result["parent"], result["revision"]), (201, parent, revision))
            self.assertEqual(self.get(CONTRACT + "receipt/" + operation)[1], result)
            discussion = self.get(ISSUE_API + "/comments?recent=10")[1]
            stored, = [row for row in discussion if row["id"] == result["id"]]
            self.assertEqual((stored["parent_id"], stored["content"]), (parent, result["content"]))
            report = self.evidence(operation, expected_count=1, parent=parent)
            self.assertEqual(report["requests"][0]["submitted_sha256"], token_digest(stored["content"]).hex())
            self.assertEqual(report["requests"][0]["submitted_parent"], parent)
            self.assertNotIn(stored["content"], json.dumps(report, ensure_ascii=False))
            parent = result["id"]
        path = ISSUE_API + "/comments?" + urlencode({"thread": parent, "tail": 1})
        first = self.get(path)
        self.assertEqual(first[1][-1]["id"], parent)
        second = self.get(path + "&" + urlencode({
            "before": first[2]["X-Multica-Next-Before"], "before_id": first[2]["X-Multica-Next-Before-Id"],
        }))
        self.assertEqual(second[1][-1]["id"], first[1][-1]["parent_id"])

    def test_revocation_rejects_both_write_and_receipt_and_can_be_restored(self):
        for parent in (None, PARENT):
            with self.subTest(parent=parent):
                old = self.preview(parent, "existing visible comment")
                self.assertEqual(self.post(CONTRACT + "confirm/" + old)[0], 201)
                blocked = self.preview(parent)
                self.admin("role", "alice", "guest")
                self.assertEqual(self.get(MEMBERS)[1][0]["role"], "guest")
                self.assertEqual(self.get(ISSUE_API + "/comments?recent=10")[0], 200)
                self.assertEqual(self.post(CONTRACT + "confirm/" + blocked)[:2], (403, {"error": "member_required"}))
                self.assertEqual(self.get(CONTRACT + "receipt/" + blocked)[0], 403)
                self.assertEqual(self.get(CONTRACT + "receipt/" + old)[0], 403)
                self.assertEqual(self.post(CONTRACT + "confirm/" + old)[0], 403)
                self.evidence(blocked, expected_count=0, parent=parent)
                self.admin("role", "alice", "member")
                fresh = self.preview(parent)
                self.assertEqual(self.post(CONTRACT + "confirm/" + fresh)[0], 201)
                self.evidence(fresh, expected_count=1, parent=parent)
                bob = self.login("bob")
                self.assertEqual(self.request("GET", CONTRACT + "receipt/" + fresh, bearer=bob)[0], 404)

    def test_concurrent_bodyless_confirms_use_one_operation(self):
        for parent in (None, PARENT):
            with self.subTest(parent=parent):
                operation = self.preview(parent)
                self.assertEqual(self.post(CONTRACT + "confirm/" + operation, {"content": "replacement"})[0], 400)
                with ThreadPoolExecutor(max_workers=2) as executor:
                    path = CONTRACT + "confirm/" + operation
                    first, second = [future.result() for future in [executor.submit(self.post, path) for _ in range(2)]]
                self.assertEqual(sorted([first[0], second[0]]), [200, 201])
                self.assertEqual(first[1], second[1])
                report = self.evidence(operation, expected_count=1, parent=parent)
                self.assertEqual([row["body_bytes"] for row in report["requests"] if row["status"] in (200, 201)][1:], [0, 0])

    def test_drop_before_commit_keeps_original_pending_with_no_side_effects(self):
        for parent in (None, PARENT):
            with self.subTest(parent=parent):
                operation = self.preview(parent)
                self.admin("fault", operation, "drop-before")
                with self.assertRaises(http.client.RemoteDisconnected):
                    self.post(CONTRACT + "confirm/" + operation)
                self.assertEqual(self.get(CONTRACT + "receipt/" + operation)[:2], (404, {"error": "no_receipt"}))
                report = self.evidence(operation, expected_count=0, parent=parent)
                self.assertEqual(report["totals"]["issue_revision"], 1)
                self.assertEqual(report["armed_faults"], [])
                self.assertEqual([row["status"] for row in report["requests"]], [200, None, 404])
                self.assertEqual([row["body_bytes"] for row in report["requests"]][1:], [0, 0])

    def test_drop_after_commit_recovers_by_receipt_after_reconnect_and_restart(self):
        for parent in (None, PARENT):
            for restart in (False, True):
                with self.subTest(parent=parent, restart=restart):
                    operation = self.preview(parent)
                    self.admin("fault", operation, "drop-after")
                    with self.assertRaises(http.client.RemoteDisconnected):
                        self.post(CONTRACT + "confirm/" + operation)
                    if restart:
                        self.stop()
                        self.start()
                        self.token = self.login()
                    status, result, _ = self.get(CONTRACT + "receipt/" + operation)
                    self.assertEqual((status, result["operation"], result["parent"]), (200, operation, parent))
                    report = self.evidence(operation, expected_count=1, parent=parent)
                    self.assertEqual([row["action"] for row in report["requests"]], ["preview", "confirm", "receipt"])
                    self.assertEqual([row["body_bytes"] for row in report["requests"]][1:], [0, 0])
                    self.assertEqual(report["requests"][1]["fault"], "drop-after")

    def test_timeout_then_explicit_reconfirm_reuses_the_receipt(self):
        for parent in (None, PARENT):
            with self.subTest(parent=parent):
                operation = self.preview(parent)
                self.admin("fault", operation, "timeout-after", "--source", "python")
                with self.assertRaises(TimeoutError):
                    self.post(CONTRACT + "confirm/" + operation, timeout=0.3, source="python")
                self.assertEqual(self.post(CONTRACT + "confirm/" + operation)[0], 200)
                report = self.evidence(operation, expected_count=1, parent=parent)
                confirms = [row for row in report["requests"] if row["action"] == "confirm"]
                self.assertEqual([(row["source"], row["status"], row["fault"], row["body_bytes"]) for row in confirms],
                                 [("python", 201, "timeout-after", 0), ("android", 200, None, 0)])


if __name__ == "__main__":
    unittest.main(verbosity=2)
