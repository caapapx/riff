import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

from review_metrics import summarize
from rsi_portable import install


ROOT = Path(__file__).resolve().parents[2]


class MigrationTest(unittest.TestCase):
    def test_v1_upgrade_and_repeat_preserve_target_rules(self):
        with tempfile.TemporaryDirectory() as td:
            target = Path(td)
            subprocess.run(["git", "init", "-q", td], check=True)
            legacy = "scripts/bot/superagent_hook.py"
            # Use a pinned v1 blob via git when the historical object is available.
            baseline = subprocess.run(["git", "show", "73661342:" + legacy], cwd=ROOT, capture_output=True)
            if baseline.returncode:
                self.skipTest("v1 baseline unavailable in this clone")
            hashes = json.loads((ROOT / "scripts/RSI/rsi_v1_hashes.json").read_text())
            self.assertIn(hashlib.sha256(baseline.stdout).hexdigest(), hashes['retired'][legacy])
            old = target / legacy
            old.parent.mkdir(parents=True)
            old.write_bytes(baseline.stdout)
            agents, claude = target / "AGENTS.md", target / "CLAUDE.md"
            agents.write_text("local\n<!-- superagent:begin -->\nold\n<!-- superagent:end -->\nkeep\n")
            claude.write_text("host-specific\n")
            self.assertTrue(install(ROOT, target)["ok"])
            self.assertEqual(old.read_bytes(), baseline.stdout)
            self.assertTrue(install(ROOT, target, apply=True)["ok"])
            self.assertFalse(old.exists())
            self.assertTrue(agents.read_text().startswith("local\n"))
            self.assertTrue(agents.read_text().endswith("\nkeep\n"))
            self.assertIn("rsi-review/SKILL.md", agents.read_text())
            self.assertEqual(claude.read_text().strip(), "host-specific\n\n\n@AGENTS.md")
            before = (agents.read_bytes(), claude.read_bytes())
            self.assertTrue(install(ROOT, target, apply=True)["ok"])
            self.assertEqual(before, (agents.read_bytes(), claude.read_bytes()))
            old.write_text("target customization")
            self.assertFalse(install(ROOT, target, apply=True)["ok"])
            self.assertEqual(old.read_text(), "target customization")

    def test_retired_skill_link_preserves_custom_backing_file(self):
        with tempfile.TemporaryDirectory() as td:
            target = Path(td)
            subprocess.run(['git', 'init', '-q', td], check=True)
            backing = target / 'docs/bot/codex-entry.md'
            backing.parent.mkdir(parents=True)
            backing.write_text('Locally maintained skill')
            skill = target / '.agents/skills/superagent/SKILL.md'
            skill.parent.mkdir(parents=True)
            skill.symlink_to('../../../docs/bot/codex-entry.md')
            result = install(ROOT, target, apply=True)
            self.assertFalse(result['ok'])
            self.assertTrue(skill.is_symlink())
            self.assertEqual(backing.read_text(), 'Locally maintained skill')
            self.assertFalse((target / 'scripts/RSI').exists())

    def test_feedback_denominators_and_cycle_cap(self):
        gold = {"a": ["F1", "F2"], "b": [], "c": [], "d": None, "e": ["F1"]}
        result = summarize(gold, {
            "a": {"matched": ["F2"], "cycles": 3, "status": "open", "feedback": ["fixed"]},
            "b": {"matched": [], "cycles": 1, "status": "passed", "feedback": ["rejected"], "harmful": True},
            "c": {"matched": [], "cycles": 2, "status": "passed", "feedback": [], "harmful": None},
        })
        self.assertEqual(result["reviewed_labelled_candidates"]["rate"], .75)
        self.assertEqual(result["unlabelled_candidates"], 1)
        self.assertEqual(result["recall_on_reviewed"]["rate"], .5)
        self.assertEqual(result["harmful_on_adjudicated_clean"]["rate"], 1)
        self.assertEqual(result["clean_pending_adjudication"], 1)
        self.assertEqual(result["median_cycles_to_pass"], 1.5)
        self.assertEqual(result["open_at_three_cycles"], 1)
        legacy = summarize({"a": []}, {"a": {"matched": [], "cycles": 1, "status": "passed",
                                             "feedback": ["修复"], "harmful": False}})
        self.assertEqual(legacy["feedback"]["fixed"], 1)
        self.assertIsNone(summarize({}, {})["recall_on_reviewed"]["rate"])
