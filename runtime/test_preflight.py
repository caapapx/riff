from contextlib import closing
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import select
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from preflight import Preflight, SCHEMA


ROOT = Path(__file__).resolve().parents[1]
CANDIDATE, ARTIFACT = 'a' * 40, 'b' * 64
CONTRACT = {
    'schema': SCHEMA, 'project': 'docs-release', 'target': 'preview', 'artifact_field': 'manual_sha256',
    'baseline': [{'field': 'revision', 'equals': 'candidate', 'missing': 'revision_mismatch'}],
    'common': [{'field': 'manual_sha256', 'equals': 'artifact', 'missing': 'manual_mismatch'}],
    'common_refs': ['preview_grant'],
    'branches': {'handbook': ['editor_ref'], 'tutorial': ['reader_ref']},
}
SCOPE = {'candidate': CANDIDATE, 'target': 'preview', 'manual_sha256': ARTIFACT}


class PreflightTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.state = self.root / 'test.rsi-delivery.sqlite'

    def test_independent_project_and_changed_contract(self):
        preflight = Preflight(CONTRACT, CANDIDATE, ARTIFACT)
        data = {'scope': SCOPE, 'revision': CANDIDATE, 'manual_sha256': ARTIFACT,
                'refs': {'preview_grant': 'proof:grant', 'editor_ref': 'proof:editor'}}
        first = preflight.scan(data, self.state)
        self.assertEqual(first['schema'], SCHEMA)
        self.assertEqual(first['branches']['handbook']['preflight'], 'conditions_reported')
        self.assertEqual(first['branches']['tutorial']['preflight'], 'blocked')
        self.assertEqual(len(first['preflight_receipts']), 2)
        self.assertEqual(Preflight(CONTRACT, CANDIDATE, ARTIFACT).scan(data, self.state), first)

        changed = deepcopy(CONTRACT)
        changed['branches']['tutorial'].append('safety_ref')
        before = self.state.read_bytes()
        with self.assertRaisesRegex(ValueError, 'belongs to another preflight contract'):
            Preflight(changed, CANDIDATE, ARTIFACT).scan(data, self.state)
        self.assertEqual(self.state.read_bytes(), before)

    def test_legacy_binding_checks_original_digest_and_historical_receipts(self):
        subprocess.run(['git', 'init', '-q', str(self.root)], check=True, capture_output=True)
        observations = self.root / 'observations.json'
        contract = self.root / 'contract.json'
        contract.write_text(json.dumps(CONTRACT))
        original = sha256(contract.read_bytes()).hexdigest()
        data = {'scope': SCOPE, 'revision': CANDIDATE, 'manual_sha256': ARTIFACT,
                'refs': {'preview_grant': 'proof:grant', 'editor_ref': 'proof:editor'}}
        observations.write_text(json.dumps(data))
        first = Preflight(CONTRACT, CANDIDATE, ARTIFACT).scan(data, self.state)
        with closing(sqlite3.connect(self.state)) as conn, conn:
            conn.execute('DROP TABLE preflight_contract')
        before = self.state.read_bytes()
        command = [sys.executable, '-B', str(ROOT / 'rsi'), '--root', str(self.root), 'delivery', 'preflight',
                   '--contract', str(contract), '--observations', str(observations), '--db', str(self.state),
                   '--candidate', CANDIDATE, '--artifact-sha256', ARTIFACT]

        def invoke(*extra):
            return subprocess.run([*command, *extra], capture_output=True, text=True, timeout=5)

        changed = deepcopy(CONTRACT)
        changed['branches']['handbook'].append('another_editor')
        contract.write_text(json.dumps(changed))
        for extra, reason in (
            ((), 'requires a verified original contract digest'),
            (('--legacy-contract-sha256', original), 'digest does not match'),
            (('--legacy-contract-sha256', sha256(contract.read_bytes()).hexdigest()), 'receipt does not match'),
        ):
            result = invoke(*extra)
            self.assertEqual(result.returncode, 2, result.stderr)
            self.assertIn(reason, result.stderr)
            self.assertEqual(self.state.read_bytes(), before)
        contract.write_text(json.dumps(CONTRACT))
        migrated = invoke('--legacy-contract-sha256', original)
        self.assertEqual(migrated.returncode, 0, migrated.stderr)
        expected = json.loads(json.dumps({'ok': True, **first}))
        self.assertEqual(json.loads(migrated.stdout), expected)
        self.assertEqual(json.loads(invoke().stdout), expected)

    def test_interruption_rolls_back_status_and_receipt_then_reuses_operation_ids(self):
        data = {'scope': SCOPE, 'revision': CANDIDATE, 'manual_sha256': ARTIFACT,
                'refs': {'preview_grant': 'proof:grant', 'editor_ref': 'proof:editor'}}
        child = '''
import json
import os
from pathlib import Path
import sys

from delivery import DeliveryStore
from preflight import Preflight

finish = DeliveryStore._finish_in
def interrupted(conn, operation, outcome, expected):
    assert finish(conn, operation, outcome, expected)
    os._exit(86)
DeliveryStore._finish_in = staticmethod(interrupted)
Preflight(json.loads(sys.argv[2]), sys.argv[3], sys.argv[4]).scan(json.loads(sys.argv[5]), Path(sys.argv[1]))
'''
        result = subprocess.run([sys.executable, '-B', '-c', child, str(self.state), json.dumps(CONTRACT),
                                 CANDIDATE, ARTIFACT, json.dumps(data)], cwd=Path(__file__).parent,
                                capture_output=True, text=True, timeout=5)
        self.assertEqual(result.returncode, 86, result.stderr)
        preflight = Preflight(CONTRACT, CANDIDATE, ARTIFACT)
        from delivery import DeliveryStore

        before = DeliveryStore(self.state).status(preflight.plan.id)
        self.assertEqual([row['status'] for row in before['steps']], ['pending'] * 3)
        self.assertEqual(before['observations'], [])
        after = preflight.scan(data, self.state)
        self.assertEqual([row['id'] for row in after['delivery']['steps'] if row['status'] == 'succeeded'],
                         ['baseline', 'handbook'])
        self.assertEqual([row['operation_id'] for row in after['delivery']['steps']],
                         [row['operation_id'] for row in before['steps']])
        self.assertEqual(len(after['preflight_receipts']), 2)
        self.assertEqual(preflight.scan(data, self.state), after)

    def test_legacy_claim_is_visible_and_other_branch_can_progress(self):
        preflight = Preflight(CONTRACT, CANDIDATE, ARTIFACT)
        data = {'scope': SCOPE, 'revision': CANDIDATE, 'manual_sha256': ARTIFACT,
                'refs': {'preview_grant': 'proof:grant'}}
        first = preflight.scan(data, self.state)
        known = next(row['operation_id'] for row in first['delivery']['steps'] if row['id'] == 'handbook')
        with closing(sqlite3.connect(self.state)) as conn, conn:
            conn.execute("UPDATE steps SET status='claimed' WHERE operation_id=?", (known,))
        data['refs'].update(editor_ref='proof:editor', reader_ref='proof:reader')
        after = preflight.scan(data, self.state)
        self.assertEqual(after['pending_reconciliation'], [known])
        self.assertEqual(after['branches']['handbook']['preflight'], 'reconciliation_required')
        self.assertEqual(after['branches']['tutorial']['preflight'], 'conditions_reported')
        self.assertEqual([row['step'] for row in after['preflight_receipts']], ['baseline', 'tutorial'])
        self.assertTrue(all(branch['field_acceptance'] == 'unverified' for branch in after['branches'].values()))

    def test_watch_stops_on_project_lock_or_contract_change(self):
        subprocess.run(['git', 'init', '-q', str(self.root)], check=True, capture_output=True)
        pin = self.root / '.rsi/lock.json'
        pin.parent.mkdir()
        lock = subprocess.check_output([sys.executable, '-B', str(ROOT / 'rsi'), 'lock'])
        contract = self.root / 'contract.json'
        observations = self.root / 'observation.json'
        observations.write_text(json.dumps({'scope': SCOPE}))
        for changed, message in ((pin, b'RSI project lock changed'), (contract, b'Preflight contract changed')):
            with self.subTest(changed=changed):
                pin.write_bytes(lock)
                contract.write_text(json.dumps(CONTRACT))
                with subprocess.Popen([
                    sys.executable, '-B', str(ROOT / 'rsi'), '--root', str(self.root),
                    'delivery', 'watch', '--contract', str(contract), '--db', str(self.state),
                    '--observations', str(observations), '--candidate', CANDIDATE,
                    '--artifact-sha256', ARTIFACT, '--watch-seconds', '8', '--interval-ms', '50',
                ], stdout=subprocess.PIPE, stderr=subprocess.PIPE) as watch:
                    try:
                        self.assertTrue(select.select([watch.stdout], [], [], 5)[0])
                        line = watch.stdout.readline()
                        self.assertTrue(line, 'Watcher emitted no event')
                        self.assertEqual(json.loads(line)['event'], 'preflight')
                        with changed.open('ab') as destination:
                            destination.write(b'\n')
                        stdout, stderr = watch.communicate(timeout=4)
                        self.assertEqual(watch.returncode, 2, stderr)
                        self.assertEqual(stdout, b'')
                        self.assertIn(message, stderr)
                    finally:
                        if watch.poll() is None:
                            watch.kill()
                            watch.wait(timeout=2)


if __name__ == '__main__':
    unittest.main()
