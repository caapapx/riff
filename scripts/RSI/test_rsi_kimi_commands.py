"""Offline Kimi entrypoint and portable-install contract checks; no model calls."""

import json
from pathlib import Path
import re
import tempfile
import unittest

from rsi_portable import PROJECT_TEMPLATE, install
from test_rsi import git


SRC = Path(__file__).resolve().parents[2]
COMMANDS = {
    "rsi", "next", "review", "handover", "tick", "review-sha",
    "retro", "merge-int", "dispatch", "assess",
}



def skill_path(command):
    name = "rsi" if command == "rsi" else f"rsi-{command}"
    return Path(".agents/skills") / name / "SKILL.md"


def frontmatter(path):
    text = path.read_text(encoding="utf-8")
    header, body = text.removeprefix("---\n").split("\n---\n", 1)
    if not text.startswith("---\n"):
        raise AssertionError(f"missing frontmatter: {path}")
    return header, body


def snapshot(root):
    return {
        path.relative_to(root).as_posix(): (path.is_symlink(), path.read_bytes())
        for path in root.rglob("*")
        if ".git" not in path.relative_to(root).parts and path.is_file()
    }


class KimiBotCommandsTest(unittest.TestCase):
    def target(self):
        tmp = tempfile.TemporaryDirectory(prefix=".kimi-bot-test-", dir=SRC)
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        git(root, "init", "-q")
        return root

    def test_manual_skills_and_named_reviewer_have_bounded_metadata(self):
        active_commands = COMMANDS | {'eval', 'weigh'}
        names = {skill_path(command).parent.name for command in active_commands}
        self.assertEqual({p.stem for p in (SRC / '.claude/commands').glob('rsi*.md')}, names)
        self.assertEqual({p.parent.name for p in (SRC / '.agents/skills').glob('rsi*/SKILL.md')}, names)
        for command in active_commands:
            path = skill_path(command)
            header, body = frontmatter(SRC / path)
            self.assertIn('name: ' + path.parent.name, header)
            self.assertTrue(body.strip())
            wrapper = (SRC / '.claude/commands' / (path.parent.name + '.md')).read_text()
            self.assertIn(str(path), wrapper)
            self.assertEqual(wrapper.count('$ARGUMENTS'), 1)
        from host_compile import compile_reviewer

        header, body = frontmatter(SRC / '.agents/agents/rsi-reviewer.md')
        fields = {line.split(":", 1)[0] for line in header.splitlines() if not line.startswith(" ")}
        self.assertEqual(fields, {"name", "description", "readonly", "capabilities", "subagents"})
        self.assertIn("name: rsi-reviewer\n", header)
        self.assertRegex(header, r"(?m)^readonly: true$")
        self.assertNotIn("tools:", header)
        cap_block = re.search(r"(?m)^capabilities:\n((?:  - [a-z_]+\n)+)", header)
        self.assertIsNotNone(cap_block)
        self.assertEqual(re.findall(r"  - ([a-z_]+)", cap_block[1]), ["read_files", "search_code"])
        self.assertRegex(header, r"(?m)^subagents: \[\]$")
        self.assertIn("`.agents/skills/rsi-review/references/reviewer.md`", body)

        compiled_kimi = compile_reviewer("kimi")
        kimi_header, kimi_body = (
            compiled_kimi.removeprefix("---\n").split("\n---\n", 1)
        )
        kimi_fields = {line.split(":", 1)[0] for line in kimi_header.splitlines() if not line.startswith(" ")}
        self.assertEqual(kimi_fields, {"name", "description", "tools", "disallowedTools", "subagents"})
        tool_block = re.search(r"(?m)^tools:\n((?:  - [A-Za-z]+\n)+)", kimi_header)
        self.assertIsNotNone(tool_block)
        self.assertEqual(re.findall(r"  - (\w+)", tool_block[1]), ["Read", "Grep", "Glob"])
        deny_block = re.search(r"(?m)^disallowedTools:\n((?:  - [A-Za-z]+\n)+)", kimi_header)
        self.assertIsNotNone(deny_block)
        self.assertTrue({"Bash", "Edit", "Write", "Agent", "Skill"}.issubset(
            set(re.findall(r"  - (\w+)", deny_block[1]))))
        self.assertRegex(kimi_header, r"(?m)^subagents: \[\]$")
        self.assertIn("`.agents/skills/rsi-review/references/reviewer.md`", kimi_body)

    def test_fresh_install_has_all_nine_entrypoints_and_direct_dependencies(self):
        root = self.target()
        agents = root / "AGENTS.md"
        agents.write_text("# Target project rules\nDo not change my policy.\n")
        config = root / ".superagent/project.json"
        config.parent.mkdir()
        config.write_text(json.dumps({**PROJECT_TEMPLATE, "max_workers": 1,
                                      "integration_branch": "target-int"}))
        original_config = config.read_bytes()
        before = snapshot(root)
        preview = install(SRC, root)
        self.assertTrue(preview["ok"], preview)
        self.assertEqual(snapshot(root), before)
        applied = install(SRC, root, apply=True)
        self.assertTrue(applied["ok"], applied)

        for command in sorted(COMMANDS):
            with self.subTest(command=command):
                path = root / skill_path(command)
                self.assertTrue(path.is_file(), path)
                command_file = root / '.claude/commands' / (path.parent.name + '.md')
                self.assertEqual(command_file.read_bytes(), (SRC / command_file.relative_to(root)).read_bytes())
                self.assertFalse(path.is_symlink())
                self.assertNotIn(str(SRC), path.read_text())
        for retired in json.loads((SRC / 'scripts/RSI/rsi_v1_hashes.json').read_text())['retired']:
            self.assertFalse((root / retired).exists() or (root / retired).is_symlink(), retired)
            self.assertFalse((SRC / retired).exists() or (SRC / retired).is_symlink(), retired)
        profile = root / '.agents/agents/rsi-reviewer.md'
        for ref in re.findall(r"`([^`]+)`", frontmatter(profile)[1]):
            self.assertTrue((root / ref).is_file(), ref)
        self.assertTrue(agents.read_text().startswith("# Target project rules\n"))
        self.assertEqual(config.read_bytes(), original_config)
        installed = snapshot(root)
        repeated = install(SRC, root, apply=True)
        self.assertTrue(repeated["ok"], repeated)
        self.assertEqual(snapshot(root), installed)
        self.assertEqual(agents.read_text().count("superagent:begin"), 1)
        for absent in (".kimi-code/config.toml", ".claude/settings.bot.json", "docs/bot/runs.jsonl",
                       "docs/bot/approvals", "scripts/bot/run-review.sh", "scripts/bot/run-lane.sh"):
            self.assertFalse((root / absent).exists(), absent)

    def test_new_skill_profile_or_command_conflict_prevents_all_install_writes(self):
        for rel in (skill_path("next"), Path(".agents/agents/rsi-reviewer.md"),
                    Path(".claude/commands/rsi-dispatch.md")):
            with self.subTest(path=rel):
                root = self.target()
                conflict = root / rel
                conflict.parent.mkdir(parents=True)
                conflict.write_text("Keep the target project's local entry.\n")
                (root / "AGENTS.md").write_text("Keep target rules.\n")
                before = snapshot(root)
                result = install(SRC, root, apply=True)
                self.assertFalse(result["ok"])
                self.assertIn(f"would overwrite: {rel.as_posix()}", result["collisions"])
                self.assertEqual(snapshot(root), before)
                self.assertFalse((root / "scripts").exists())
                self.assertFalse((root / ".superagent").exists())


if __name__ == "__main__":
    unittest.main()
