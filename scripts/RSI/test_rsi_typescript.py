import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


SOURCE = Path(__file__).resolve().parents[2]
NODE = shutil.which('node')
PYTHON = (sys.executable, '-B', str(SOURCE / 'rsi'))
TYPESCRIPT = (NODE, str(SOURCE / 'runtime/session.mts'))
REQUEST = {'project': 'café', 'module': 'routing', 'candidate': '𐐀-01', 'phase': 'validate',
           'environment': 'test', 'activity': 'diagnose', 'risk': 'medium', 'boundary': 'none',
           'project_review': 'independent', 'sync_review': 'waivable', 'experiment': 'pilot', 'pilot_eligible': True}


@unittest.skipUnless(NODE, 'Node.js 24 is required for the migration parity suite')
class TypeScriptMigrationTest(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        subprocess.run(['git', 'init', '-q', self.root], check=True)
        self.env = {key: value for key, value in os.environ.items() if key != 'RSI_ENGINE'}

    def invoke(self, cmd, *args, data=None, raw=None, code=0):
        text = raw if raw is not None else json.dumps(data, ensure_ascii=False)
        child = subprocess.run([*cmd, 'session', *args], input=text, text=True, cwd=self.root,
                               env=self.env, capture_output=True, timeout=10, check=False)
        self.assertEqual(child.returncode, code, child.stdout + child.stderr)
        return json.loads(child.stdout)

    def test_same_decision_frozen_digest_and_cohort(self):
        self.assertEqual(self.invoke(PYTHON, 'version'), self.invoke(TYPESCRIPT, 'version'))
        grant = {'project': REQUEST['project'], 'module': REQUEST['module'], 'candidate': REQUEST['candidate'],
                 'environment': 'test', 'ref': 'allow-1', 'actions': ['commit'], 'revoked': False,
                 'start': '2026-12-05T12:00:00.000001+08:00', 'end': '2026-12-05T12:00:00.000003+08:00',
                 'as_of': '2026-12-05T04:00:00.000002Z'}
        requests = [REQUEST, *[{**REQUEST, 'activity': activity} for activity in ('assess', 'review', 'retro', 'deploy')],
                    {**REQUEST, 'activity': 'assess', 'skills_verified': True, 'skills': ['damn']},
                    {**REQUEST, 'boundary': 'authority', 'risk': 'unknown'}, {**REQUEST, 'manual_roles': ['verify', 'verify']},
                    {**REQUEST, 'activity': 'commit', 'window': grant},
                    {**REQUEST, 'activity': 'commit', 'window': {**grant, 'revoked': True}, 'outcome_state': 'unknown'},
                    {**REQUEST, 'activity': 'commit', 'window': {**grant, 'as_of': grant['end']}},
                    {**REQUEST, 'activity': 'commit', 'window': {**grant,
                        'start': '2026-12-05T04:00:00.000001-00:00:00.000002',
                        'as_of': '2026-12-05T04:00:00.000001Z'}},
                    {**REQUEST, 'activity': 'commit', 'window': {**grant,
                        'start': '2026-12-05T04:00:00.000001-00:00:01.000002',
                        'as_of': '2026-12-05T04:00:01.000002Z', 'end': '2026-12-05T04:00:02Z'}},
                    {**REQUEST, 'activity': 'commit', 'window': grant, 'live_effect': True, 'freeze': True}]
        for request in requests:
            with self.subTest(request=request):
                self.assertEqual(self.invoke(PYTHON, 'decide', '--input', '-', data=request),
                                 self.invoke(TYPESCRIPT, 'decide', '--input', '-', data=request))
        for cost in ('1.0', '-0.0', '0.00001', '0.0001', '1.2e+16', '1e+100', '9007199254740993', '5e-324'):
            model = {'model': 'mödel', 'tier': 'fast', 'role': 'analyze', 'effort': None,
                     'qualified': True, 'cost': '__number__', 'latency_ms': 0}
            raw = json.dumps({**REQUEST, 'models': [model]}, ensure_ascii=False).replace('"__number__"', cost)
            with self.subTest(cost=cost):
                self.assertEqual(self.invoke(PYTHON, 'decide', '--input', '-', raw=raw),
                                 self.invoke(TYPESCRIPT, 'decide', '--input', '-', raw=raw))
        invalid = json.dumps({**REQUEST, 'host_seats': '__number__'}).replace('"__number__"', '1.0')
        for cli in (PYTHON, TYPESCRIPT):
            self.invoke(cli, 'decide', '--input', '-', raw=invalid, code=2)
            self.invoke(cli, 'decide', '--input', '-', data={**REQUEST, 'activity': 'commit', 'window': {
                **grant, 'start': '2026-1205T12:00:00+08:00'}}, code=2)

    def test_weigh_routes_new_gaps_and_reuses_evidence(self):
        request = {**REQUEST, 'host_seats': 3, 'skills_verified': True, 'skills': ['damn']}
        covered = {'id': 'compatibility', 'weight': 90, 'previous_weight': 10, 'evidence': ['check/1']}
        old_gap = {'id': 'duration', 'weight': 80, 'previous_weight': 10, 'evidence': []}
        tier = self.invoke(TYPESCRIPT, 'weigh', '--input', '-', data={'request': request, 'criteria': [covered, old_gap]})
        self.assertEqual(tier['gaps'], ['duration'])
        self.assertEqual(tier['requested_roles'], [])
        self.assertEqual(tier['reused_evidence'], ['compatibility'])
        fresh = {'id': 'recovery', 'weight': 60, 'previous_weight': 0, 'evidence': []}
        data = {'request': request, 'criteria': [covered, old_gap, fresh]}
        single = self.invoke(TYPESCRIPT, 'weigh', '--input', '-', data=data)
        self.assertEqual(single['new_evidence_questions'], ['recovery'])
        self.assertEqual(single['requested_roles'], ['verify'])
        opposed = self.invoke(TYPESCRIPT, 'weigh', '--input', '-', data={**data, 'conflict': True})
        self.assertEqual(opposed['requested_roles'], ['analyze', 'counterexample', 'verify'])
        self.assertFalse(opposed['execution_authorized'])

    def test_locked_install_and_packaged_typescript_runtime(self):
        subprocess.run([*PYTHON, 'install', '--target', str(self.root), '--apply'], env=self.env, check=True, capture_output=True)
        expected = self.invoke(PYTHON, 'version')
        self.assertEqual(expected['bundle_sha256'], json.loads((self.root / '.rsi/lock.json').read_text())['bundle_sha256'])
        artifact = self.root / 'artifact'
        subprocess.run([*PYTHON, 'package', '--host', 'codex', '--output', str(artifact)], env=self.env, check=True, capture_output=True)
        packaged = (NODE, str(artifact / 'runtime/session.mts'))
        self.assertEqual(self.invoke(packaged, 'version'), expected)
        launcher = (sys.executable, '-B', str(self.root / 'scripts/RSI/RSI.py'))
        self.env.update(RSI_HOME=str(artifact), RSI_ENGINE='typescript')
        self.assertEqual(self.invoke(launcher, 'decide', '--input', '-', data=REQUEST),
                         self.invoke(packaged, 'decide', '--input', '-', data=REQUEST))
        (artifact / 'runtime/policy.mts').write_text('throw Error("refused before execution")\n')
        self.assertIn('bundle mismatch', self.invoke(launcher, 'version', code=2)['error'])

    def test_python_ledger_typescript_replay_and_bidirectional_idempotence(self):
        trial_policy = self.root / 'trial.json'
        trial_policy.write_text('{"version":"trial","pilot_percent":100}')
        def save(cli, *args):
            return self.invoke(cli, 'decide', '--input', '-', '--record', *args, data=REQUEST)['id']
        baseline = save(PYTHON)
        trial = save(PYTHON, '--policy', 'trial.json')
        observed = {'id': 'done', 'kind': 'validation', 'actor': 'observer', 'refs': ['tests/parity'],
                    'status': 'completed', 'human_minutes': 0}
        self.invoke(PYTHON, 'observe', '--run', baseline, '--input', '-', data=observed)
        event = {'experiment': 'paired', 'event': 'proposed', 'expected_revision': 0, 'stage': 'proposed',
                 'baseline': baseline, 'candidate': trial, 'refs': ['tests/parity']}
        self.invoke(PYTHON, 'experiment', '--input', '-', data=event)
        self.assertEqual(self.invoke(PYTHON, 'export'), self.invoke(TYPESCRIPT, 'export'))
        self.assertTrue(self.invoke(TYPESCRIPT, 'observe', '--run', baseline, '--input', '-', data=observed)['duplicate'])
        self.assertTrue(self.invoke(TYPESCRIPT, 'experiment', '--input', '-', data=event)['duplicate'])
        self.invoke(TYPESCRIPT, 'observe', '--run', trial, '--input', '-', data=observed)
        self.assertTrue(self.invoke(PYTHON, 'observe', '--run', trial, '--input', '-', data=observed)['duplicate'])
        for revision, stage in [(1, 'compared'), (2, 'pilot')]:
            self.invoke(TYPESCRIPT, 'experiment', '--input', '-', data={**event, 'event': stage, 'expected_revision': revision, 'stage': stage})
        self.invoke(TYPESCRIPT, 'observe', '--run', trial, '--input', '-', data={**observed, 'id': 'pending', 'status': 'pending'})
        terminal = {**event, 'event': 'terminal', 'expected_revision': 3, 'stage': 'concluded', 'outcome': 'adopt'}
        for cli in (PYTHON, TYPESCRIPT):
            self.assertIn('unresolved', self.invoke(cli, 'experiment', '--input', '-', data=terminal, code=2)['error'])
        self.invoke(TYPESCRIPT, 'experiment', '--input', '-', data={**terminal, 'outcome': 'insufficient'})
        self.assertEqual(self.invoke(PYTHON, 'export'), self.invoke(TYPESCRIPT, 'export'))
        path = self.root / '.git/rsi-observations.sqlite3'
        before = path.read_bytes()
        self.invoke(TYPESCRIPT, 'export')
        self.assertEqual(path.read_bytes(), before)
        with sqlite3.connect(path) as db:
            self.assertEqual(db.execute('PRAGMA integrity_check').fetchone()[0], 'ok')
