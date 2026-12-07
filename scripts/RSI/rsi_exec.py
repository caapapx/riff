"""RSI execution helpers: verification and batch integration (feature 107)."""

from __future__ import annotations

import fcntl
import json
import sqlite3
import subprocess
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from rsi_state import RISK_ORDER, StateError, Store, _full_sha, _git


def _utc() -> str:
    return datetime.now(timezone.utc).isoformat()


@contextmanager
def _locked(store: Store):
    path = store.home / "integration.lock"
    with open(path, "w") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)


def _run_check(store: Store, cwd: Path, spec: dict[str, Any], log_path: Path) -> int:
    argv = spec.get("argv")
    if not isinstance(argv, list) or not argv or not all(isinstance(a, str) for a in argv):
        raise StateError("check.argv must be a non-empty list of strings")
    started = _utc()
    with open(log_path, "w", encoding="utf-8") as log:
        log.write(f"# started {started}\n# cwd {cwd}\n# argv {json.dumps(argv)}\n")
        log.flush()
        proc = subprocess.run(argv, cwd=cwd, stdout=log, stderr=subprocess.STDOUT)
        log.write(f"\n# exit {proc.returncode} at {_utc()}\n")
    return proc.returncode


def verify(store: Store, token: str, task_id: str, check_name: str) -> dict[str, Any]:
    """Run one configured check for a task at its verified SHA."""
    store.assert_controller(token)
    task = store.task(task_id)
    if task["state"] not in ("verifying", "ready"):
        raise StateError(f"task is {task['state']}, expected verifying or ready")
    if not task.get("sha"):
        raise StateError("task has no verified commit")
    if check_name not in task["checks"]:
        raise StateError(f"{check_name} is not declared for task {task_id}")
    spec = store.config["checks"].get(check_name)
    if not isinstance(spec, dict):
        raise StateError(f"unknown check: {check_name}")
    worktree = store.repo / task["worktree"]
    head = _git(worktree, "rev-parse", "HEAD")
    if head != task["sha"]:
        raise StateError("worktree HEAD moved since the task was reported")
    rel_cwd = str(spec.get("cwd") or "")
    cwd = (worktree / rel_cwd).resolve()
    if worktree.resolve() not in cwd.parents and cwd != worktree.resolve():
        raise StateError("check cwd escapes the task worktree")
    log_dir = store.home / "logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%f")
    log_path = log_dir / f"{task_id}-{check_name}-{stamp}.log"
    started = _utc()
    code = _run_check(store, cwd, spec, log_path)
    ended = _utc()
    store.record_evidence(token, task_id, {
        "kind": "check", "sha": task["sha"], "name": check_name,
        "exit_code": code, "cwd": str(cwd), "started_at": started,
        "ended_at": ended, "log": str(log_path),
    })
    return {"task": task_id, "check": check_name, "exit_code": code,
            "ok": code == 0, "log": str(log_path)}


def _readiness(store: Store, task: dict[str, Any]) -> None:
    if task["state"] != "ready":
        raise StateError(f"task {task['id']} is {task['state']}, expected ready")
    if not task["checks"]:
        raise StateError(f"task {task['id']} declares no checks; verification cannot be claimed")
    evidence = store.evidence(task["id"])
    passed = {e["payload"]["name"] for e in evidence
              if e["kind"] == "check" and e["payload"]["exit_code"] == 0 and e["sha"] == task["sha"]}
    missing = [c for c in task["checks"] if c not in passed]
    if missing:
        raise StateError(f"task {task['id']} has no passing check: {', '.join(missing)}")
    approvals = [e for e in evidence
                 if e["kind"] == "approval" and e["sha"] == task["sha"] and "merge" in e["payload"]["scopes"]]
    if not approvals:
        raise StateError(f"task {task['id']} has no merge approval")
    reviews = [e for e in evidence if e["kind"] == "review" and e["sha"] == task["sha"]]
    if any(r["payload"]["verdict"] == "FAIL" for r in reviews):
        raise StateError(f"task {task['id']} has a FAIL review")
    if RISK_ORDER[task["risk"]] >= RISK_ORDER["medium"]:
        if not any(r["payload"]["verdict"] == "PASS" for r in reviews):
            raise StateError(f"task {task['id']} needs a PASS review for risk {task['risk']}")
    if task["risk"] == "high":
        if not any("human-review" in e["payload"]["scopes"] for e in approvals):
            raise StateError(f"task {task['id']} needs a human-review approval scope")


def integrate(store: Store, token: str, task_ids: list[str]) -> dict[str, Any]:
    """Merge ready tasks into a candidate, verify it, then fast-forward integration."""
    store.assert_controller(token)
    if not task_ids:
        raise StateError("integrate needs at least one task")
    if not store.config["integration_checks"]:
        raise StateError("integration_checks is empty; configure project checks before integrating")
    tasks = [store.task(t) for t in task_ids]
    for task in tasks:
        _readiness(store, task)
    int_wt = store.repo / store.config["integration_worktree"]
    branch = store.config["integration_branch"]
    with _locked(store):
        current = _git(int_wt, "symbolic-ref", "--short", "HEAD")
        if current != branch:
            raise StateError(f"integration worktree is on {current}, expected {branch}")
        if _git(int_wt, "status", "--porcelain", "--untracked-files=normal"):
            raise StateError("integration worktree is dirty")
        base = _git(int_wt, "rev-parse", "HEAD")
        batch = f"rsi-batch-{int(time.time())}"
        candidate = store.repo / ".worktrees" / batch
        if candidate.exists():
            raise StateError(f"candidate path already exists: {candidate}")
        _git(store.repo, "worktree", "add", "--detach", str(candidate), base)
        merged = []
        git_advanced = False
        try:
            for task in tasks:
                proc = subprocess.run(
                    ["git", "-C", str(candidate), "merge", "--no-ff",
                     "-m", f"Merge {task['sha']} ({task['id']}) into integration candidate",
                     task["sha"]], capture_output=True, text=True,
                )
                if proc.returncode != 0:
                    subprocess.run(["git", "-C", str(candidate), "merge", "--abort"],
                                   capture_output=True, text=True)
                    for done_id in merged:
                        store.mark_failed(token, done_id, "merge_conflict", f"batch aborted at {task['id']}")
                    store.mark_failed(token, task["id"], "merge_conflict", proc.stderr.strip()[:500])
                    return {"ok": False, "stage": "merge", "task": task["id"],
                            "stderr": proc.stderr.strip(), "candidate": str(candidate),
                            "integration_head": base}
                merged.append(task["id"])
            head = _git(candidate, "rev-parse", "HEAD")
            for name in store.config["integration_checks"]:
                spec = store.config["checks"].get(name)
                if not isinstance(spec, dict):
                    raise StateError(f"unknown integration check: {name}")
                log_path = store.home / "logs" / f"integration-{batch}-{name}.log"
                log_path.parent.mkdir(parents=True, exist_ok=True)
                rel = str(spec.get("cwd") or "")
                cwd = (candidate / rel).resolve()
                if candidate.resolve() not in cwd.parents and cwd != candidate.resolve():
                    raise StateError("integration check cwd escapes the candidate")
                code = _run_check(store, cwd, spec, log_path)
                if code != 0:
                    for task_id in merged:
                        store.mark_failed(token, task_id, "integration_check", f"{name} exited {code}")
                    return {"ok": False, "stage": "integration_check", "check": name,
                            "exit_code": code, "log": str(log_path),
                            "candidate": str(candidate), "integration_head": base}
            with store.controller_write(token) as conn:
                for task in tasks:
                    current_task = store.task(task["id"])
                    if current_task["sha"] != task["sha"]:
                        raise StateError("task SHA changed during the batch")
                    _readiness(store, current_task)
                if _git(int_wt, "symbolic-ref", "--short", "HEAD") != branch:
                    raise StateError("integration branch changed during the batch")
                if _git(int_wt, "rev-parse", "HEAD") != base:
                    raise StateError("integration HEAD moved during the batch")
                if _git(int_wt, "status", "--porcelain", "--untracked-files=normal"):
                    raise StateError("integration worktree became dirty during the batch")
                for task_id in merged:
                    store._mark_merged(conn, task_id, head)
                _git(int_wt, "merge", "--ff-only", head)
                git_advanced = True
        except (StateError, sqlite3.Error) as exc:
            if git_advanced:
                return {"ok": False, "git_advanced": True, "evidence_pending": str(exc),
                        "merged": merged, "integration_head": head, "candidate": str(candidate)}
            for task_id in merged:
                try:
                    store.mark_failed(token, task_id, "interrupted", str(exc)[:500])
                except StateError:
                    pass
            return {"ok": False, "stage": "aborted", "error": str(exc),
                    "candidate": str(candidate), "integration_head": base}
        store.write_snapshot()
        return {"ok": True, "merged": merged, "integration_head": head, "candidate": str(candidate)}
