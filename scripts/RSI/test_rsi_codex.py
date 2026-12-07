"""Both hosts share v1 state, fencing, evidence and portable policy entrypoints."""
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from rsi_exec import _git, _run_check, integrate, verify
from rsi_host import normalize_result, prepare
from rsi_portable import install
from rsi_state import StateError, Store
from test_rsi import Fixture, git

SRC = Path(__file__).resolve().parents[2]


class DualHostTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.fx = Fixture(self.root)
        self.store = Store(self.root)
        self.token = self.store.takeover("claude", "cc-main")["token"]

    def test_v1_legacy_tasks_and_evidence_survive_codex_handover(self):
        self.store.add_task(self.token, self.fx.task())
        attempt = self.store.claim(self.token, "t1", "cc-worker")
        sha = self.fx.commit()
        ctrl = self.store.handover(self.token, "codex", "codex-main")
        with self.assertRaises(StateError):
            self.store.add_task(self.token, self.fx.task(id="t2"))
        with self.assertRaises(StateError):
            self.store.claim(ctrl["token"], "t1", "codex-worker")
        # Original CC worker can finish after main switches host: no duplicate dispatch.
        self.store.report(attempt["attempt_token"], {"status": "DONE", "sha": sha})
        self.assertTrue(verify(self.store, ctrl["token"], "t1", "ok")["ok"])
        next_ctrl = self.store.handover(ctrl["token"], "external", "grokbot")
        self.assertEqual(self.store.task("t1")["executor"], "claude-code")
        self.assertEqual(len(self.store.evidence("t1")), 1)
        with sqlite3.connect(self.store.db_path) as db:
            self.assertEqual(db.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()[0], "1")
        self.assertEqual(next_ctrl["epoch"], 3)

    def test_two_worktrees_two_hosts_same_ledger_and_locks(self):
        self.store.add_task(self.token, self.fx.task(executor="codex"))
        other_root = self.root / ".worktrees/integration"
        (other_root / ".superagent").mkdir()
        (other_root / ".superagent/project.json").write_bytes((self.root / ".superagent/project.json").read_bytes())
        codex_view = Store(other_root)
        self.assertEqual(codex_view.db_path, self.store.db_path)
        self.assertEqual(codex_view.task("t1")["executor"], "codex")
        with self.assertRaises(StateError):
            self.store.claim(self.token, "t1", "wrong-host", executor="claude-code")
        claim = codex_view.claim(self.token, "t1", "codex-worker", executor="codex")
        self.assertEqual(claim["task"]["state"], "running")
        with self.assertRaises(StateError):
            self.store.claim(self.token, "t1", "another-worker", executor="codex")
        git(self.root, "worktree", "add", "-qb", "cc-task", str(self.root / ".worktrees/cc-task"), "main")
        self.store.add_task(self.token, self.fx.task(id="cc", worktree=".worktrees/cc-task"))
        with self.assertRaises(StateError):
            self.store.claim(self.token, "cc", "cc-worker", executor="claude-code")

    def test_codex_task_report_verify_and_integrate_use_existing_gates(self):
        self.store.add_task(self.token, self.fx.task(executor="codex", risk="medium"))
        claim = self.store.claim(self.token, "t1", "cx-worker", executor="codex")
        sha = self.fx.commit()
        self.store.report(claim["attempt_token"], {"status": "DONE", "sha": sha})
        verify(self.store, self.token, "t1", "ok")
        self.store.mark_ready(self.token, "t1")
        with self.assertRaises(StateError):
            integrate(self.store, self.token, ["t1"])
        self.store.record_evidence(self.token, "t1", {"kind": "review", "sha": sha, "verdict": "PASS", "source": "independent-reviewer"})
        self.store.record_evidence(self.token, "t1", {"kind": "approval", "sha": sha, "user_quote": "fixture approval", "source": "user", "scopes": ["merge"]})
        self.assertTrue(integrate(self.store, self.token, ["t1"])["ok"])
        self.assertEqual(self.store.task("t1")["state"], "merged")

    def test_integration_finalization_fences_controller_rotation(self):
        self.store.add_task(self.token, self.fx.task(executor="codex"))
        claim = self.store.claim(self.token, "t1", "cx-worker", executor="codex")
        sha = self.fx.commit()
        self.store.report(claim["attempt_token"], {"status": "DONE", "sha": sha})
        verify(self.store, self.token, "t1", "ok")
        self.store.mark_ready(self.token, "t1")
        self.store.record_evidence(self.token, "t1", {
            "kind": "approval", "sha": sha, "user_quote": "fixture approval",
            "source": "user", "scopes": ["merge"],
        })

        def rotate_during_checks(*args):
            result = _run_check(*args)
            next_controller.update(self.store.handover(self.token, "codex", "new-main"))
            return result

        next_controller = {}
        with patch("rsi_exec._run_check", side_effect=rotate_during_checks):
            result = integrate(self.store, self.token, ["t1"])
        self.assertFalse(result["ok"])
        self.assertEqual(git(self.root, "rev-parse", "integration"), self.fx.base)
        self.assertEqual(self.store.task("t1")["state"], "ready")
        git(self.root, "worktree", "remove", result["candidate"])

        def inspect_fast_forward(path, *args):
            if args[:2] == ("merge", "--ff-only"):
                with sqlite3.connect(self.store.db_path, timeout=0) as other:
                    with self.assertRaisesRegex(sqlite3.OperationalError, "database is locked"):
                        other.execute("BEGIN IMMEDIATE")
                    self.assertEqual(other.execute("SELECT state FROM tasks").fetchone()[0], "ready")
                fast_forwarded.append(True)
            return _git(path, *args)

        fast_forwarded = []
        with patch("rsi_exec._git", side_effect=inspect_fast_forward):
            result = integrate(self.store, next_controller["token"], ["t1"])
        self.assertTrue(result["ok"])
        self.assertEqual(fast_forwarded, [True])
        self.assertEqual(self.store.task("t1")["state"], "merged")
        self.assertEqual(git(self.root, "rev-parse", "integration"), result["integration_head"])

    def test_unknown_executor_cannot_create_a_task(self):
        with self.assertRaises(StateError):
            self.store.add_task(self.token, self.fx.task(executor="unknown"))

    def test_explicit_handover_revokes_old_token_and_does_not_change_tasks(self):
        self.store.add_task(self.token, self.fx.task(executor="codex"))
        before = self.store.task("t1")
        new = self.store.handover(self.token, "codex", "cx")
        self.assertEqual(self.store.task("t1"), before)
        with self.assertRaises(StateError):
            self.store.handover(self.token, "claude", "stale")
        self.assertEqual(self.store.snapshot()["controller"]["epoch"], new["epoch"])

    def test_handover_fences_inflight_controller_writes(self):
        self.store.add_task(self.token, self.fx.task())
        claim = self.store.claim(self.token, "t1", "cc-worker")
        sha = self.fx.commit()
        self.store.report(claim["attempt_token"], {"status": "DONE", "sha": sha})
        for operation in ("heartbeat", "reconcile", "record_evidence", "mark_ready", "mark_failed"):
            with self.subTest(operation=operation):
                current = self.token
                validate = self.store.assert_controller
                new = {}
                def race(token):
                    row = validate(token)
                    new.update(self.store.handover(token, "codex", "new-main", ttl=3600))
                    return row
                with patch.object(self.store, "assert_controller", side_effect=race):
                    with self.assertRaises(StateError):
                        if operation == "heartbeat":
                            self.store.heartbeat(current, ttl=1)
                        elif operation == "reconcile":
                            self.store.reconcile(current, "t1", "blocked")
                        elif operation == "record_evidence":
                            self.store.record_evidence(current, "t1", {"kind": "review", "sha": sha, "verdict": "PASS"})
                        elif operation == "mark_ready":
                            self.store.mark_ready(current, "t1")
                        else:
                            self.store.mark_failed(current, "t1", "stale")
                self.token = new["token"]
                self.assertEqual(self.store.task("t1")["state"], "verifying")
                self.assertEqual(self.store.evidence("t1"), [])
                self.assertEqual(self.store.snapshot()["controller"]["expires_at"], new["expires_at"])

    def test_prepare_both_hosts_no_model_or_permission_override(self):
        for executor in ("codex", "claude-code"):
            with self.subTest(executor=executor):
                # Independent fixture: host prepare must not invoke the model.
                with tempfile.TemporaryDirectory() as td:
                    fx = Fixture(Path(td)); store = Store(td)
                    token = store.takeover("codex", "main")["token"]
                    store.add_task(token, fx.task(executor=executor))
                    store.claim(token, "t1", "bot", executor=executor)
                    result = prepare(store, token, "t1")
                    args = result["argv"]
                    self.assertEqual(args[0], "codex" if executor == "codex" else "claude")
                    self.assertEqual(Path(result["cwd"]), (fx.root / ".worktrees/task1").resolve())
                    self.assertTrue(Path(result["stdin"]).is_file())
                    self.assertNotIn(token, Path(result["stdin"]).read_text())
                    self.assertNotIn("--model", args)
                    self.assertFalse(any("bypass" in a or "dangerously" in a for a in args))
                    if executor == "codex":
                        self.assertIn("--output-last-message", args)
                        self.assertIn("--output-schema", args)
                    self.assertEqual(store.task("t1")["state"], "running")

    def test_prepare_rejects_unclaimed_or_already_modified_worktree(self):
        self.store.add_task(self.token, self.fx.task(executor="codex"))
        with self.assertRaises(StateError):
            prepare(self.store, self.token, "t1")
        self.store.claim(self.token, "t1", "bot", executor="codex")
        (self.root / ".worktrees/task1/sample.txt").write_text("in flight")
        with self.assertRaises(StateError):
            prepare(self.store, self.token, "t1")

    def test_prepare_rejects_untracked_files_even_when_git_config_hides_them(self):
        self.store.add_task(self.token, self.fx.task(executor="codex"))
        self.store.claim(self.token, "t1", "bot", executor="codex")
        worktree = self.root / ".worktrees/task1"
        git(worktree, "config", "status.showUntrackedFiles", "no")
        (worktree / "in-flight.txt").write_text("untracked")
        with self.assertRaisesRegex(StateError, "worktree is dirty"):
            prepare(self.store, self.token, "t1")
        self.assertFalse((self.store.home / "launches").exists())

    def test_normalization_both_hosts_and_failure_do_not_advance_task(self):
        good = {"status": "DONE", "sha": "a" * 40, "summary": "fixture", "question": ""}
        path = self.root / "result.json"
        for executor, raw in (("codex", good), ("claude-code", {"structured_output": good}),
                              ("claude-code", {"result": json.dumps(good)})):
            path.write_text(json.dumps(raw))
            self.assertEqual(normalize_result(executor, path), good)
        for raw in ({"status": "DONE"}, {**good, "sha": ""}, {**good, "status": "PASS"}):
            path.write_text(json.dumps(raw))
            with self.assertRaises(StateError):
                normalize_result("codex", path)
        path.write_text(json.dumps({"is_error": True, "structured_output": good}))
        with self.assertRaises(StateError):
            normalize_result("claude-code", path)


class InstalledHostTest(unittest.TestCase):
    def test_real_package_install_and_cli_codex_takeover(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td); git(root, "init", "-q")
            (root / "AGENTS.md").write_text("# keep project rules\n")
            self.assertTrue(install(SRC, root, apply=False)["ok"])
            self.assertFalse((root / "scripts").exists())
            self.assertTrue(install(SRC, root, apply=True)["ok"])
            skill = root / ".agents/skills/rsi/SKILL.md"
            self.assertTrue(skill.is_file())
            self.assertIn("rsi-review", skill.read_text())
            self.assertTrue((root / ".claude/commands/rsi.md").is_file())
            cli = root / "scripts/RSI/RSI.py"
            result = subprocess.run([sys.executable, str(cli), "--root", td,
                                     "takeover", "--kind", "codex", "--owner", "fixture"],
                                    capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout)["kind"], "codex")
            self.assertTrue(install(SRC, root, apply=True)["ok"])
            self.assertEqual((root / "AGENTS.md").read_text().count("superagent:begin"), 1)
            self.assertFalse((root / ".codex/config.toml").exists())
            self.assertFalse((root / "docs/bot/approvals").exists())

    def test_broken_skill_link_rejects_install_before_copying(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td); git(root, "init", "-q")
            skill = root / ".agents/skills/rsi/SKILL.md"
            skill.parent.mkdir(parents=True)
            skill.symlink_to("/missing/old-superagent.md")
            result = install(SRC, root, apply=True)
            self.assertFalse(result["ok"])
            self.assertIn("broken symlink", result["collisions"][0])
            self.assertFalse((root / "scripts").exists())
            self.assertFalse((root / "AGENTS.md").exists())

    def test_symlinked_destination_ancestor_blocks_all_install_writes(self):
        with tempfile.TemporaryDirectory() as td, tempfile.TemporaryDirectory() as shared:
            root = Path(td)
            git(root, "init", "-q")
            (root / ".agents").symlink_to(shared, target_is_directory=True)
            result = install(SRC, root, apply=True)
            self.assertFalse(result["ok"])
            self.assertIn("invalid destination ancestor: .agents", result["collisions"])
            self.assertEqual(list(Path(shared).iterdir()), [])
            self.assertFalse((root / "scripts").exists())

    def test_existing_target_profile_symlink_refuses_install(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            git(root, "init", "-q")
            entry = root / ".agents/agents/custom.md"
            entry.parent.mkdir(parents=True)
            entry.write_bytes((SRC / ".agents/agents/rsi-reviewer.md").read_bytes())
            (entry.parent / "rsi-reviewer.md").symlink_to(entry.name)

            result = install(SRC, root, apply=True)

            self.assertFalse(result["ok"])
            self.assertIn("unexpected symlink: .agents/agents/rsi-reviewer.md", result["collisions"])
            self.assertFalse((root / "scripts").exists())

    def test_cli_invalid_result_has_real_nonzero_exit(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "bad.json"; path.write_text("not json")
            result = subprocess.run([sys.executable, str(SRC / "scripts/RSI/RSI.py"),
                                     "read-result", "--executor", "codex", "--file", str(path)],
                                    capture_output=True, text=True)
            self.assertEqual(result.returncode, 2)
            self.assertFalse(json.loads(result.stdout)["ok"])


if __name__ == "__main__":
    unittest.main()
