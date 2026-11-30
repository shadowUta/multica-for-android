"""Reference client for a single confirmed operation on the local prototype."""
import argparse
import getpass
import http.client
import json


class ReplyError(Exception):
    def __init__(self, status, reason):
        super().__init__(reason)
        self.status = status
        self.reason = reason


class Client:
    def __init__(self, port, account, password):
        self.port = int(port)
        self.path = "/v1/workspaces/lab/issues/sample/"
        self.token = ""
        self.token = self.request("POST", "/login", {"account": account, "password": password})[1]["token"]
        self.draft = None
        self.operation = None
        self.pending = False

    def request(self, method, path, body=None):
        # Local fixture only. A redirect must not forward the session.
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request(method, path, body=None if body is None else json.dumps(body).encode(),
                         headers={"Content-Type": "application/json", "Authorization": "Bearer " + self.token})
            res = conn.getresponse()
            payload = json.load(res)
            if res.status not in (200, 201):
                raise ReplyError(res.status, payload.get("error", "unexpected_response"))
            return res.status, payload
        finally:
            conn.close()

    def preview(self, draft):
        if self.pending:
            raise ValueError("Read the pending receipt first")
        self.operation = None
        self.draft = draft.copy()
        _, plan = self.request("POST", self.path + "preview", self.draft)
        self.operation = plan["operation"]
        return plan

    def confirm(self):
        if not self.operation or self.pending:
            raise ValueError("A fresh preview and explicit confirmation are required")
        self.pending = True
        try:
            _, result = self.request("POST", self.path + "confirm/" + self.operation, {})
        except ReplyError as error:
            if (error.status, error.reason) in {
                (409, "preview_changed"), (409, "preview_expired"), (409, "transition_unavailable"),
                (404, "parent_unavailable"), (403, "member_required"), (401, "sign_in"),
            }:
                self.pending = False
                self.operation = None
            raise
        self.clear()
        return result

    def receipt(self, operation):
        _, result = self.request("GET", self.path + "receipt/" + operation)
        if operation == self.operation:
            self.clear()
        return result

    def clear(self):
        self.pending = False
        self.operation = None
        self.draft = None


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("port", type=int)
    parser.add_argument("--account", default="alice")
    parser.add_argument("--receipt", help="read the original operation after restart")
    args = parser.parse_args()
    client = Client(args.port, args.account, getpass.getpass("Synthetic account password: "))
    if args.receipt:
        print(client.receipt(args.receipt))
    else:
        kind = input("comment or transition? ").strip()
        if kind == "comment":
            draft = {"kind": kind, "parent": input("Parent comment ID (empty for root): ").strip() or None,
                     "content": input("Text: ")}
        else:
            draft = {"kind": kind, "target": input("Target status (review): ").strip()}
        while True:
            preview = client.preview(draft)
            print(json.dumps(preview, ensure_ascii=False, indent=2))
            if input("Type CONFIRM to submit the displayed operation: ") != "CONFIRM":
                break
            try:
                print(client.confirm())
                break
            except ReplyError as error:
                if error.status == 409 and client.operation is None:
                    print("Preview changed. Draft retained. Read the new preview and confirm again.")
                    continue
                raise
