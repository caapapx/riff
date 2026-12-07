"""Kimi Code shares the v1 ledger, lease fencing and portable entrypoints."""
import json
import tempfile
import unittest
from pathlib import Path

from rsi_host import normalize_result, prepare
from rsi_state import StateError, Store
from test_rsi import Fixture, git


class KimiHostTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.fx = Fixture(self.root)
        self.store = Store(self.root)
        self.token = self.store.takeover("kimi", "kimi-main")["token"]

    def test_kimi_controller_and_executor_keep_the_same_ledger(self):
        self.store.add_task(self.token, self.fx.task(executor="kimi"))
        claim = self.store.claim(self.token, "t1", "kimi-worker", executor="kimi")
        sha = self.fx.commit()
        self.store.report(claim["attempt_token"], {"status": "DONE", "sha": sha})
        self.assertEqual(self.store.task("t1")["state"], "verifying")
        with self.assertRaises(StateError):
            self.store.claim(self.token, "t1", "wrong-host", executor="codex")
        next_controller = self.store.handover(self.token, "claude", "cc-main")
        self.assertEqual(self.store.task("t1")["executor"], "kimi")
        self.assertEqual(next_controller["epoch"], 2)

    def test_prepare_kimi_has_no_permission_or_model_override(self):
        self.store.add_task(self.token, self.fx.task(executor="kimi"))
        self.store.claim(self.token, "t1", "kimi-worker", executor="kimi")
        launch = prepare(self.store, self.token, "t1")
        argv = launch["argv"]
        self.assertEqual(argv[:2], ["kimi", "-p"])
        self.assertEqual(argv[-2:], ["--output-format", "text"])
        self.assertIn("JSON object", argv[2])
        self.assertEqual(Path(launch["result"]).name, "result.json")
        self.assertNotIn("--yolo", argv)
        self.assertNotIn("--auto", argv)
        self.assertNotIn("--plan", argv)
        self.assertNotIn(self.token, argv[2])
        self.assertTrue(Path(launch["stdin"]).is_file())

    def test_normalize_kimi_takes_the_final_json_object(self):
        good = {"status": "DONE", "sha": "a" * 40, "summary": "fixture", "question": ""}
        path = self.root / "kimi.txt"
        path.write_text(
            "I reviewed the change.\nThinking: {\"draft\": true}\n"
            + json.dumps(good) + "\n",
            encoding="utf-8",
        )
        self.assertEqual(normalize_result("kimi", path), good)
        path.write_text("no result here", encoding="utf-8")
        with self.assertRaises(StateError):
            normalize_result("kimi", path)
        bad = {**good, "status": "PASS"}
        path.write_text(json.dumps(bad), encoding="utf-8")
        with self.assertRaises(StateError):
            normalize_result("kimi", path)
        path.write_text(json.dumps({**good, "sha": "abc"}), encoding="utf-8")
        with self.assertRaises(StateError):
            normalize_result("kimi", path)

    def test_normalize_kimi_rejects_trailing_prose(self):
        good = {"status": "DONE", "sha": "a" * 40, "summary": "fixture", "question": ""}
        path = self.root / "kimi.txt"
        path.write_text(json.dumps(good) + "\nDone.\n", encoding="utf-8")
        with self.assertRaises(StateError):
            normalize_result("kimi", path)
        path.write_text(
            json.dumps(good) + "\n" + json.dumps({**good, "summary": "last"}) + "\ntrailing prose\n",
            encoding="utf-8",
        )
        with self.assertRaises(StateError):
            normalize_result("kimi", path)

    def test_normalize_kimi_rejects_truncated_json(self):
        good = {"status": "DONE", "sha": "a" * 40, "summary": "fixture", "question": ""}
        path = self.root / "kimi.txt"
        path.write_text(json.dumps(good)[:-1], encoding="utf-8")
        with self.assertRaises(StateError):
            normalize_result("kimi", path)

    def test_normalize_kimi_takes_the_last_complete_object(self):
        first = {"status": "DONE", "sha": "a" * 40, "summary": "first", "question": ""}
        last = {"status": "BLOCKED", "sha": "", "summary": "last", "question": ""}
        path = self.root / "kimi.txt"
        path.write_text(json.dumps(first) + "\n" + json.dumps(last) + "\n", encoding="utf-8")
        self.assertEqual(normalize_result("kimi", path), last)

    def test_normalize_kimi_rejects_truncated_wrapper(self):
        good = {"status": "BLOCKED", "sha": "", "summary": "inner", "question": ""}
        path = self.root / "kimi.txt"
        path.write_text('{"wrapper": ' + json.dumps(good), encoding="utf-8")
        with self.assertRaises(StateError):
            normalize_result("kimi", path)

    def test_normalize_kimi_rejects_array_wrappers(self):
        good = {"status": "BLOCKED", "sha": "", "summary": "inner", "question": ""}
        path = self.root / "kimi.txt"
        for text in ("[" + json.dumps(good), json.dumps([good])):
            path.write_text(text, encoding="utf-8")
            with self.assertRaises(StateError):
                normalize_result("kimi", path)

    def test_normalize_kimi_rejects_unbalanced_prose(self):
        good = {"status": "BLOCKED", "sha": "", "summary": "fixture", "question": ""}
        path = self.root / "kimi.txt"
        for prose in ("I edited src/main.py {\n", 'He said "oops\n'):
            path.write_text(prose + json.dumps(good) + "\n", encoding="utf-8")
            with self.assertRaises(StateError):
                normalize_result("kimi", path)

    def test_normalize_kimi_rejects_non_result_final_object(self):
        good = {"status": "DONE", "sha": "a" * 40, "summary": "fixture", "question": ""}
        path = self.root / "kimi.txt"
        path.write_text(json.dumps(good) + '\n{"draft": true}\n', encoding="utf-8")
        with self.assertRaises(StateError):
            normalize_result("kimi", path)

    def test_normalize_kimi_rejects_unterminated_trailing_object(self):
        good = {"status": "DONE", "sha": "a" * 40, "summary": "fixture", "question": ""}
        path = self.root / "kimi.txt"
        path.write_text(json.dumps(good) + '\n{"draft": true', encoding="utf-8")
        with self.assertRaises(StateError):
            normalize_result("kimi", path)

    def test_normalize_kimi_handles_braces_and_escapes_in_strings(self):
        good = {"status": "DONE", "sha": "a" * 40,
                "summary": 'brace { } quote " backslash \\', "question": ""}
        path = self.root / "kimi.txt"
        path.write_text("Result follows.\n" + json.dumps(good) + "\n", encoding="utf-8")
        self.assertEqual(normalize_result("kimi", path), good)

    def test_done_requires_a_full_lowercase_sha(self):
        good = {"status": "DONE", "sha": "a" * 40, "summary": "fixture", "question": ""}
        path = self.root / "kimi.txt"
        for sha in ("abc", "A" * 40, "a" * 39):
            path.write_text(json.dumps({**good, "sha": sha}), encoding="utf-8")
            with self.assertRaises(StateError):
                normalize_result("kimi", path)

    def test_kimi_entry_serves_all_hosts_and_is_portable(self):
        source = Path(__file__).resolve().parents[2]
        from rsi_portable import TOOLKIT
        for entry in (".agents/skills/rsi-review/SKILL.md", ".claude/commands/rsi-review.md",
                      ".codex/agents/rsi-reviewer.toml", ".agents/agents/rsi-reviewer.md"):
            self.assertIn(entry, TOOLKIT)
            self.assertTrue((source / entry).is_file())


if __name__ == "__main__":
    unittest.main()
