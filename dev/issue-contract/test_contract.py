import sqlite3
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path

from client import Client, ReplyError
from service import initialize, server


class ContractTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db = Path(temp.name) / "test.db"
        self.accounts = initialize(self.db)
        self.http = self.start()
        self.addCleanup(self.stop)
        self.alice = self.login("alice")

    def start(self):
        http = server(self.db)
        self.thread = threading.Thread(target=http.serve_forever, kwargs={"poll_interval": 0.02})
        self.thread.start()
        return http

    def stop(self):
        self.http.shutdown()
        self.thread.join()
        self.http.server_close()

    def login(self, actor):
        return Client(self.http.server_port, actor, self.accounts[actor])

    def counts(self):
        with closing(sqlite3.connect(self.db)) as db:
            return db.execute("""SELECT (SELECT COUNT(*) FROM comment),
                (SELECT COUNT(result) FROM plan), (SELECT COUNT(*) FROM queue),
                revision,status,handler FROM issue WHERE id='sample'""").fetchone()

    def configure(self, sql, args=()):
        with closing(sqlite3.connect(self.db)) as db, db:
            db.execute(sql, args)

    def comment(self, text, parent=None):
        return {"kind": "comment", "parent": parent, "content": text}

    def error(self, status, reason, func, *args):
        with self.assertRaises(ReplyError) as caught:
            func(*args)
        self.assertEqual((caught.exception.status, caught.exception.reason), (status, reason))

    def test_root_exact_reply_and_nested_reply(self):
        parent = None
        for n in range(1, 4):
            draft = self.comment("  正文 " + str(n) + "\n", parent)
            operation = self.alice.preview(draft)["operation"]
            self.assertEqual(self.counts()[:3], (n-1, n-1, 0))
            result = self.alice.confirm()
            self.assertEqual((result["actor"], result["parent"], result["content"]), ("alice", parent, draft["content"]))
            self.assertEqual(self.alice.receipt(operation), result)
            parent = result["id"]
            self.assertEqual(self.counts()[:4], (n, n, 0, n+1))
            with closing(sqlite3.connect(self.db)) as db:
                self.assertEqual(db.execute("SELECT author,parent,content FROM comment WHERE id=?", (parent,)).fetchone(),
                                 ("alice", draft["parent"], draft["content"]))

    def test_two_concurrent_confirms_create_one_result(self):
        op = self.alice.preview(self.comment("One confirmation"))["operation"]
        url = self.alice.path + "confirm/" + op
        barrier = threading.Barrier(2)
        def confirm():
            barrier.wait(timeout=5)
            return self.alice.request("POST", url, {})
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = [item.result() for item in [pool.submit(confirm), pool.submit(confirm)]]
        self.assertEqual(sorted(x[0] for x in results), [200, 201])
        self.assertEqual(results[0][1], results[1][1])
        self.assertEqual(self.counts()[:3], (1, 1, 0))

    def test_member_becomes_guest_before_confirm(self):
        self.alice.preview(self.comment("draft"))
        self.configure("UPDATE member SET role='guest' WHERE actor='alice'")
        self.error(403, "member_required", self.alice.confirm)
        self.assertIsNone(self.alice.operation)
        self.error(403, "member_required", self.login("visitor").preview, self.comment("text"))
        self.assertEqual(self.counts()[:4], (0, 0, 0, 1))

    def test_receipt_checks_current_role_and_old_session(self):
        op = self.alice.preview(self.comment("accepted"))["operation"]
        self.alice.confirm()
        self.configure("UPDATE member SET role='guest' WHERE actor='alice'")
        self.error(403, "member_required", self.alice.receipt, op)
        self.configure("UPDATE session SET expires=0")
        self.error(401, "sign_in", self.alice.receipt, op)
        self.assertEqual(self.counts()[:4], (1, 1, 0, 2))

    def test_reply_parent_must_belong_to_selected_issue(self):
        self.configure("INSERT INTO issue VALUES ('second','lab',1,'todo',NULL)")
        self.alice.path = "/v1/workspaces/lab/issues/second/"
        self.alice.preview(self.comment("separate discussion"))
        parent = self.alice.confirm()["id"]
        self.alice.path = "/v1/workspaces/lab/issues/sample/"
        self.error(404, "parent_unavailable", self.alice.preview, self.comment("reply", parent))
        self.assertEqual(self.counts(), (1, 1, 0, 1, "todo", None))

    def test_parent_removed_after_preview(self):
        self.alice.preview(self.comment("parent"))
        parent = self.alice.confirm()["id"]
        self.alice.preview(self.comment("reply", parent))
        self.configure("DELETE FROM comment WHERE id=?", (parent,))
        self.error(404, "parent_unavailable", self.alice.confirm)
        self.assertIsNone(self.alice.operation)
        self.assertEqual(self.counts()[:4], (0, 1, 0, 2))

    def test_old_issue_revision_retains_draft_and_requires_confirmation(self):
        draft = self.comment("keep this reply")
        old = self.alice.preview(draft)["operation"]
        bob = self.login("bob")
        bob.preview(self.comment("concurrent update"))
        bob.confirm()
        before = self.counts()
        self.error(409, "preview_changed", self.alice.confirm)
        self.assertEqual(self.alice.draft, draft)
        with self.assertRaises(ValueError):
            self.alice.confirm()
        self.error(404, "no_receipt", self.alice.receipt, old)
        new = self.alice.preview(self.alice.draft)
        self.assertNotEqual(new["operation"], old)
        self.assertEqual(self.counts(), before)
        self.alice.confirm()
        self.assertEqual(self.counts()[:4], (2, 2, 0, 3))

    def test_workflow_edits_at_constant_issue_revision(self):
        draft = {"kind": "transition", "target": "review"}
        for change in ("version=version+1", "handler='other-agent'", "enqueue=0"):
            self.alice.preview(draft)
            self.configure("UPDATE workflow SET " + change)
            self.error(409, "preview_changed", self.alice.confirm)
            self.assertEqual(self.counts(), (0, 0, 0, 1, "todo", None))
        plan = self.alice.preview(draft)
        self.assertEqual(plan["preview"]["queue"], [])
        self.assertEqual(self.alice.confirm()["handler"], "other-agent")
        self.assertEqual(self.counts(), (0, 1, 0, 2, "review", "other-agent"))

    def test_one_transition_one_queue_entry_and_receipt_after_restart(self):
        plan = self.alice.preview({"kind": "transition", "target": "review"})
        result = self.alice.confirm()
        before = self.counts()
        self.assertEqual(before, (0, 1, 1, 2, "review", "review-agent"))
        self.stop()
        self.http = self.start()
        alice = self.login("alice")
        self.assertEqual(alice.receipt(plan["operation"]), result)
        self.assertEqual(alice.request("POST", alice.path+"confirm/"+plan["operation"], {}), (200, result))
        self.assertEqual(self.counts(), before)
        self.error(404, "operation_unavailable", self.login("bob").receipt, plan["operation"])

    def test_ambiguous_reply_only_recovers_by_get(self):
        self.alice.preview(self.comment("lost response"))
        op = self.alice.operation
        send = self.alice.request
        methods = []
        def lose_response(method, path, body=None):
            methods.append(method)
            result = send(method, path, body)
            if method == "POST":
                raise ConnectionResetError()
            return result
        self.alice.request = lose_response
        with self.assertRaises(ConnectionResetError):
            self.alice.confirm()
        with self.assertRaises(ValueError):
            self.alice.confirm()
        self.assertEqual(self.alice.receipt(op)["content"], "lost response")
        self.assertEqual(methods, ["POST", "GET"])
        self.assertEqual(self.counts()[:4], (1, 1, 0, 2))

    def test_queue_failure_rolls_back_transition_and_receipt(self):
        self.alice.preview({"kind": "transition", "target": "review"})
        self.configure("CREATE TRIGGER fail_queue BEFORE INSERT ON queue BEGIN SELECT RAISE(ABORT,'test'); END")
        self.error(503, "database_unavailable", self.alice.confirm)
        self.error(404, "no_receipt", self.alice.receipt, self.alice.operation)
        self.assertEqual(self.counts(), (0, 0, 0, 1, "todo", None))

    def test_expired_plan_cannot_commit(self):
        self.alice.preview(self.comment("expired"))
        self.configure("UPDATE plan SET expires=0")
        self.error(409, "preview_expired", self.alice.confirm)
        self.assertEqual(self.counts()[:4], (0, 0, 0, 1))


if __name__ == "__main__":
    unittest.main(verbosity=2)
