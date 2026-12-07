"""RSI ledger: controller leases, tasks, attempts and evidence (feature 107).

Stable state lives in SQLite under the Git common directory (``superagent/state.sqlite3``),
shared by every worktree of the project.  Tokens are concurrency fences, not an
authentication authority: a process able to write the repository can forge them.

Public API is frozen in specs/107-superagent-development/contracts/controller-task-protocol.md.
"""

from __future__ import annotations

import hashlib
import json
import os
import secrets
import sqlite3
import subprocess
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterable

SCHEMA_VERSION = 1
TASK_STATES = (
    "queued", "running", "verifying", "ready", "merged",
    "blocked", "failed", "interrupted",
)
ACTIVE_STATES = ("running", "verifying", "ready")
EXECUTOR = "claude-code"  # backward-compatible default for v1 tasks
EXECUTORS = ("claude-code", "codex", "kimi")
RISK_ORDER = {"low": 0, "medium": 1, "high": 2}
CONTROLLER_KINDS = ("external", "claude", "codex", "kimi")  # local hosts


class StateError(Exception):
    """Invalid input or illegal state transition."""


def _now() -> int:
    return int(time.time())


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _git(path: Path, *args: str, check: bool = True) -> str:
    proc = subprocess.run(
        ["git", "-C", str(path), *args], capture_output=True, text=True
    )
    if check and proc.returncode != 0:
        raise StateError(f"git {' '.join(args)} failed: {proc.stderr.strip()}")
    return proc.stdout.strip()


def _full_sha(value: Any, field: str = "sha") -> str:
    if not isinstance(value, str) or len(value) != 40 or any(c not in "0123456789abcdef" for c in value):
        raise StateError(f"{field} must be a full lowercase 40-character SHA")
    return value


def _normalize_scope(scope: Iterable[str]) -> list[str]:
    out: list[str] = []
    for raw in scope:
        if not isinstance(raw, str):
            raise StateError("scope entries must be strings")
        p = raw.strip().strip("/")
        if p in ("", ".") or p.startswith("/") or ".." in p.split("/"):
            raise StateError(f"scope must be a repo-relative path without '..': {raw!r}")
        if any(ch in p for ch in "*?["):
            raise StateError(f"scope must not use globs: {raw!r}")
        if p not in out:
            out.append(p)
    if not out:
        raise StateError("scope must not be empty")
    return out


def _overlaps(a: list[str], b: list[str]) -> bool:
    for x in a:
        for y in b:
            if x == y or x.startswith(y + "/") or y.startswith(x + "/"):
                return True
    return False


def _within(paths: Iterable[str], scope: list[str]) -> bool:
    for p in paths:
        if not any(p == s or p.startswith(s + "/") for s in scope):
            return False
    return True


class Store:
    """Ledger bound to one checkout; state is shared through the Git common dir."""

    def __init__(self, root: str | Path) -> None:
        self.root = Path(root).resolve()
        common = _git(self.root, "rev-parse", "--path-format=absolute", "--git-common-dir")
        self.repo = Path(common).parent
        self.home = Path(common) / "superagent"
        self.home.mkdir(parents=True, exist_ok=True)
        self.db_path = self.home / "state.sqlite3"
        self.config = self._load_config()
        self._init_schema()

    # ---- configuration -------------------------------------------------

    def _load_config(self) -> dict[str, Any]:
        path = self.root / ".superagent" / "project.json"
        if not path.exists():
            raise StateError(f"missing project config: {path} (run scripts/RSI/RSI.py install)")
        try:
            cfg = json.loads(path.read_text(encoding="utf-8"))
        except ValueError as exc:
            raise StateError(f"invalid project config: {exc}") from exc
        if not isinstance(cfg, dict):
            raise StateError("project config must be an object")
        for key in ("integration_branch", "integration_worktree", "checks", "integration_checks"):
            if key not in cfg:
                raise StateError(f"project config missing {key}")
        if not isinstance(cfg["checks"], dict) or not isinstance(cfg["integration_checks"], list):
            raise StateError("checks must be an object and integration_checks a list")
        cfg.setdefault("max_workers", 2)
        cfg.setdefault("sensitive_paths", [])
        return cfg

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, timeout=30)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        return conn

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS controllers (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    kind TEXT NOT NULL, owner TEXT NOT NULL,
                    epoch INTEGER NOT NULL, token_hash TEXT NOT NULL,
                    expires_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS tasks (
                    id TEXT PRIMARY KEY, title TEXT NOT NULL, feature TEXT NOT NULL,
                    spec_task TEXT NOT NULL, source TEXT NOT NULL, executor TEXT NOT NULL,
                    worktree TEXT NOT NULL, base_sha TEXT NOT NULL,
                    scope TEXT NOT NULL, depends_on TEXT NOT NULL, checks TEXT NOT NULL,
                    risk TEXT NOT NULL, acceptance TEXT NOT NULL,
                    state TEXT NOT NULL, sha TEXT, summary TEXT, question TEXT,
                    merged_commit TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS attempts (
                    id TEXT PRIMARY KEY, task_id TEXT NOT NULL, worker TEXT NOT NULL,
                    epoch INTEGER NOT NULL, token_hash TEXT NOT NULL,
                    expires_at INTEGER NOT NULL, state TEXT NOT NULL,
                    base_sha TEXT NOT NULL, worktree TEXT NOT NULL,
                    created_at INTEGER NOT NULL, ended_at INTEGER
                );
                CREATE TABLE IF NOT EXISTS evidence (
                    id TEXT PRIMARY KEY, task_id TEXT NOT NULL, kind TEXT NOT NULL,
                    sha TEXT NOT NULL, payload TEXT NOT NULL, created_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS imports (
                    source_hash TEXT PRIMARY KEY, source_path TEXT NOT NULL,
                    imported_at INTEGER NOT NULL
                );
                """
            )
            row = conn.execute("SELECT value FROM meta WHERE key = 'schema_version'").fetchone()
            if row is None:
                conn.execute("INSERT INTO meta(key, value) VALUES ('schema_version', ?)", (str(SCHEMA_VERSION),))
            elif int(row["value"]) != SCHEMA_VERSION:
                raise StateError(f"unsupported ledger schema {row['value']} (expected {SCHEMA_VERSION})")

    # ---- controllers ---------------------------------------------------

    def _controller_row(self, conn: sqlite3.Connection) -> sqlite3.Row | None:
        return conn.execute("SELECT * FROM controllers WHERE id = 1").fetchone()

    def _assert_controller(self, conn: sqlite3.Connection, token: str) -> sqlite3.Row:
        if not isinstance(token, str) or not token:
            raise StateError("controller token required")
        row = self._controller_row(conn)
        if row is None or row["token_hash"] != _hash(token):
            raise StateError("controller token is not current")
        if int(row["expires_at"]) < _now():
            raise StateError("controller lease expired; takeover first")
        return row

    def assert_controller(self, token: str) -> sqlite3.Row:
        with self._connect() as conn:
            return self._assert_controller(conn, token)

    @contextmanager
    def controller_write(self, token: str):
        """Fence a short operation against concurrent ledger writes and rotation."""
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            self._assert_controller(conn, token)
            yield conn

    def handover(self, token: str, kind: str, owner: str, ttl: int = 3600) -> dict[str, Any]:
        """Explicitly transfer control without cancelling or relaunching workers."""
        if kind not in CONTROLLER_KINDS or not isinstance(owner, str) or not owner.strip():
            raise StateError("handover needs a supported kind and a non-empty owner")
        if ttl <= 0:
            raise StateError("ttl must be positive")
        new_token = secrets.token_urlsafe(32)
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            current = self._assert_controller(conn, token)
            epoch = int(current["epoch"]) + 1
            expires = _now() + ttl
            conn.execute(
                "UPDATE controllers SET kind=?, owner=?, epoch=?, token_hash=?, expires_at=? WHERE id=1",
                (kind, owner.strip(), epoch, _hash(new_token), expires),
            )
        return {"token": new_token, "epoch": epoch, "expires_at": expires, "kind": kind}

    def takeover(self, kind: str, owner: str, ttl: int = 3600) -> dict[str, Any]:
        if kind not in CONTROLLER_KINDS:
            raise StateError(f"kind must be one of {CONTROLLER_KINDS}")
        if not owner or not isinstance(owner, str):
            raise StateError("owner required")
        if ttl <= 0:
            raise StateError("ttl must be positive")
        token = secrets.token_urlsafe(32)
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = self._controller_row(conn)
            now = _now()
            if row is not None and int(row["expires_at"]) >= now:
                conn.rollback()
                raise StateError(
                    f"controller {row['kind']}:{row['owner']} still holds a lease until {row['expires_at']}; "
                    "wait for expiry or reconcile explicitly"
                )
            epoch = (int(row["epoch"]) if row else 0) + 1
            conn.execute(
                "INSERT INTO controllers(id, kind, owner, epoch, token_hash, expires_at) "
                "VALUES (1, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET "
                "kind=excluded.kind, owner=excluded.owner, epoch=excluded.epoch, "
                "token_hash=excluded.token_hash, expires_at=excluded.expires_at",
                (kind, owner, epoch, _hash(token), now + ttl),
            )
        return {"token": token, "epoch": epoch, "expires_at": now + ttl, "kind": kind}

    def heartbeat(self, token: str, ttl: int = 3600) -> dict[str, Any]:
        row = self.assert_controller(token)
        if ttl <= 0:
            raise StateError("ttl must be positive")
        expires = _now() + ttl
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = self._assert_controller(conn, token)
            conn.execute("UPDATE controllers SET expires_at = ? WHERE id = 1", (expires,))
        return {"epoch": int(row["epoch"]), "expires_at": expires}

    # ---- tasks ---------------------------------------------------------

    def add_task(self, token: str, data: dict[str, Any]) -> dict[str, Any]:
        self.assert_controller(token)
        if not isinstance(data, dict):
            raise StateError("task must be an object")
        required = ("id", "title", "feature", "spec_task", "source", "worktree", "base_sha", "scope", "checks", "risk", "acceptance")
        missing = [k for k in required if k not in data]
        if missing:
            raise StateError(f"task missing fields: {', '.join(missing)}")
        if not isinstance(data["id"], str) or not data["id"].strip():
            raise StateError("task id must be a non-empty string")
        if data["source"] not in ("user", "external"):
            raise StateError("source must be user or external")
        executor = data.get("executor", EXECUTOR)
        if executor not in EXECUTORS:
            raise StateError(f"executor must be one of {EXECUTORS}")
        if data["risk"] not in RISK_ORDER:
            raise StateError("risk must be low, medium or high")
        scope = _normalize_scope(data["scope"])
        base_sha = _full_sha(data["base_sha"], "base_sha")
        worktree = Path(data["worktree"])
        if worktree.is_absolute():
            raise StateError("worktree must be repo-relative")
        resolved = (self.repo / worktree).resolve()
        if self.repo not in resolved.parents or not resolved.exists():
            raise StateError(f"worktree must be an existing directory inside the repo: {worktree}")
        listed = _git(self.repo, "worktree", "list", "--porcelain").splitlines()
        if f"worktree {resolved}" not in listed:
            raise StateError(f"path is not a registered Git worktree: {worktree}")
        checks = data["checks"]
        if not isinstance(checks, list) or not all(isinstance(c, str) for c in checks):
            raise StateError("checks must be a list of configured check names")
        unknown = [c for c in checks if c not in self.config["checks"]]
        if unknown:
            raise StateError(f"unknown checks: {', '.join(unknown)}")
        depends = data.get("depends_on") or []
        if not isinstance(depends, list) or not all(isinstance(d, str) for d in depends):
            raise StateError("depends_on must be a list of task ids")
        sensitive = [p for p in self.config.get("sensitive_paths", [])
                     for s in scope
                     if s == p or s.startswith(str(p).rstrip("/") + "/")
                     or str(p) == s or str(p).startswith(s.rstrip("/") + "/")]
        risk = data["risk"]
        if sensitive and RISK_ORDER[risk] < RISK_ORDER["high"]:
            risk = "high"
        now = _now()
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            self._assert_controller(conn, token)
            if conn.execute("SELECT 1 FROM tasks WHERE id = ?", (data["id"],)).fetchone():
                conn.rollback()
                raise StateError(f"task already exists: {data['id']}")
            for dep in depends:
                if not conn.execute("SELECT 1 FROM tasks WHERE id = ?", (dep,)).fetchone():
                    conn.rollback()
                    raise StateError(f"dependency not registered: {dep}")
            conn.execute(
                "INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    data["id"], data["title"], data["feature"], data["spec_task"], data["source"],
                    executor, str(worktree), base_sha, json.dumps(scope), json.dumps(depends),
                    json.dumps(checks), risk, data["acceptance"], "queued", None, None, None,
                    None, now, now,
                ),
            )
        return self.task(data["id"])

    def _task_row(self, conn: sqlite3.Connection, task_id: str) -> sqlite3.Row:
        row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
        if row is None:
            raise StateError(f"unknown task: {task_id}")
        return row

    @staticmethod
    def _task_dict(row: sqlite3.Row) -> dict[str, Any]:
        out = dict(row)
        for key in ("scope", "depends_on", "checks"):
            out[key] = json.loads(out[key])
        return out

    def task(self, task_id: str) -> dict[str, Any]:
        with self._connect() as conn:
            return self._task_dict(self._task_row(conn, task_id))

    def rules_check(self, worktree: Path) -> str:
        """Fail closed when a checkout's AGENTS.md differs from integration.

        The approved rule is the committed blob on ``integration_branch``; the
        checkout's working file must match it. This is the dispatch-time gate
        behind ``scripts/bot/rules-sync.sh``.
        """
        branch = str(self.config["integration_branch"])
        approved = _git(
            self.repo, "rev-parse", f"{branch}:AGENTS.md", check=False
        ).strip()
        if len(approved) != 40:
            raise StateError(
                f"rules gate: cannot read {branch}:AGENTS.md; merge the rule first"
            )
        agents = worktree / "AGENTS.md"
        if not agents.is_file():
            raise StateError("rules gate: worktree has no AGENTS.md")
        actual = _git(self.repo, "hash-object", str(agents), check=False).strip()
        if actual != approved:
            raise StateError(
                "rules_drift: worktree AGENTS.md differs from "
                f"{branch} (approved {approved[:12]}, actual {actual[:12]}); "
                "merge the rule into integration first"
            )
        return approved

    def claim(self, token: str, task_id: str, worker: str, ttl: int = 3600,
              executor: str | None = None) -> dict[str, Any]:
        controller = self.assert_controller(token)
        if not worker:
            raise StateError("worker required")
        if ttl <= 0:
            raise StateError("ttl must be positive")
        now = _now()
        attempt_token = secrets.token_urlsafe(32)
        attempt_id = "att_" + secrets.token_hex(8)
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            controller = self._assert_controller(conn, token)
            task = self._task_row(conn, task_id)
            # Rules gate: a claimed checkout must already carry the
            # integration-approved AGENTS.md. A task may be claimed before its
            # worktree exists; prepare enforces the same check again.
            worktree_path = self.repo / task["worktree"]
            if worktree_path.exists():
                try:
                    self.rules_check(worktree_path)
                except StateError:
                    conn.rollback()
                    raise
            if executor is not None and executor != task["executor"]:
                raise StateError(f"task executor is {task['executor']}, not {executor}")
            state = task["state"]
            if state not in ("queued",):
                conn.rollback()
                raise StateError(f"task {task_id} is {state}, not claimable")
            for dep in json.loads(task["depends_on"]):
                dep_row = self._task_row(conn, dep)
                if dep_row["state"] != "merged":
                    conn.rollback()
                    raise StateError(f"dependency {dep} is {dep_row['state']}")
            running = conn.execute(
                "SELECT COUNT(*) FROM attempts WHERE state = 'active' AND expires_at > ?", (now,)
            ).fetchone()[0]
            if int(running) >= int(self.config["max_workers"]):
                conn.rollback()
                raise StateError(f"max_workers={self.config['max_workers']} reached")
            for other in conn.execute("SELECT * FROM tasks WHERE state IN ('running','verifying','ready')"):
                if other["id"] == task_id:
                    continue
                if other["worktree"] == task["worktree"]:
                    conn.rollback()
                    raise StateError(f"worktree {task['worktree']} is busy with {other['id']}")
                if _overlaps(json.loads(task["scope"]), json.loads(other["scope"])):
                    conn.rollback()
                    raise StateError(f"scope overlaps with {other['id']}")
            conn.execute(
                "INSERT INTO attempts VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (attempt_id, task_id, worker, int(controller["epoch"]), _hash(attempt_token),
                 now + ttl, "active", task["base_sha"], task["worktree"], now, None),
            )
            conn.execute("UPDATE tasks SET state = 'running', updated_at = ? WHERE id = ?", (now, task_id))
            result = self._task_dict(self._task_row(conn, task_id))
        return {"attempt_token": attempt_token, "attempt_id": attempt_id, "task": result}

    def _attempt_by_token(self, conn: sqlite3.Connection, attempt_token: str) -> sqlite3.Row:
        row = conn.execute(
            "SELECT * FROM attempts WHERE token_hash = ?", (_hash(attempt_token),)
        ).fetchone()
        if row is None:
            raise StateError("unknown attempt token")
        return row

    def report(self, attempt_token: str, data: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(data, dict):
            raise StateError("result must be an object")
        status = data.get("status")
        if status not in ("DONE", "BLOCKED", "NEEDS_DECISION"):
            raise StateError("status must be DONE, BLOCKED or NEEDS_DECISION")
        now = _now()
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            attempt = self._attempt_by_token(conn, attempt_token)
            if attempt["state"] != "active":
                conn.rollback()
                raise StateError(f"attempt is {attempt['state']}, not active")
            if int(attempt["expires_at"]) < now:
                conn.rollback()
                raise StateError("attempt lease expired; reconcile first")
            task = self._task_row(conn, attempt["task_id"])
            if task["state"] != "running":
                conn.rollback()
                raise StateError(f"task is {task['state']}, expected running")
            if status != "DONE":
                question = str(data.get("question") or "").strip()
                conn.execute(
                    "UPDATE tasks SET state = 'blocked', summary = ?, question = ?, updated_at = ? WHERE id = ?",
                    (str(data.get("summary") or ""), question or None, now, task["id"]),
                )
                conn.execute("UPDATE attempts SET state = 'ended', ended_at = ? WHERE id = ?", (now, attempt["id"]))
                return self._task_dict(self._task_row(conn, task["id"]))
            sha = _full_sha(data.get("sha"), "sha")
            worktree = self.repo / task["worktree"]
            head = _git(worktree, "rev-parse", "HEAD")
            if head != sha:
                raise StateError("reported sha is not the worktree HEAD")
            if sha == task["base_sha"]:
                raise StateError("reported sha equals base_sha; no commit")
            dirty = _git(worktree, "status", "--porcelain", "--untracked-files=normal")
            if dirty:
                raise StateError("worktree has uncommitted or untracked changes")
            changed = _git(worktree, "diff", "--name-only", f"{task['base_sha']}..{sha}").splitlines()
            scope = json.loads(task["scope"])
            if not changed:
                raise StateError("commit range is empty")
            if not _within(changed, scope):
                raise StateError(f"commit touches paths outside scope: {', '.join(sorted(set(changed) - set(scope)))}")
            conn.execute(
                "UPDATE tasks SET state = 'verifying', sha = ?, summary = ?, question = ?, updated_at = ? WHERE id = ?",
                (sha, str(data.get("summary") or ""), None, now, task["id"]),
            )
            conn.execute("UPDATE attempts SET state = 'ended', ended_at = ? WHERE id = ?", (now, attempt["id"]))
            return self._task_dict(self._task_row(conn, task["id"]))

    def reconcile(self, token: str, task_id: str, resolution: str) -> dict[str, Any]:
        self.assert_controller(token)
        if resolution not in ("retry", "blocked"):
            raise StateError("resolution must be retry or blocked")
        now = _now()
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            self._assert_controller(conn, token)
            task = self._task_row(conn, task_id)
            attempt = conn.execute(
                "SELECT * FROM attempts WHERE task_id = ? ORDER BY created_at DESC LIMIT 1", (task_id,)
            ).fetchone()
            if task["state"] == "merged":
                conn.rollback()
                raise StateError("task is merged; nothing to reconcile")
            if attempt is not None and attempt["state"] == "active" and int(attempt["expires_at"]) >= now:
                conn.rollback()
                raise StateError("attempt lease is still active")
            if attempt is not None:
                conn.execute("UPDATE attempts SET state = 'interrupted', ended_at = ? WHERE id = ?", (now, attempt["id"]))
            if resolution == "retry":
                worktree = self.repo / task["worktree"]
                if _git(worktree, "status", "--porcelain", "--untracked-files=normal"):
                    conn.rollback()
                    raise StateError("worktree is dirty; commit or clean it before retrying")
            state = "queued" if resolution == "retry" else "blocked"
            conn.execute("UPDATE tasks SET state = ?, updated_at = ? WHERE id = ?", (state, now, task_id))
            return self._task_dict(self._task_row(conn, task_id))

    # ---- evidence ------------------------------------------------------

    def record_evidence(self, token: str, task_id: str, data: dict[str, Any]) -> dict[str, Any]:
        self.assert_controller(token)
        if not isinstance(data, dict):
            raise StateError("evidence must be an object")
        kind = data.get("kind")
        if kind not in ("check", "review", "approval", "merge"):
            raise StateError("evidence kind must be check, review, approval or merge")
        if kind == "merge":
            raise StateError("merge evidence is written by integrate only")
        sha = _full_sha(data.get("sha"), "sha")
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            self._assert_controller(conn, token)
            task = self._task_row(conn, task_id)
            if task["sha"] != sha:
                raise StateError("evidence sha does not match the task's verified commit")
            if kind == "check":
                name = data.get("name")
                if not isinstance(name, str) or not name:
                    raise StateError("check evidence needs a name")
                payload = {
                    "name": name,
                    "exit_code": int(data.get("exit_code", 1)),
                    "cwd": str(data.get("cwd") or ""),
                    "started_at": data.get("started_at"),
                    "ended_at": data.get("ended_at"),
                    "log": str(data.get("log") or ""),
                }
                if payload["exit_code"] == 0 and not payload["ended_at"]:
                    raise StateError("a passing check needs start and end timestamps")
            elif kind == "review":
                verdict = data.get("verdict")
                if verdict not in ("PASS", "FAIL", "WAIVED"):
                    raise StateError("review verdict must be PASS, FAIL or WAIVED")
                payload = {"verdict": verdict, "source": str(data.get("source") or ""),
                           "reason": str(data.get("reason") or "")}
            else:
                quote = str(data.get("user_quote") or "").strip()
                source = str(data.get("source") or "").strip()
                scopes = data.get("scopes")
                if not quote or source not in ("user", "external"):
                    raise StateError("approval needs user_quote and source=user|external")
                if not isinstance(scopes, list) or not scopes:
                    raise StateError("approval needs a non-empty scopes list")
                payload = {"user_quote": quote, "source": source, "scopes": scopes}
            evidence_id = "ev_" + secrets.token_hex(8)
            conn.execute(
                "INSERT INTO evidence VALUES (?,?,?,?,?,?)",
                (evidence_id, task_id, kind, sha, json.dumps(payload, ensure_ascii=False), _now()),
            )
            return {"id": evidence_id, "task": task_id, "kind": kind, "sha": sha, **payload}

    def evidence(self, task_id: str) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM evidence WHERE task_id = ? ORDER BY created_at", (task_id,)
            ).fetchall()
        return [{"id": r["id"], "kind": r["kind"], "sha": r["sha"],
                 "payload": json.loads(r["payload"]), "created_at": r["created_at"]} for r in rows]

    def mark_failed(self, token: str, task_id: str, stage: str, detail: str = "") -> dict[str, Any]:
        """Record a real terminal failure for a task whose batch did not land."""
        self.assert_controller(token)
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            self._assert_controller(conn, token)
            task = self._task_row(conn, task_id)
            if task["state"] not in ("running", "verifying", "ready"):
                raise StateError(f"task is {task['state']}, not in an integrable state")
            conn.execute(
                "UPDATE tasks SET state = 'failed', summary = ?, updated_at = ? WHERE id = ?",
                (f"{stage}: {detail}".strip(), _now(), task_id),
            )
            return self._task_dict(self._task_row(conn, task_id))

    def mark_ready(self, token: str, task_id: str) -> dict[str, Any]:
        self.assert_controller(token)
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            self._assert_controller(conn, token)
            task = self._task_row(conn, task_id)
            if task["state"] != "verifying":
                raise StateError(f"task is {task['state']}, expected verifying")
            conn.execute("UPDATE tasks SET state = 'ready', updated_at = ? WHERE id = ?", (_now(), task_id))
            return self._task_dict(self._task_row(conn, task_id))

    def mark_merged(self, token: str, task_id: str, commit: str) -> dict[str, Any]:
        commit = _full_sha(commit, "commit")
        with self.controller_write(token) as conn:
            self._mark_merged(conn, task_id, commit)
            return self._task_dict(self._task_row(conn, task_id))

    def _mark_merged(self, conn: sqlite3.Connection, task_id: str, commit: str) -> None:
        task = self._task_row(conn, task_id)
        if task["state"] != "ready":
            raise StateError(f"task is {task['state']}, expected ready")
        conn.execute(
            "UPDATE tasks SET state = 'merged', merged_commit = ?, updated_at = ? WHERE id = ?",
            (commit, _now(), task_id),
        )
        conn.execute(
            "INSERT INTO evidence VALUES (?,?,?,?,?,?)",
            ("ev_" + secrets.token_hex(8), task_id, "merge", task["sha"],
             json.dumps({"commit": commit}), _now()),
        )

    # ---- status --------------------------------------------------------

    def snapshot(self) -> dict[str, Any]:
        now = _now()
        with self._connect() as conn:
            ctrl = self._controller_row(conn)
            tasks = [self._task_dict(r) for r in conn.execute("SELECT * FROM tasks ORDER BY created_at")]
            attempts = [dict(r) for r in conn.execute(
                "SELECT id, task_id, worker, state, expires_at, created_at FROM attempts ORDER BY created_at"
            )]
        controller = None
        if ctrl is not None:
            controller = {"kind": ctrl["kind"], "owner": ctrl["owner"], "epoch": int(ctrl["epoch"]),
                          "expires_at": int(ctrl["expires_at"]),
                          "lease_stale": int(ctrl["expires_at"]) < now}
        next_action = []
        for t in tasks:
            evidence = self.evidence(t["id"])
            checks_ok = t["state"] in ("verifying", "ready", "merged") and all(
                e["payload"].get("exit_code") == 0 for e in evidence if e["kind"] == "check"
            )
            approvals = [e for e in evidence if e["kind"] == "approval" and "merge" in e["payload"]["scopes"]]
            if t["state"] == "queued":
                next_action.append({"task": t["id"], "action": "claim"})
            elif t["state"] == "blocked" and t.get("question"):
                next_action.append({"task": t["id"], "action": "answer_question", "question": t["question"]})
            elif t["state"] == "verifying" and checks_ok and approvals:
                next_action.append({"task": t["id"], "action": "review_then_integrate"})
            elif t["state"] == "verifying" and not approvals:
                next_action.append({"task": t["id"], "action": "awaiting_approval"})
            elif t["state"] == "ready" and not approvals:
                next_action.append({"task": t["id"], "action": "awaiting_approval"})
        return {"schema_version": SCHEMA_VERSION, "controller": controller,
                "tasks": tasks, "attempts": attempts, "next_action": next_action}

    def write_snapshot(self) -> dict[str, Any]:
        snap = self.snapshot()
        (self.home / "status.json").write_text(
            json.dumps(snap, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        lines = ["# RSI status", ""]
        ctrl = snap["controller"]
        lines.append(f"- controller: {ctrl['kind']}:{ctrl['owner']} epoch={ctrl['epoch']}" if ctrl else "- controller: none")
        for t in snap["tasks"]:
            lines.append(f"- {t['id']} [{t['state']}] risk={t['risk']} sha={t['sha'] or '-'}")
        for item in snap["next_action"]:
            lines.append(f"  - next: {item['action']} {item['task']}")
        (self.home / "status.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
        return snap

    # ---- legacy import -------------------------------------------------

    def import_legacy(self, token: str, source: str | Path, apply: bool = False) -> dict[str, Any]:
        self.assert_controller(token)
        src = Path(source)
        if not src.is_absolute():
            src = self.root / src
        if not src.is_dir():
            raise StateError(f"legacy source is not a directory: {src}")
        state_md = src / "state.md"
        runs = src / "runs.jsonl"
        if not state_md.exists() and not runs.exists():
            raise StateError("legacy source has neither state.md nor runs.jsonl")
        digest = hashlib.sha256()
        for path in (state_md, runs):
            if path.exists():
                digest.update(path.read_bytes())
        source_hash = digest.hexdigest()
        with self._connect() as conn:
            already = conn.execute("SELECT 1 FROM imports WHERE source_hash = ?", (source_hash,)).fetchone()
        plan = {"source": str(src), "source_hash": source_hash,
                "already_imported": bool(already), "apply": bool(apply), "imported": 0}
        if already or not apply:
            return plan
        # Legacy rows become blocked leads only; no DONE is promoted to success.
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            self._assert_controller(conn, token)
            for index, line in enumerate(runs.read_text(encoding="utf-8").splitlines() if runs.exists() else []):
                line = line.strip()
                if not line:
                    continue
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                task_id = f"legacy-{source_hash[:8]}-{index}"
                if conn.execute("SELECT 1 FROM tasks WHERE id = ?", (task_id,)).fetchone():
                    continue
                now = _now()
                conn.execute(
                    "INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (task_id, f"legacy {row.get('kind','row')} {index}", "legacy", "legacy",
                     "external", EXECUTOR, ".", "0" * 40, json.dumps(["legacy-import"]), json.dumps([]),
                     json.dumps([]), "high", "imported lead; verify by hand",
                     "blocked", None, "imported from legacy runs.jsonl; not verified",
                     "imported legacy record; rerun deliberately", None, now, now),
                )
                plan["imported"] += 1
            conn.execute("INSERT INTO imports VALUES (?,?,?)", (source_hash, str(src), _now()))
        return plan
