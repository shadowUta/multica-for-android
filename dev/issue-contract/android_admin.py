"""Control and audit a local Android issue fixture through its SQLite database."""
import argparse
import json
import sqlite3
from contextlib import closing
from pathlib import Path

from android_service import FAULTS, ISSUE, NAMES, OPERATION_ID, PARENT, SOURCES, WORKSPACE, connect
from service import timestamp, token_digest


def set_role(db, actor, role):
    member = db.execute("SELECT role FROM member WHERE workspace=? AND actor=?", (WORKSPACE, actor)).fetchone()
    if not member:
        raise ValueError("Synthetic member was not found")
    prior = member["role"]
    if prior != role:
        db.execute("UPDATE member SET role=? WHERE workspace=? AND actor=?", (role, WORKSPACE, actor))
        db.execute("INSERT INTO role_event (at,actor,previous_role,role) VALUES(?,?,?,?)",
                   (timestamp(), actor, prior, role))
    return {"actor": actor, "previous_role": prior, "role": role}


def arm_fault(db, operation, source, mode):
    plan = db.execute("SELECT result FROM plan WHERE id=? AND workspace=? AND issue=?",
                      (operation, WORKSPACE, ISSUE)).fetchone()
    if not plan or plan["result"] is not None:
        raise ValueError("Expected a previewed operation without a receipt")
    db.execute("INSERT OR REPLACE INTO confirm_fault VALUES (?,?,?)", (operation, source, mode))
    return {"operation": operation, "source": source, "fault": mode}


def operation_evidence(db, plan):
    view = json.loads(plan["snapshot"])
    draft = view["draft"]
    receipt = json.loads(plan["result"]) if plan["result"] is not None else None
    queue = [row["handler"] for row in db.execute("SELECT handler FROM queue WHERE operation=?", (plan["id"],))]
    common = {"operation": plan["id"], "actor": plan["actor"], "kind": draft["kind"],
              "preview_revision": view["revision"], "receipt_count": int(receipt is not None),
              "queue_count": len(queue), "queued_handlers": queue}
    if draft["kind"] == "transition":
        return {**common, "preview": view, "receipt": receipt}
    comments = [
        {"id": row["id"], "actor": row["author"], "parent": row["parent"], "sha256": token_digest(row["content"]).hex()}
        for row in db.execute("SELECT * FROM comment WHERE operation=? ORDER BY rowid", (plan["id"],))
    ]
    receipt_fields = None
    if receipt is not None:
        receipt_fields = {"id": receipt["id"], "actor": receipt["actor"],
                          "parent": receipt["parent"], "sha256": token_digest(receipt["content"]).hex(),
                          "revision": receipt["revision"]}
    return {
        **common, "parent": draft["parent"], "preview_sha256": token_digest(draft["content"]).hex(),
        "comment_count": len(comments), "comments": comments, "receipt": receipt_fields,
    }


def ledger(db, operation=None):
    suffix = "" if operation is None else " WHERE operation=?"
    params = () if operation is None else (operation,)
    requests = [dict(row) for row in db.execute("SELECT * FROM http_event" + suffix + " ORDER BY seq", params)]
    if operation is None:
        plans = db.execute("SELECT * FROM plan WHERE issue=? AND workspace=? ORDER BY rowid", (ISSUE, WORKSPACE))
    else:
        plans = db.execute("SELECT * FROM plan WHERE issue=? AND workspace=? AND id=?", (ISSUE, WORKSPACE, operation))
    operations = [operation_evidence(db, plan) for plan in plans]
    if operation and not operations:
        raise ValueError("Operation was not found in this fixture")
    roles = [dict(row) for row in db.execute("SELECT * FROM role_event ORDER BY seq")]
    armed = [dict(row) for row in db.execute("SELECT * FROM confirm_fault" + suffix + " ORDER BY operation, source", params)]
    totals = dict(db.execute("""SELECT
        (SELECT COUNT(*) FROM comment WHERE id=?) AS seed_comments,
        (SELECT COUNT(*) FROM comment WHERE issue=? AND id<>?) AS submitted_comments,
        (SELECT COUNT(result) FROM plan WHERE issue=?) AS receipts,
        (SELECT COUNT(*) FROM queue) AS queue,
        (SELECT revision FROM issue WHERE id=?) AS issue_revision""", (PARENT, ISSUE, PARENT, ISSUE, ISSUE)).fetchone())
    issue_state = dict(db.execute("SELECT status, handler, revision FROM issue WHERE id=?", (ISSUE,)).fetchone())
    return {"workspace": WORKSPACE, "issue": ISSUE, "issue_state": issue_state, "seed_parent": PARENT, "totals": totals,
            "requests": requests, "operations": operations, "role_changes": roles, "armed_faults": armed}


def parse_operation(value):
    if not OPERATION_ID.fullmatch(value):
        raise argparse.ArgumentTypeError("Expected an operation UUID")
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, required=True)
    commands = parser.add_subparsers(dest="command", required=True)
    role = commands.add_parser("role", help="change write and receipt access for a synthetic member")
    role.add_argument("actor", choices=NAMES)
    role.add_argument("role", choices=("member", "guest"))
    arm = commands.add_parser("fault", help="arm one fault for a matching confirmation")
    arm.add_argument("operation", type=parse_operation)
    arm.add_argument("mode", choices=FAULTS)
    arm.add_argument("--source", choices=SOURCES, default="android")
    report = commands.add_parser("ledger", help="emit redacted HTTP and SQLite evidence as JSON")
    report.add_argument("--operation", type=parse_operation)
    args = parser.parse_args()
    try:
        read_only = args.command == "ledger"
        with closing(connect(args.db, read_only=read_only)) as db, db:
            db.execute("BEGIN" if read_only else "BEGIN IMMEDIATE")
            if args.command == "role":
                result = set_role(db, args.actor, args.role)
            elif args.command == "fault":
                result = arm_fault(db, args.operation, args.source, args.mode)
            else:
                result = ledger(db, args.operation)
        print(json.dumps(result, indent=2))
    except (ValueError, sqlite3.Error) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
