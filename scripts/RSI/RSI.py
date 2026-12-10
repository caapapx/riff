#!/usr/bin/env python3
"""RSI CLI (feature 107 ledger compatibility).

Archived/legacy: the current single-writer flow does not use this CLI; keep it only for probing old ledger records. See AGENTS.md for execution and authorization.

Commands mirror specs/107-superagent-development/contracts/controller-task-protocol.md.
Output is JSON on stdout; failures exit 2 with a reason on stderr.  This tool never
spawns a model, never pushes, never approves on the user's behalf.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from rsi_exec import integrate, verify  # noqa: E402
from rsi_portable import install  # noqa: E402
from rsi_state import CONTROLLER_KINDS, EXECUTORS, StateError, Store  # noqa: E402
from rsi_host import normalize_result, prepare  # noqa: E402


def _json_arg(value: str) -> dict:
    path = Path(value)
    text = path.read_text(encoding="utf-8") if path.exists() else value
    try:
        data = json.loads(text)
    except ValueError as exc:
        raise StateError(f"--file is neither a JSON file nor JSON text: {exc}") from exc
    if not isinstance(data, dict):
        raise StateError("--file must contain a JSON object")
    return data


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="RSI")
    p.add_argument("--root", default=".", help="checkout the command runs from (default: cwd)")
    sub = p.add_subparsers(dest="command", required=True)

    from rsi_session import cli
    cli(sub)
    sub.add_parser("status", help="print ledger status; also writes status.json/status.md")
    from rsi_continuity import add_parser
    add_parser(sub)
    from rsi_adhoc import add_parser as add_adhoc_parser
    add_adhoc_parser(sub)
    t = sub.add_parser("takeover"); t.add_argument("--kind", required=True, choices=CONTROLLER_KINDS)
    t.add_argument("--owner", required=True); t.add_argument("--ttl", type=int, default=3600)
    ho = sub.add_parser("handover"); ho.add_argument("--controller", required=True)
    ho.add_argument("--kind", choices=CONTROLLER_KINDS, required=True)
    ho.add_argument("--owner", required=True); ho.add_argument("--ttl", type=int, default=3600)
    hp = sub.add_parser("prepare"); hp.add_argument("--controller", required=True)
    hp.add_argument("--task", required=True)
    rr = sub.add_parser("read-result"); rr.add_argument("--executor", choices=EXECUTORS, required=True)
    rr.add_argument("--file", required=True)
    h = sub.add_parser("heartbeat"); h.add_argument("--controller", required=True)
    h.add_argument("--ttl", type=int, default=3600)
    a = sub.add_parser("task-add"); a.add_argument("--controller", required=True)
    a.add_argument("--file", required=True, help="task JSON file or literal JSON")
    c = sub.add_parser("claim"); c.add_argument("--controller", required=True)
    c.add_argument("--task", required=True); c.add_argument("--worker", required=True)
    c.add_argument("--ttl", type=int, default=3600)
    c.add_argument("--executor", choices=EXECUTORS, help="must match the task executor")
    r = sub.add_parser("report"); r.add_argument("--attempt", required=True)
    r.add_argument("--file", required=True)
    rc = sub.add_parser("reconcile"); rc.add_argument("--controller", required=True)
    rc.add_argument("--task", required=True); rc.add_argument("--resolution", required=True,
                                                              choices=["retry", "blocked"])
    v = sub.add_parser("verify"); v.add_argument("--controller", required=True)
    v.add_argument("--task", required=True); v.add_argument("--check", required=True)
    rv = sub.add_parser("review"); rv.add_argument("--controller", required=True)
    rv.add_argument("--task", required=True); rv.add_argument("--file", required=True)
    au = sub.add_parser("authorize"); au.add_argument("--controller", required=True)
    au.add_argument("--task", required=True); au.add_argument("--file", required=True)
    rd = sub.add_parser("ready"); rd.add_argument("--controller", required=True)
    rd.add_argument("--task", required=True)
    ig = sub.add_parser("integrate"); ig.add_argument("--controller", required=True)
    ig.add_argument("--tasks", nargs="+", required=True)
    il = sub.add_parser("import-legacy"); il.add_argument("--controller", required=True)
    il.add_argument("--source", required=True); il.add_argument("--apply", action="store_true")
    ins = sub.add_parser("install"); ins.add_argument("--target", required=True)
    ins.add_argument("--source", default=str(Path(__file__).resolve().parents[2]))
    ins.add_argument("--apply", action="store_true")
    return p


def run(args: argparse.Namespace) -> dict:
    if args.command == 'session':
        from rsi_session import run_session
        import sqlite3
        import subprocess
        try:
            return run_session(args)
        except (ValueError, OSError, sqlite3.Error, subprocess.CalledProcessError) as exc:
            raise StateError(str(exc)) from exc
    if args.command == "adhoc":
        from rsi_adhoc import run as adhoc_run
        result = adhoc_run(args)
        if args.adhoc_command == "check" and result.get("engineering") != "passed":
            raise StateError(f"check failed (exit={result['exit_code']}); evidence={result['id']}; log={result['log']}")
        return result
    if args.command == "continuity":
        from rsi_continuity import run as continuity_run
        result = continuity_run(args)
        if args.continuity_command == "check" and result.get("engineering") != "passed":
            raise StateError(f"check failed (exit={result['exit_code']}); evidence={result['id']}; log={result['log']}")
        return result
    if args.command == "install":
        result = install(args.source, args.target, apply=args.apply)
        if not result.get("ok"):
            raise StateError("install refused: " + "; ".join(result.get("collisions", [])))
        return result
    if args.command == "read-result":
        return {"result": normalize_result(args.executor, args.file)}
    store = Store(args.root)
    if args.command == "handover":
        return store.handover(args.controller, args.kind, args.owner, args.ttl)
    if args.command == "prepare":
        return prepare(store, args.controller, args.task)
    if args.command == "status":
        snap = store.write_snapshot()
        return {"controller": snap["controller"], "tasks": snap["tasks"],
                "next_action": snap["next_action"]}
    if args.command == "takeover":
        return store.takeover(args.kind, args.owner, args.ttl)
    if args.command == "heartbeat":
        return store.heartbeat(args.controller, args.ttl)
    if args.command == "task-add":
        return store.add_task(args.controller, _json_arg(args.file))
    if args.command == "claim":
        return store.claim(args.controller, args.task, args.worker, args.ttl, executor=args.executor)
    if args.command == "report":
        return store.report(args.attempt, _json_arg(args.file))
    if args.command == "reconcile":
        return store.reconcile(args.controller, args.task, args.resolution)
    if args.command == "verify":
        result = verify(store, args.controller, args.task, args.check)
        if not result["ok"]:
            raise StateError(f"check {result['check']} exited {result['exit_code']}; see {result['log']}")
        return result
    if args.command == "review":
        data = _json_arg(args.file)
        data["kind"] = "review"
        return store.record_evidence(args.controller, args.task, data)
    if args.command == "authorize":
        data = _json_arg(args.file)
        data["kind"] = "approval"
        return store.record_evidence(args.controller, args.task, data)
    if args.command == "ready":
        return store.mark_ready(args.controller, args.task)
    if args.command == "integrate":
        result = integrate(store, args.controller, args.tasks)
        if not result.get("ok"):
            raise StateError(f"integration failed: {json.dumps(result, ensure_ascii=False)}")
        return result
    if args.command == "import-legacy":
        return store.import_legacy(args.controller, args.source, apply=args.apply)
    raise StateError(f"unknown command: {args.command}")


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    try:
        result = run(args)
    except StateError as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        print(f"RSI: {exc}", file=sys.stderr)
        return 2
    print(json.dumps({"ok": True, **result}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
