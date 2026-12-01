import hashlib
import http.client
import json
import uuid

from android_attachments import CHAT, CHAT_PATH, RECEIVED_BYTES, RECEIVED_FILE, RECEIVED_MESSAGE
from android_attachments import MAX_BYTES
from android_service import ISSUE, ISSUE_API, SLUG, WORKSPACE
from test_android_contract import AndroidFixtureCase


class AndroidAttachmentTest(AndroidFixtureCase):
    attachments = True

    def raw(self, method, path, data=None, headers=None, bearer=None):
        conn = http.client.HTTPSConnection("127.0.0.1", self.server.server_port, context=self.context)
        try:
            conn.request(method, path, body=data, headers={"Authorization": "Bearer " + (bearer or self.token),
                         "X-Workspace-Slug": SLUG, **(headers or {})})
            result = conn.getresponse()
            return result.status, result.read()
        finally:
            conn.close()

    def upload(self, field, target, *, actor=None, name="联调.bin", data=b"\x00\x00\xfe\xff\r\nend\r\n"):
        boundary = uuid.uuid4().hex
        body = (f'--{boundary}\r\nContent-Disposition: form-data; name="{field}"\r\n\r\n{target}\r\n'
                f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{name}"\r\n'
                f'Content-Type: application/octet-stream\r\n\r\n').encode() + data + f'\r\n--{boundary}--\r\n'.encode()
        status, raw = self.raw("POST", "/api/upload-file", body,
                               {"Content-Type": "multipart/form-data; boundary=" + boundary}, actor)
        return status, json.loads(raw)

    def test_issue_upload_list_download_and_restart(self):
        exact = bytes(range(256)) * 266 + b"\r\n"  # larger than the JSON request limit
        status, row = self.upload("issue_id", ISSUE, data=exact)
        self.assertEqual((status, row["filename"], row["size_bytes"], row["issue_id"], row["workspace_id"]),
                         (200, "联调.bin", len(exact), ISSUE, WORKSPACE))
        self.assertIsNone(row["chat_session_id"])
        self.assertEqual(self.get(ISSUE_API)[1]["revision"], 2)
        self.assertEqual(self.get(ISSUE_API + "/attachments")[1], [row])
        self.stop()
        self.start()
        self.assertEqual(self.get("/api/attachments/" + row["id"])[1], row)
        status, downloaded = self.raw("GET", row["download_url"])
        self.assertEqual((status, hashlib.sha256(downloaded).digest()), (200, hashlib.sha256(exact).digest()))

    def test_private_chat_file_bind_and_private_history(self):
        original = self.get(CHAT_PATH + "/messages/page")[1]["messages"][0]
        self.assertEqual(original["id"], RECEIVED_MESSAGE)
        received = original["attachments"][0]
        self.assertEqual((received["chat_session_id"], received["chat_message_id"]), (CHAT, RECEIVED_MESSAGE))
        self.assertEqual(self.raw("GET", received["download_url"]), (200, RECEIVED_BYTES))
        self.assertEqual(self.get(ISSUE_API + "/attachments")[1], [])
        bob = self.login("bob")
        self.assertEqual(self.request("GET", "/api/chat/sessions", bearer=bob)[1], [])
        self.assertEqual(self.request("GET", CHAT_PATH + "/messages/page", bearer=bob)[0], 404)
        self.assertEqual(self.raw("GET", received["download_url"], bearer=bob)[0], 404)
        self.assertEqual(self.upload("chat_session_id", CHAT, actor=bob)[0], 404)
        _, upload = self.upload("chat_session_id", CHAT)
        submission = str(uuid.uuid4())
        payload = {"submission_id": submission, "content": "请查收", "attachment_ids": [upload["id"]]}
        path = CHAT_PATH + "/messages"
        self.assertEqual(self.post(path, {**payload, "attachment_ids": [upload["id"], RECEIVED_FILE]})[0], 400)
        self.assertIsNone(self.get("/api/attachments/" + upload["id"])[1]["chat_message_id"])
        status, receipt, _ = self.post(path, payload)
        self.assertEqual((status, receipt["attachment_ids"]), (201, [upload["id"]]))
        self.assertEqual(self.post(path, payload)[:2], (200, receipt))
        self.assertEqual(self.post(path, {"submission_id": submission, "content": ""})[0], 409)
        page = self.get(CHAT_PATH + "/messages/page?limit=1")[1]
        message, = page["messages"]
        attached, = message["attachments"]
        self.assertEqual((message["id"], attached["chat_message_id"], attached["id"]),
                         (receipt["message_id"], message["id"], upload["id"]))
        self.assertEqual(self.get(CHAT_PATH + "/messages/page?before_id=" + message["id"])[1]["messages"], [original])
        self.assertEqual(self.get(ISSUE_API + "/attachments")[1], [])

    def test_refuse_wrong_scope_and_guest_writes(self):
        self.assertEqual(self.raw("POST", "/api/upload-file", headers={"Content-Length": str(MAX_BYTES + 65537)})[0], 413)
        self.assertEqual(self.upload("issue_id", str(uuid.uuid4()))[0], 403)
        self.assertEqual(self.upload("workspace_id", WORKSPACE)[0], 400)
        self.assertEqual(self.upload("chat_session_id", str(uuid.uuid4()))[0], 404)
        self.admin("role", "alice", "guest")
        self.assertEqual(self.upload("issue_id", ISSUE)[0], 403)
        self.assertEqual(self.get(ISSUE_API + "/attachments")[1], [])
        self.assertEqual(self.get("/api/attachments/" + RECEIVED_FILE)[0], 404)
        self.assertEqual(self.get(CHAT_PATH + "/messages/page")[0], 404)
        self.assertEqual(self.get(ISSUE_API)[1]["revision"], 1)
