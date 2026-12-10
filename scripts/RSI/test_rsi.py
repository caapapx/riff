#!/usr/bin/env python3
"""Offline tests for the Superagent toolkit (feature 107) in throwaway Git repos."""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from rsi_exec import integrate, verify  # noqa: E402
from rsi_portable import TOOLKIT, install  # noqa: E402
from rsi_state import StateError, Store  # noqa: E402


def git(cwd: Path, *args: str) -> str:
    proc = subprocess.run(["git", "-C", str(cwd), *args], capture_output=True, text=True)
    if proc.returncode != 0:
        raise AssertionError(f"git {' '.join(args)}: {proc.stderr}")
    return proc.stdout.strip()


class Fixture:
    def __init__(self, root: Path, checks: dict | None = None, integration_checks: list | None = None):
        self.root = root
        git(root, "init", "-q", "-b", "main")
        git(root, "config", "user.name", "Test")
        git(root, "config", "user.email", "test@example.invalid")
        (root / "sample.txt").write_text("base\n")
        (root / "other.txt").write_text("other\n")
        (root / "AGENTS.md").write_text("# Test project rules\n")
        git(root, "add", ".")
        git(root, "commit", "-qm", "base")
        git(root, "branch", "integration")
        (root / ".worktrees").mkdir()
        git(root, "worktree", "add", "-q", str(root / ".worktrees/integration"), "integration")
        git(root, "worktree", "add", "-q", "-b", "task1", str(root / ".worktrees/task1"), "main")
        (root / ".superagent").mkdir()
        self.checks = checks or {
            "ok": {"argv": [sys.executable, "-c", "raise SystemExit(0)"]},
            "bad": {"argv": [sys.executable, "-c", "raise SystemExit(3)"]},
        }
        (root / ".superagent/project.json").write_text(json.dumps({
            "integration_branch": "integration",
            "integration_worktree": ".worktrees/integration",
            "max_workers": 2,
            "checks": self.checks,
            "integration_checks": integration_checks if integration_checks is not None else ["ok"],
            "sensitive_paths": [],
        }))
        self.base = git(root, "rev-parse", "main")

    def task(self, **overrides):
        data = {
            "id": "t1", "title": "test task", "feature": "107-test", "spec_task": "T1",
            "source": "user", "worktree": ".worktrees/task1", "base_sha": self.base,
            "scope": ["sample.txt"], "checks": ["ok"], "risk": "low",
            "acceptance": "sample changes",
        }
        data.update(overrides)
        return data

    def commit(self, content: str = "changed\n", name: str = "sample.txt") -> str:
        path = self.root / ".worktrees/task1" / name
        path.write_text(content)
        git(self.root / ".worktrees/task1", "add", name)
        git(self.root / ".worktrees/task1", "commit", "-qm", "task change")
        return git(self.root / ".worktrees/task1", "rev-parse", "HEAD")


class LedgerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.fx = Fixture(self.root)
        self.store = Store(self.root)
        self.ctrl = self.store.takeover("claude", "main-session")
        self.token = self.ctrl["token"]

    def tearDown(self):
        self.tmp.cleanup()

    def _claim(self, **kwargs):
        return self.store.claim(self.token, "t1", "claude-code", **kwargs)

    def test_takeover_fences_old_controller(self):
        with self.assertRaises(StateError):
            self.store.takeover("external", "grokbot")
        old = self.token
        # Expire the lease without waiting: rewrite the stored expiry.
        with self.store._connect() as conn:
            conn.execute("UPDATE controllers SET expires_at = ? WHERE id = 1", (int(time.time()) - 1,))
        ext = self.store.takeover("external", "grokbot")
        self.assertEqual(ext["epoch"], 2)
        with self.assertRaises(StateError):
            self.store.add_task(old, self.fx.task())
        self.store.add_task(ext["token"], self.fx.task())
        self.assertEqual(self.store.snapshot()["controller"]["kind"], "external")

    def test_claim_report_verify_integrate(self):
        self.store.add_task(self.token, self.fx.task(risk="medium"))
        claim = self._claim()
        sha = self.fx.commit()
        task = self.store.report(claim["attempt_token"], {"status": "DONE", "sha": sha, "summary": "ok"})
        self.assertEqual(task["state"], "verifying")
        v = verify(self.store, self.token, "t1", "ok")
        self.assertTrue(v["ok"])
        self.store.record_evidence(self.token, "t1", {
            "kind": "review", "sha": sha, "verdict": "PASS", "source": "reviewer", "reason": "",
        })
        self.store.record_evidence(self.token, "t1", {
            "kind": "approval", "sha": sha, "user_quote": "ok to merge", "source": "user", "scopes": ["merge"],
        })
        self.store.mark_ready(self.token, "t1")
        result = integrate(self.store, self.token, ["t1"])
        self.assertTrue(result["ok"], result)
        self.assertEqual(self.store.task("t1")["state"], "merged")
        kinds = {e["kind"] for e in self.store.evidence("t1")}
        self.assertIn("merge", kinds)

    def test_claim_blocks_rules_drift(self):
        self.store.add_task(self.token, self.fx.task())
        worktree = self.root / ".worktrees/task1"
        (worktree / "AGENTS.md").write_text("# Different rules\n")
        git(worktree, "add", "AGENTS.md")
        git(worktree, "commit", "-qm", "different rules")
        with self.assertRaisesRegex(StateError, "rules_drift"):
            self.store.claim(self.token, "t1", "worker")

    def test_report_rejects_scope_escape_and_dirty_tree(self):
        self.store.add_task(self.token, self.fx.task())
        claim = self._claim()
        sha = self.fx.commit(name="other.txt")
        with self.assertRaises(StateError):
            self.store.report(claim["attempt_token"], {"status": "DONE", "sha": sha})
        (self.root / ".worktrees/task1/sample.txt").write_text("dirty\n")
        sha2 = sha
        with self.assertRaises(StateError):
            self.store.report(claim["attempt_token"], {"status": "DONE", "sha": sha2})

    def test_claim_rejects_overlapping_scope_and_busy_worktree(self):
        self.store.add_task(self.token, self.fx.task())
        self._claim()
        self.store.add_task(self.token, self.fx.task(id="t2", worktree=".worktrees/task1"))
        with self.assertRaises(StateError):
            self.store.claim(self.token, "t2", "claude-code")

    def test_expired_attempt_blocks_old_report_and_requires_reconcile(self):
        self.store.add_task(self.token, self.fx.task())
        claim = self._claim(ttl=1)
        sha = self.fx.commit()
        with self.store._connect() as conn:
            conn.execute("UPDATE attempts SET expires_at = ? WHERE id = ?",
                         (int(time.time()) - 1, claim["attempt_id"]))
        with self.assertRaises(StateError):
            self.store.report(claim["attempt_token"], {"status": "DONE", "sha": sha})
        with self.assertRaises(StateError):
            self.store.claim(self.token, "t1", "claude-code")  # reservation held
        self.store.reconcile(self.token, "t1", "retry")
        self.assertEqual(self.store.task("t1")["state"], "queued")

    def test_integrate_blocks_without_approval_and_on_failed_check(self):
        self.store.add_task(self.token, self.fx.task(risk="high"))
        claim = self._claim()
        sha = self.fx.commit()
        self.store.report(claim["attempt_token"], {"status": "DONE", "sha": sha})
        verify(self.store, self.token, "t1", "ok")
        self.store.record_evidence(self.token, "t1", {
            "kind": "review", "sha": sha, "verdict": "PASS", "source": "reviewer", "reason": "",
        })
        self.store.mark_ready(self.token, "t1")
        with self.assertRaises(StateError):
            integrate(self.store, self.token, ["t1"])  # high risk needs human-review scope

    def test_failed_integration_check_keeps_integration_head(self):
        self.store.add_task(self.token, self.fx.task(risk="low"))
        claim = self._claim()
        sha = self.fx.commit()
        self.store.report(claim["attempt_token"], {"status": "DONE", "sha": sha})
        verify(self.store, self.token, "t1", "ok")
        self.store.record_evidence(self.token, "t1", {
            "kind": "approval", "sha": sha, "user_quote": "ok to merge", "source": "user", "scopes": ["merge"],
        })
        self.store.mark_ready(self.token, "t1")
        head = git(self.root / ".worktrees/integration", "rev-parse", "HEAD")
        # Point integration_checks at a failing check.
        cfg = json.loads((self.root / ".superagent/project.json").read_text())
        cfg["integration_checks"] = ["bad"]
        (self.root / ".superagent/project.json").write_text(json.dumps(cfg))
        self.store.config["integration_checks"] = ["bad"]  # each CLI call re-reads config
        result = integrate(self.store, self.token, ["t1"])
        self.assertFalse(result["ok"])
        self.assertEqual(result["stage"], "integration_check")
        self.assertEqual(git(self.root / ".worktrees/integration", "rev-parse", "HEAD"), head)
        self.assertEqual(self.store.task("t1")["state"], "failed")
        self.store.reconcile(self.token, "t1", "retry")
        self.assertEqual(self.store.task("t1")["state"], "queued")

    def test_sensitive_path_escalates_from_parent_scope(self):
        self.store.config["sensitive_paths"] = ["apps/control-plane/app/api"]
        task = self.store.add_task(self.token, self.fx.task(scope=["apps"], risk="low"))
        self.assertEqual(task["risk"], "high")

    def test_dot_scope_is_rejected(self):
        with self.assertRaises(StateError):
            self.store.add_task(self.token, self.fx.task(scope=["."]))

    def test_two_task_batch_merges_both(self):
        git(self.root, "worktree", "add", "-q", "-b", "task2", str(self.root / ".worktrees/task2"), "main")
        self.store.add_task(self.token, self.fx.task())
        self.store.add_task(self.token, self.fx.task(
            id="t2", worktree=".worktrees/task2", scope=["other.txt"]))
        claims = {}
        for task_id, worktree, name in (("t1", "task1", "sample.txt"), ("t2", "task2", "other.txt")):
            claims[task_id] = self.store.claim(self.token, task_id, "claude-code")
            path = self.root / ".worktrees" / worktree / name
            path.write_text(f"{task_id} change\n")
            git(self.root / ".worktrees" / worktree, "add", name)
            git(self.root / ".worktrees" / worktree, "commit", "-qm", task_id)
            sha = git(self.root / ".worktrees" / worktree, "rev-parse", "HEAD")
            self.store.report(claims[task_id]["attempt_token"], {"status": "DONE", "sha": sha})
            verify(self.store, self.token, task_id, "ok")
            self.store.record_evidence(self.token, task_id, {
                "kind": "approval", "sha": sha, "user_quote": "ok to merge",
                "source": "user", "scopes": ["merge"]})
            self.store.mark_ready(self.token, task_id)
        result = integrate(self.store, self.token, ["t1", "t2"])
        self.assertTrue(result["ok"], result)
        self.assertEqual(self.store.task("t1")["state"], "merged")
        self.assertEqual(self.store.task("t2")["state"], "merged")

    def test_two_task_batch_failure_keeps_batch_start_and_marks_both_failed(self):
        git(self.root, "worktree", "add", "-q", "-b", "task3", str(self.root / ".worktrees/task3"), "main")
        self.store.add_task(self.token, self.fx.task())
        self.store.add_task(self.token, self.fx.task(
            id="t3", worktree=".worktrees/task3", scope=["other.txt"]))
        for task_id, worktree, name in (("t1", "task1", "sample.txt"), ("t3", "task3", "other.txt")):
            claim = self.store.claim(self.token, task_id, "claude-code")
            path = self.root / ".worktrees" / worktree / name
            path.write_text(f"{task_id}\n")
            git(self.root / ".worktrees" / worktree, "add", name)
            git(self.root / ".worktrees" / worktree, "commit", "-qm", task_id)
            sha = git(self.root / ".worktrees" / worktree, "rev-parse", "HEAD")
            self.store.report(claim["attempt_token"], {"status": "DONE", "sha": sha})
            verify(self.store, self.token, task_id, "ok")
            self.store.record_evidence(self.token, task_id, {
                "kind": "approval", "sha": sha, "user_quote": "ok to merge",
                "source": "user", "scopes": ["merge"]})
            self.store.mark_ready(self.token, task_id)
        head = git(self.root / ".worktrees/integration", "rev-parse", "HEAD")
        cfg = json.loads((self.root / ".superagent/project.json").read_text())
        cfg["integration_checks"] = ["bad"]
        (self.root / ".superagent/project.json").write_text(json.dumps(cfg))
        self.store.config["integration_checks"] = ["bad"]
        result = integrate(self.store, self.token, ["t1", "t3"])
        self.assertFalse(result["ok"])
        self.assertEqual(git(self.root / ".worktrees/integration", "rev-parse", "HEAD"), head)
        self.assertEqual(self.store.task("t1")["state"], "failed")
        self.assertEqual(self.store.task("t3")["state"], "failed")
        self.store.reconcile(self.token, "t1", "retry")
        self.assertEqual(self.store.task("t1")["state"], "queued")

    def test_legacy_import_is_idempotent_and_never_promotes_done(self):
        legacy = self.root / "legacy"
        legacy.mkdir()
        (legacy / "runs.jsonl").write_text(
            json.dumps({"kind": "lane_run", "status": "DONE", "sha": "a" * 40}) + "\n")
        first = self.store.import_legacy(self.token, legacy, apply=True)
        self.assertEqual(first["imported"], 1)
        second = self.store.import_legacy(self.token, legacy, apply=True)
        self.assertEqual(second["imported"], 0)
        rows = [t for t in self.store.snapshot()["tasks"] if t["id"].startswith("legacy-")]
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["state"], "blocked")


class PortableTest(unittest.TestCase):
    def test_install_dry_run_apply_and_collision(self):
        with tempfile.TemporaryDirectory() as src_tmp, tempfile.TemporaryDirectory() as dst_tmp:
            src = Path(src_tmp)
            for rel in TOOLKIT:
                (src / rel).parent.mkdir(parents=True, exist_ok=True)
                (src / rel).write_text(f"# {rel}\n")
            dst = Path(dst_tmp)
            git(dst, "init", "-q")
            (dst / "AGENTS.md").write_text("# project rules\n")
            plan = install(src, dst, apply=False)
            self.assertTrue(plan["ok"])
            self.assertFalse((dst / "scripts/RSI/RSI.py").exists())
            done = install(src, dst, apply=True)
            self.assertTrue(done["ok"])
            self.assertIn("superagent:begin", (dst / "AGENTS.md").read_text())
            again = install(src, dst, apply=True)
            self.assertTrue(again["ok"])
            self.assertEqual((dst / "AGENTS.md").read_text().count("superagent:begin"), 1)
            (dst / "scripts/RSI/RSI.py").write_text("hand written\n")
            conflict = install(src, dst, apply=False)
            self.assertFalse(conflict["ok"])
            self.assertTrue(any("would overwrite" in c for c in conflict["collisions"]))


if __name__ == "__main__":
    unittest.main(verbosity=2)
