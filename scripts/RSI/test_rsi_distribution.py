import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


SOURCE = Path(__file__).resolve().parents[2]
REQUEST = {'project': 'sample', 'module': 'routing', 'candidate': 'candidate-id',
           'phase': 'validate', 'environment': 'test', 'activity': 'diagnose',
           'risk': 'medium', 'boundary': 'none', 'project_review': 'independent'}


class DistributionTest(unittest.TestCase):
    def run_cli(self, root, *args, cli=SOURCE / 'rsi', env=None):
        return subprocess.run([sys.executable, '-I', '-B', str(cli), *args], cwd=root,
                              env=env, capture_output=True, text=True, check=False)

    def response(self, root, *args, cli=SOURCE / 'rsi', env=None):
        result = self.run_cli(root, *args, cli=cli, env=env)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return json.loads(result.stdout)

    def test_isolated_install_replay_and_legacy_preview(self):
        with TemporaryDirectory() as directory:
            project = Path(directory) / 'project'
            project.mkdir()
            subprocess.run(['git', 'init', '-q', project], check=True)
            request = project / 'request.json'
            request.write_text(json.dumps(REQUEST))
            args = ('install', '--target', str(project))
            self.assertFalse(self.response(project, *args)['applied'])
            self.assertFalse((project / '.rsi').exists())
            installed = self.response(project, *args, '--apply')
            self.assertEqual(self.response(project, *args, '--apply'), installed)
            self.assertFalse((project / '.superagent').exists())
            self.assertFalse((project / '.git/superagent').exists())
            self.assertEqual([f.name for f in (project / 'scripts/RSI').iterdir()], ['RSI.py'])
            launcher = project / 'scripts/RSI/RSI.py'
            env = {**os.environ, 'RSI_HOME': str(SOURCE)}
            opts = {'cli': launcher, 'env': env}
            self.assertEqual(self.response(project, 'session', 'version', **opts)['bundle_sha256'], installed['bundle_sha256'])
            policy = project / '.rsi/project.json'
            policy.write_text('{"version":"local"}')
            decision = self.response(project, 'session', 'decide', '--input', str(request), '--record', **opts)
            self.assertEqual(decision['policy']['version'], 'local')
            replay = self.response(project, 'session', 'export', **opts)
            self.assertEqual(replay['runs'][0]['id'], decision['id'])
            neighbor = project.parent / 'neighbor'
            neighbor.mkdir()
            subprocess.run(['git', 'init', '-q', neighbor], check=True)
            self.assertEqual(self.response(neighbor, 'session', 'export', **opts)['runs'], [])
            self.response(neighbor, 'session', 'decide', '--input', str(request), '--record', **opts)
            self.assertTrue((neighbor / '.git/rsi-observations.sqlite3').is_file())
            self.assertEqual(self.response(project, 'session', 'export', **opts), replay)
            (project / 'docs/bot').mkdir(parents=True)
            (project / 'docs/bot/runs.jsonl').write_text('{"status":"DONE"}\nmalformed\n')
            legacy_db = project / '.git/superagent/state.sqlite3'
            legacy_db.parent.mkdir()
            with sqlite3.connect(legacy_db) as conn:
                conn.execute('CREATE TABLE tasks (id TEXT, state TEXT)')
                conn.execute("INSERT INTO tasks VALUES ('historical', 'merged')")
            prior = legacy_db.read_bytes()
            legacy = self.response(project, 'legacy', 'preview', **opts)
            self.assertEqual([lead['status'] for lead in legacy['leads']], ['unverified', 'unverified'])
            self.assertEqual(legacy['documents']['runs.jsonl']['malformed_rows'], 1)
            self.assertEqual(prior, legacy_db.read_bytes())
            self.assertEqual(self.response(project, 'session', 'export', **opts), replay)
            self.assertEqual(self.run_cli(project, 'takeover', **opts).returncode, 2)
            missing = self.run_cli(project, 'session', 'version', cli=launcher,
                                   env={**env, 'RSI_HOME': str(project / 'missing')})
            self.assertIn('locked RSI not installed', json.loads(missing.stdout)['error'])
            blocked_skill = project / '.agents/skills/rsi/SKILL.md'
            blocked_skill.write_text('local customization')
            self.assertEqual(self.run_cli(project, *args, '--apply').returncode, 2)
            self.assertEqual(blocked_skill.read_text(), 'local customization')

    def test_previous_release_requires_explicit_migration(self):
        with TemporaryDirectory() as directory:
            project = Path(directory)
            subprocess.run(['git', 'init', '-q', project], check=True)
            old_runner = project / 'scripts/RSI/rsi_exec.py'
            old_runner.parent.mkdir(parents=True)
            previous = (SOURCE / 'scripts/RSI/rsi_exec.py').read_bytes()
            old_runner.write_bytes(previous)
            args = ('install', '--target', str(project))
            self.assertEqual(self.response(project, *args)['retired_entries'], ['scripts/RSI/rsi_exec.py'])
            self.assertEqual(self.run_cli(project, *args, '--apply').returncode, 2)
            self.assertEqual(old_runner.read_bytes(), previous)
            legacy = project / 'scripts/bot/start.sh'
            legacy.parent.mkdir()
            legacy.write_text('custom local script\n')
            self.assertEqual(self.run_cli(project, *args, '--apply', '--migrate-legacy').returncode, 2)
            self.assertFalse((project / '.rsi/lock.json').exists())
            legacy.unlink()
            self.response(project, *args, '--apply', '--migrate-legacy')
            self.assertFalse(old_runner.exists())
            archived = project / 'docs/bot/archive/install/scripts/RSI/rsi_exec.py.txt'
            self.assertEqual(archived.read_bytes(), previous)
            old_install = self.run_cli(project, *args, '--apply', cli=SOURCE / 'scripts/RSI/RSI.py')
            self.assertEqual(old_install.returncode, 2)
            self.assertIn('target uses current RSI', old_install.stdout)

    def test_host_packages_share_lock_and_drift_is_refused(self):
        with TemporaryDirectory() as directory:
            base = Path(directory)
            repo = base / 'repo'
            repo.mkdir()
            subprocess.run(['git', 'init', '-q', repo], check=True)
            self.response(repo, 'install', '--target', str(repo), '--apply')
            lock = json.loads((repo / '.rsi/lock.json').read_text())
            for host, manifest in [('claude', '.claude-plugin/plugin.json'), ('codex', 'plugin.json')]:
                output = base / host
                self.response(repo, 'package', '--host', host, '--output', str(output))
                metadata = json.loads((output / manifest).read_text())
                self.assertTrue(metadata['version'].endswith(lock['bundle_sha256']))
                self.assertTrue((output / 'skills/rsi/SKILL.md').is_file())
                if host == 'claude':
                    self.assertTrue((output / 'agents/rsi-reviewer.md').is_file())
                    executable = output / 'bin/rsi'
                    result = subprocess.check_output([executable, 'session', 'version'], cwd=repo, text=True)
                    self.assertEqual(json.loads(result)['bundle_sha256'], lock['bundle_sha256'])
                self.assertFalse((output / 'skills/rsi-next/references/v1.md').exists())
                self.assertFalse((output / 'scripts/RSI/rsi_state.py').exists())
                self.assertEqual(json.loads((output / 'release-lock.json').read_text()), lock)
                self.assertEqual(self.response(repo, 'session', 'version', cli=output / 'rsi')['bundle_sha256'], lock['bundle_sha256'])
            (output / 'scripts/RSI/rsi_policy.py').write_text('raise RuntimeError("should never execute")\n')
            result = self.run_cli(repo, 'session', 'version', cli=repo / 'scripts/RSI/RSI.py',
                                  env={**os.environ, 'RSI_HOME': str(output)})
            self.assertEqual(result.returncode, 2)
            self.assertIn('RSI bundle mismatch', json.loads(result.stdout)['error'])
