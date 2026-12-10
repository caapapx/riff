"""Tests for host-neutral reviewer compilation and host-aware rsi_bundle hooks."""

from __future__ import annotations

import json
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import tomllib
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))

import host_compile  # noqa: E402
import rsi_bundle  # noqa: E402


ROOT = Path(__file__).resolve().parents[2]


class HostCompileTest(unittest.TestCase):
    def test_neutral_source_has_no_claude_only_tool_registry_names(self):
        raw = (ROOT / '.agents/agents/rsi-reviewer.md').read_text(encoding='utf-8')
        header, body = raw.removeprefix('---\n').split('\n---\n', 1)
        self.assertNotIn('tools:', header)
        for forbidden in ('Read', 'Grep', 'Glob'):
            self.assertNotIn(forbidden, header)
        self.assertIn('readonly: true', header)
        self.assertIn('read_files', header)
        self.assertIn('search_code', header)
        self.assertIn('`.agents/skills/rsi-review/references/reviewer.md`', body)

        spec = host_compile.load_reviewer_spec(root=ROOT)
        self.assertEqual(spec.name, 'rsi-reviewer')
        self.assertTrue(spec.readonly)
        self.assertEqual(spec.capabilities, ('read_files', 'search_code'))
        self.assertEqual(spec.subagents, ())

    def test_compile_claude_matches_host_file_and_plugin_mode(self):
        expected = (ROOT / '.claude/agents/rsi-reviewer.md').read_text(encoding='utf-8')
        compiled = host_compile.compile_reviewer('claude', root=ROOT)
        self.assertEqual(compiled, expected)
        self.assertIn('tools: Read, Grep, Glob', compiled)
        self.assertIn('disallowedTools: Bash, Edit, Write, NotebookEdit, Agent, Skill', compiled)
        self.assertIn('permissionMode: plan', compiled)

        plugin_compiled = host_compile.compile_reviewer('claude-code', root=ROOT, plugin_mode=True)
        self.assertNotIn('permissionMode: plan', plugin_compiled)
        self.assertIn('${CLAUDE_PLUGIN_ROOT}/skills/rsi-review/references/reviewer.md', plugin_compiled)

    def test_compile_codex_matches_host_toml(self):
        expected = (ROOT / '.codex/agents/rsi-reviewer.toml').read_text(encoding='utf-8')
        compiled = host_compile.compile_reviewer('codex', root=ROOT)
        self.assertEqual(compiled, expected)
        parsed = tomllib.loads(compiled)
        self.assertEqual(parsed['name'], 'rsi-reviewer')
        self.assertEqual(parsed['sandbox_mode'], 'read-only')
        self.assertIn('.agents/skills/rsi-review/references/reviewer.md', parsed['developer_instructions'])

    def test_compile_antigravity_and_neutral_emit_semantic_readonly(self):
        for host in ('antigravity', 'agy', 'neutral'):
            with self.subTest(host=host):
                compiled = host_compile.compile_reviewer(host, root=ROOT)
                header, _ = compiled.removeprefix('---\n').split('\n---\n', 1)
                self.assertIn('readonly: true', header)
                self.assertIn('read_files', header)
                self.assertIn('search_code', header)
                self.assertRegex(header, r'(?m)^subagents: \[\]$')
                self.assertNotIn('tools:', header)
                for tool_name in ('Read', 'Grep', 'Glob'):
                    self.assertNotIn(tool_name, header)

    def test_compile_kimi_emits_bounded_tool_projection(self):
        compiled = host_compile.compile_reviewer('kimi', root=ROOT)
        header, body = compiled.removeprefix('---\n').split('\n---\n', 1)
        tool_block = re.search(r'(?m)^tools:\n((?:  - [A-Za-z]+\n)+)', header)
        self.assertIsNotNone(tool_block)
        self.assertEqual(re.findall(r'  - (\w+)', tool_block[1]), ['Read', 'Grep', 'Glob'])
        deny_block = re.search(r'(?m)^disallowedTools:\n((?:  - [A-Za-z]+\n)+)', header)
        self.assertIsNotNone(deny_block)
        self.assertEqual(
            set(re.findall(r'  - (\w+)', deny_block[1])),
            {'Bash', 'Edit', 'Write', 'Agent', 'Skill'},
        )
        self.assertRegex(header, r'(?m)^subagents: \[\]$')
        self.assertIn('`.agents/skills/rsi-review/references/reviewer.md`', body)

    def test_aliases_and_fallback_behavior(self):
        self.assertEqual(host_compile.resolve_host('claude-code'), 'claude')
        self.assertEqual(host_compile.resolve_host('AGY'), 'antigravity')
        self.assertEqual(host_compile.resolve_host('kimi-code'), 'kimi')
        self.assertEqual(host_compile.resolve_host('generic'), 'neutral')
        for unknown in (None, '', 'auto', 'unknown-host'):
            self.assertEqual(host_compile.resolve_host(unknown, allow_fallback=True), 'neutral')
            with self.assertRaises(ValueError):
                host_compile.resolve_host(unknown, allow_fallback=False)

        fallback = host_compile.compile_reviewer('unknown-host', root=ROOT, allow_fallback=True)
        self.assertEqual(fallback, host_compile.compile_reviewer('neutral', root=ROOT))
        with self.assertRaises(ValueError):
            host_compile.compile_reviewer('unknown-host', root=ROOT, allow_fallback=False)

        missing = Path('/tmp/nonexistent-rsi-reviewer-spec-xyz.md')
        self.assertEqual(host_compile.load_reviewer_spec(missing, fallback_default=True).name, 'rsi-reviewer')
        with self.assertRaises(FileNotFoundError):
            host_compile.load_reviewer_spec(missing, fallback_default=False)

        with self.assertRaises(ValueError):
            host_compile.load_reviewer_spec(
                text='---\nname: bad\ndescription: x\nreadonly: false\n---\nbody\n',
                fallback_default=False,
            )

        legacy_spec = host_compile.load_reviewer_spec(
            text='---\nname: legacy-rev\ndescription: legacy\ntools:\n  - Read\n  - Grep\n---\ncheck diff\n',
            fallback_default=False,
        )
        self.assertEqual(legacy_spec.capabilities, ('read_files', 'search_code'))
        self.assertEqual(tomllib.loads(host_compile.compile_reviewer('codex', legacy_spec))['name'], 'legacy-rev')

    def test_rsi_bundle_install_and_package_host_projections(self):
        expected_lock = rsi_bundle.lock()
        with TemporaryDirectory() as directory:
            base = Path(directory)

            default_repo = base / 'default'
            default_repo.mkdir()
            subprocess.run(['git', 'init', '-q', default_repo], check=True)
            default_res = rsi_bundle.install(default_repo, apply=True)
            self.assertEqual(default_res['bundle_sha256'], expected_lock['bundle_sha256'])
            self.assertEqual(
                (default_repo / '.agents/agents/rsi-reviewer.md').read_text(encoding='utf-8'),
                (ROOT / '.agents/agents/rsi-reviewer.md').read_text(encoding='utf-8'),
            )

            kimi_repo = base / 'kimi'
            kimi_repo.mkdir()
            subprocess.run(['git', 'init', '-q', kimi_repo], check=True)
            kimi_res = rsi_bundle.install(kimi_repo, apply=True, host='kimi')
            self.assertEqual(kimi_res['bundle_sha256'], expected_lock['bundle_sha256'])
            self.assertEqual(
                (kimi_repo / '.agents/agents/rsi-reviewer.md').read_text(encoding='utf-8'),
                host_compile.compile_reviewer('kimi', root=ROOT),
            )

            ag_repo = base / 'antigravity'
            ag_repo.mkdir()
            subprocess.run(['git', 'init', '-q', ag_repo], check=True)
            rsi_bundle.install(ag_repo, apply=True, host='antigravity')
            ag_text = (ag_repo / '.agents/agents/rsi-reviewer.md').read_text(encoding='utf-8')
            self.assertNotIn('tools:', ag_text)
            self.assertIn('readonly: true', ag_text)

            fallback_repo = base / 'fallback'
            fallback_repo.mkdir()
            subprocess.run(['git', 'init', '-q', fallback_repo], check=True)
            rsi_bundle.install(fallback_repo, apply=True, host='unknown-host')
            self.assertEqual(
                (fallback_repo / '.agents/agents/rsi-reviewer.md').read_text(encoding='utf-8'),
                host_compile.compile_reviewer('neutral', root=ROOT),
            )

            for pkg_host in ('kimi', 'antigravity'):
                pkg_out = base / f'pkg-{pkg_host}'
                pkg_res = rsi_bundle.package(pkg_host, pkg_out)
                self.assertEqual(pkg_res['bundle_sha256'], expected_lock['bundle_sha256'])
                self.assertEqual(json.loads((pkg_out / 'release-lock.json').read_text()), expected_lock)
                self.assertEqual(
                    (pkg_out / 'agents/rsi-reviewer.md').read_text(encoding='utf-8'),
                    host_compile.compile_reviewer(pkg_host, root=ROOT),
                )


if __name__ == '__main__':
    unittest.main()
