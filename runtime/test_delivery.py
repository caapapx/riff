from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Event
import unittest

from delivery import (
    DELIVERY_TOPOLOGY_LADDER,
    DeliveryStore,
    DeliveryWindow,
    ENVIRONMENT_ROLES,
    Grant,
    Operation,
    Outcome,
    Plan,
    SAFE_PLAN_ENVIRONMENTS,
    Step,
    classify_readiness_blocker,
    detect_hard_redlines,
    ladder_allows,
)


NOW = datetime(2026, 12, 7, tzinfo=timezone.utc)
CANDIDATE = 'a' * 40


def projection(result):
    return {row['id']: (row['status'], row['reason']) for row in result['steps']}


class DeliveryTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.database = self.root / 'delivery.sqlite'
        self.store = DeliveryStore(self.database)

    def authorize(self, run, *steps):
        return Grant('fixture-owner-approval', run, 'isolated', frozenset(steps), NOW, NOW + timedelta(hours=1))

    def advance(self, run, operations, grant=None):
        return self.store.advance(run, operations=operations, current_grant=lambda _: grant, clock=lambda: NOW)

    def test_new_evidence_only_resumes_the_blocked_branch(self):
        plan = Plan('demo-project', CANDIDATE, 'isolated', (
            Step('deploy', 'publish', 'isolated_write'),
            Step('seal', 'seal', 'probe_only', ('deploy',)),
            Step('oa', 'oa', 'probe_only', ('deploy',)),
            Step('personal', 'send_fixture', 'isolated_write', ('deploy',)),
        ))
        run = self.store.register(plan)
        grant = self.authorize(run, 'deploy', 'personal')
        calls = []
        approved_item = self.root / 'approved-oa-item'

        def execute(request):
            calls.append(request.step.id)
            return Outcome('succeeded', f'fixture:{request.operation_id}')

        operations = {
            'publish': Operation('isolated_write', execute),
            'seal': Operation('probe_only', execute),
            'oa': Operation('probe_only', execute, lambda _: None if approved_item.is_file() else 'oa_item_missing'),
            'send_fixture': Operation('isolated_write', execute),
        }
        self.assertEqual(projection(self.advance(run, operations, grant)), {
            'deploy': ('succeeded', None), 'seal': ('succeeded', None),
            'oa': ('pending', 'oa_item_missing'), 'personal': ('succeeded', None),
        })
        self.assertEqual(calls, ['deploy', 'seal', 'personal'])
        self.store = DeliveryStore(self.database)
        self.assertEqual(self.store.register(plan), run)
        approved_item.touch()
        result = self.advance(run, operations, grant)
        self.assertEqual(projection(result)['oa'], ('succeeded', None))
        self.assertEqual(self.advance(run, operations, grant), result)
        self.assertEqual(calls, ['deploy', 'seal', 'personal', 'oa'])
        output = subprocess.check_output([
            sys.executable, '-B', str(Path(__file__).with_name('delivery.py')),
            '--db', str(self.database), '--run', run,
        ], text=True)
        self.assertEqual(projection(json.loads(output)), projection(result))

    def test_no_effect_for_wrong_scope_expiry_or_withdrawn_grant(self):
        plan = Plan('demo-project', CANDIDATE, 'isolated', (Step('deploy', 'publish', 'isolated_write'),))
        run = self.store.register(plan)
        grant = self.authorize(run, 'deploy')
        target = self.root / 'published'
        operations = {'publish': Operation('isolated_write', lambda _: target.touch())}
        rejected = (
            None, replace(grant, revoked=True), replace(grant, expires_at=NOW),
            replace(grant, starts_at=NOW + timedelta(seconds=1)), replace(grant, run_id='wrong-candidate'),
            replace(grant, environment='host-a'), replace(grant, steps=frozenset({'rollback'})),
        )
        for entry in rejected:
            with self.subTest(grant=entry):
                self.assertEqual(projection(self.advance(run, operations, entry))['deploy'], ('pending', 'grant_required'))
                self.assertFalse(target.exists())
        views = iter((grant, replace(grant, revoked=True)))
        report = self.store.advance(run, operations=operations, current_grant=lambda _: next(views), clock=lambda: NOW)
        self.assertEqual(projection(report)['deploy'], ('pending', 'grant_changed'))
        self.assertFalse(target.exists())

    def test_rolls_back_once_after_definite_failure_with_separate_scope(self):
        run = self.store.register(Plan('demo-project', CANDIDATE, 'isolated', (
            Step('deploy', 'publish', 'isolated_write'),
            Step('smoke', 'smoke', 'probe_only', ('deploy',)),
            Step('restore', 'restore', 'isolated_write', ('deploy',), on_failure='smoke'),
            Step('inflight', 'audit', 'probe_only', ('deploy',)),
            Step('late-channel', 'verify', 'probe_only', ('deploy',)),
            Step('independent', 'verify', 'probe_only'),
        ), rollback_candidate='b' * 40))
        target = self.root / 'version'
        target.write_text('b' * 40)
        calls = []

        def publish(request):
            calls.append(request.step.id)
            target.write_text(request.candidate)
            return Outcome('succeeded', 'fixture:candidate-readback')

        def restore(request):
            calls.append(request.step.id)
            self.assertEqual(target.read_text(), request.candidate)
            target.write_text(request.rollback_candidate)
            self.assertEqual(target.read_text(), 'b' * 40)
            return Outcome('succeeded', 'fixture:baseline-readback')

        channel_ready = False
        operations = {
            'publish': Operation('isolated_write', publish), 'restore': Operation('isolated_write', restore),
            'smoke': Operation('probe_only', lambda _: Outcome('unknown', 'fixture:timeout')),
            'audit': Operation('probe_only', lambda _: Outcome('unknown', 'fixture:pending-audit')),
            'verify': Operation('probe_only', lambda request: Outcome('succeeded', 'fixture:verified'),
                                lambda request: None if request.step.id == 'independent' or channel_ready else 'channel_unavailable'),
        }
        grant = self.authorize(run, 'deploy', 'restore')
        report = self.advance(run, operations, grant)
        self.assertEqual(projection(report)['restore'], ('pending', 'wait-for-definite-failure:smoke'))
        self.assertEqual(projection(report)['late-channel'], ('pending', 'channel_unavailable'))
        self.assertEqual(projection(report)['independent'], ('succeeded', None))
        smoke = next(row for row in report['steps'] if row['id'] == 'smoke')
        self.assertTrue(self.store.reconcile(smoke['operation_id'], Outcome('failed', 'fixture:reconciled-failure')))
        channel_ready = True
        blocked = projection(self.advance(run, operations, grant))
        self.assertEqual(blocked['restore'], ('pending', 'outcome-unresolved:inflight'))
        self.assertEqual(blocked['late-channel'], ('pending', 'candidate-failed:smoke'))
        inflight = next(row for row in report['steps'] if row['id'] == 'inflight')
        self.assertTrue(self.store.reconcile(inflight['operation_id'], Outcome('succeeded', 'fixture:completed-audit')))
        self.assertEqual(projection(self.advance(run, operations, self.authorize(run, 'deploy')))['restore'], ('pending', 'grant_required'))
        report = self.advance(run, operations, grant)
        self.assertEqual(self.advance(run, operations, grant), report)
        self.assertEqual(calls, ['deploy', 'restore'])
        self.assertEqual(target.read_text(), 'b' * 40)
        self.assertEqual(projection(report)['restore'], ('succeeded', None))
        self.assertEqual(projection(report)['late-channel'], ('pending', 'candidate-failed:smoke'))
        self.assertEqual([row['status'] for row in report['observations']],
                         ['succeeded', 'unknown', 'unknown', 'succeeded', 'failed', 'succeeded', 'succeeded'])

    def test_cold_restart_keeps_the_claim_and_reconciles_only_that_operation(self):
        plan = Plan('demo-project', CANDIDATE, 'isolated', (
            Step('deploy', 'publish', 'isolated_write'),
            Step('dependent', 'verify', 'probe_only', ('deploy',)),
            Step('independent', 'verify', 'probe_only'),
        ))
        run = self.store.register(plan)
        log = self.root / 'writes'
        result = subprocess.run([
            sys.executable, '-B', '-c', '''
from datetime import datetime, timedelta, timezone
from pathlib import Path
import os
import sys
from delivery import DeliveryStore, Grant, Operation

database, run, log = sys.argv[1:]
now = datetime(2026, 12, 7, tzinfo=timezone.utc)
grant = Grant('owner', run, 'isolated', frozenset({'deploy'}), now, now + timedelta(hours=1))
def publish(request):
    Path(log).write_text(request.operation_id + '\\n')
    os._exit(72)
DeliveryStore(Path(database)).advance(run, operations={'publish': Operation('isolated_write', publish)},
                                    current_grant=lambda _: grant, clock=lambda: now)
''', str(self.database), run, str(log),
        ], cwd=Path(__file__).parent, timeout=10, check=False)
        self.assertEqual(result.returncode, 72)

        def publish(request):
            with log.open('a') as handle:
                handle.write(request.operation_id + '\n')
            return Outcome('succeeded', 'fixture:publish')

        operations = {'publish': Operation('isolated_write', publish),
                      'verify': Operation('probe_only', lambda _: Outcome('succeeded', 'fixture:verified'))}
        self.store = DeliveryStore(self.database)
        grant = self.authorize(run, 'deploy')
        report = self.advance(run, operations, grant)
        self.assertEqual(projection(report), {'deploy': ('claimed', None),
                                             'dependent': ('pending', 'dependency:deploy'),
                                             'independent': ('succeeded', None)})
        operation_id = report['steps'][0]['operation_id']
        self.assertEqual(log.read_text().splitlines(), [operation_id])
        proof = Outcome('succeeded', 'fixture:actual-readback')
        self.assertFalse(self.store.reconcile('other-operation', proof))
        self.assertTrue(self.store.reconcile(operation_id, proof))
        self.assertTrue(self.store.reconcile(operation_id, proof))
        self.assertFalse(self.store.reconcile(operation_id, Outcome('failed', 'fixture:conflict')))
        self.assertEqual(projection(self.advance(run, operations, grant))['dependent'], ('succeeded', None))
        self.assertEqual(log.read_text().splitlines(), [operation_id])

    def test_claim_rechecks_a_failure_discovered_during_readiness(self):
        run = self.store.register(Plan('demo-project', CANDIDATE, 'isolated', (
            Step('deploy', 'publish', 'isolated_write'),
            Step('smoke', 'smoke', 'probe_only', ('deploy',)),
            Step('restore', 'restore', 'isolated_write', ('deploy',), on_failure='smoke'),
            Step('late-channel', 'verify', 'probe_only', ('deploy',)),
        ), rollback_candidate='b' * 40))
        started, release = Event(), Event()
        calls = []

        def readiness(_):
            started.set()
            if not release.wait(3):
                return 'fixture_readback_timeout'
            return None

        operations = {
            'publish': Operation('isolated_write', lambda _: Outcome('succeeded', 'fixture:published')),
            'smoke': Operation('probe_only', lambda _: Outcome('unknown', 'fixture:timeout')),
            'verify': Operation('probe_only', lambda request: calls.append(request), readiness),
        }
        grant = self.authorize(run, 'deploy')
        with ThreadPoolExecutor(max_workers=1) as pool:
            scanning = pool.submit(self.advance, run, operations, grant)
            try:
                self.assertTrue(started.wait(3))
                smoke = self.store.status(run)['steps'][1]
                self.assertTrue(self.store.reconcile(smoke['operation_id'], Outcome('failed', 'fixture:verified-failure')))
            finally:
                release.set()
            self.assertEqual(projection(scanning.result(timeout=3))['late-channel'], ('pending', 'candidate-failed:smoke'))
        self.assertEqual(calls, [])

    def test_concurrent_scans_only_claim_once(self):
        run = self.store.register(Plan('demo-project', CANDIDATE, 'isolated', (
            Step('deploy', 'publish', 'isolated_write'),
        )))
        started, release = Event(), Event()
        calls = []

        def publish(request):
            calls.append(request.operation_id)
            started.set()
            if not release.wait(3):
                raise TimeoutError('Second scan did not finish')
            return Outcome('succeeded', 'fixture:published')

        operations = {'publish': Operation('isolated_write', publish)}
        grant = self.authorize(run, 'deploy')
        with ThreadPoolExecutor(max_workers=1) as pool:
            first = pool.submit(self.advance, run, operations, grant)
            try:
                self.assertTrue(started.wait(3))
                self.assertEqual(projection(self.advance(run, operations, grant))['deploy'], ('claimed', None))
            finally:
                release.set()
            self.assertEqual(projection(first.result(timeout=3))['deploy'], ('succeeded', None))
        self.assertEqual(len(calls), 1)

    def test_refuses_live_environment_wrong_port_and_forward_dependency(self):
        step = Step('deploy', 'publish', 'isolated_write')
        with self.assertRaises(ValueError):
            Plan('demo-project', CANDIDATE, 'host-a', (step,))
        with self.assertRaises(ValueError):
            Plan('demo-project', CANDIDATE, 'isolated', (replace(step, requires=('later',)),))
        run = self.store.register(Plan('demo-project', CANDIDATE, 'isolated', (step,)))
        for ports in ({}, {'publish': Operation('probe_only', lambda _: self.fail('wrong port called'))}):
            status = projection(self.advance(run, ports, self.authorize(run, 'deploy')))
            self.assertEqual(status['deploy'], ('pending', 'operation_unavailable'))

    def test_abstract_environment_roles_and_frozen_hash_preservation(self):
        self.assertEqual(ENVIRONMENT_ROLES, ('local', 'dev_canary', 'staging', 'prod'))
        self.assertEqual(SAFE_PLAN_ENVIRONMENTS, ('isolated', 'local', 'dev_canary'))
        step = Step('deploy', 'publish', 'isolated_write')
        isolated = Plan('demo-project', CANDIDATE, 'isolated', (step,))
        expected_frozen = (
            f'{{"candidate":"{CANDIDATE}","environment":"isolated","project":"demo-project",'
            '"rollback_candidate":null,"steps":[{"action":"publish","effect":"isolated_write",'
            '"id":"deploy","on_failure":null,"requires":[]}]}'
        )
        self.assertEqual(isolated.frozen, expected_frozen)

        for role in ('local', 'dev_canary'):
            plan = Plan('demo-project', CANDIDATE, role, (step,))
            run = self.store.register(plan)
            grant = Grant('owner', run, role, frozenset({'deploy'}), NOW, NOW + timedelta(hours=1))
            result = self.advance(
                run,
                {'publish': Operation('isolated_write', lambda req: Outcome('succeeded', f'{req.environment}:ok'))},
                grant,
            )
            self.assertEqual(projection(result)['deploy'], ('succeeded', None))

        for rejected in ('host-a', 'host-b', 'prod', 'staging', ''):
            with self.subTest(environment=rejected):
                with self.assertRaises(ValueError):
                    Plan('demo-project', CANDIDATE, rejected, (step,))

    def test_topology_ladder_and_readiness_blocker_offline_degradation(self):
        self.assertEqual(
            DELIVERY_TOPOLOGY_LADDER,
            ('prepare', 'local_commit', 'verify_ci', 'canary_or_preview', 'publish_pr', 'merge_or_release'),
        )
        self.assertTrue(ladder_allows('canary_or_preview', 'local_commit'))
        self.assertTrue(ladder_allows('canary_or_preview', 'canary_or_preview'))
        self.assertFalse(ladder_allows('local_commit', 'canary_or_preview'))

        for reason in ('env_unreachable', 'env_unreachable:host-a-ssh-timeout', 'channel_unavailable', 'offline'):
            with self.subTest(reason=reason):
                classified = classify_readiness_blocker(reason, requested_action='canary_or_preview')
                self.assertEqual(classified.category, 'env_unreachable')
                self.assertFalse(classified.is_code_failure)
                self.assertTrue(classified.can_degrade_offline)
                self.assertEqual(classified.degraded_action, 'local_commit')

        prep_only = classify_readiness_blocker('env_unreachable', requested_action='prepare')
        self.assertEqual(prep_only.degraded_action, 'prepare')

        failed = classify_readiness_blocker('candidate-failed:smoke')
        self.assertEqual(failed.category, 'candidate_failed')
        self.assertTrue(failed.is_code_failure)
        self.assertFalse(failed.can_degrade_offline)
        self.assertIsNone(failed.degraded_action)

        grant_needed = classify_readiness_blocker('grant_required')
        self.assertEqual(grant_needed.category, 'grant_required')
        self.assertFalse(grant_needed.is_code_failure)
        self.assertFalse(grant_needed.can_degrade_offline)

        ready = classify_readiness_blocker(None)
        self.assertEqual(ready.category, 'ready')
        self.assertFalse(ready.is_code_failure)

        for fault_reason in ('harness_pipeline_fault', 'harness_pipeline_fault:worktree-cleanup', 'harness_fault:sqlite-lock'):
            with self.subTest(reason=fault_reason):
                fault = classify_readiness_blocker(fault_reason)
                self.assertEqual(fault.category, 'harness_pipeline_fault')
                self.assertFalse(fault.is_code_failure)
                self.assertFalse(fault.can_degrade_offline)

    def test_delivery_window_enforces_matrix_and_hard_redlines(self):
        window = DeliveryWindow(
            ref='win-fix-01',
            project='demo-project',
            environment='dev_canary',
            change_kinds=frozenset({'fix', 'docs_test'}),
            reversibility_levels=frozenset({'git_revert_only', 'config_toggle'}),
            max_action='canary_or_preview',
            starts_at=NOW,
            expires_at=NOW + timedelta(hours=2),
            candidate=CANDIDATE,
        )
        self.assertTrue(
            window.allows(
                project='demo-project',
                environment='dev_canary',
                change_kind='fix',
                reversibility='git_revert_only',
                action='canary_or_preview',
                now=NOW,
                candidate=CANDIDATE,
            )
        )
        self.assertFalse(
            window.allows(
                project='demo-project',
                environment='dev_canary',
                change_kind='feature',
                reversibility='git_revert_only',
                action='local_commit',
                now=NOW,
                candidate=CANDIDATE,
            )
        )
        self.assertFalse(
            window.allows(
                project='demo-project',
                environment='dev_canary',
                change_kind='fix',
                reversibility='stateful_migration',
                action='local_commit',
                now=NOW,
                candidate=CANDIDATE,
            )
        )
        self.assertFalse(
            window.allows(
                project='demo-project',
                environment='dev_canary',
                change_kind='fix',
                reversibility='git_revert_only',
                action='publish_pr',
                now=NOW,
                candidate=CANDIDATE,
            )
        )

        # Hard redlines reject even if a window is constructed with broad change_kinds/reversibility
        permissive_window = DeliveryWindow(
            ref='win-broad',
            project='demo-project',
            environment='local',
            change_kinds=frozenset({'fix', 'security_auth'}),
            reversibility_levels=frozenset({'git_revert_only', 'irreversible'}),
            max_action='merge_or_release',
            starts_at=NOW,
            expires_at=NOW + timedelta(hours=1),
        )
        for kwargs, expected_redline in (
            ({'change_kind': 'security_auth', 'reversibility': 'git_revert_only'}, 'acl_bypass'),
            ({'change_kind': 'fix', 'reversibility': 'irreversible'}, 'destructive_migration'),
            ({'change_kind': 'fix', 'reversibility': 'git_revert_only', 'touches_foreign_dirty_files': True}, 'foreign_dirty_write'),
            ({'change_kind': 'fix', 'reversibility': 'git_revert_only', 'failing_required_checks': True}, 'failing_test_bypass'),
            ({'change_kind': 'fix', 'reversibility': 'git_revert_only', 'acl_bypass_requested': True}, 'acl_bypass'),
        ):
            verdict = permissive_window.check(
                project='demo-project',
                environment='local',
                action='local_commit',
                now=NOW,
                **kwargs,
            )
            self.assertFalse(verdict.allowed)
            self.assertIn(expected_redline, verdict.redlines)

        self.assertIn('prod_release', detect_hard_redlines(environment='prod'))
        self.assertEqual(
            detect_hard_redlines(environment='dev_canary', action='merge_or_release'),
            ('prod_release',),
        )
        merge_verdict = permissive_window.check(
            project='demo-project',
            environment='local',
            change_kind='fix',
            reversibility='git_revert_only',
            action='merge_or_release',
            now=NOW,
        )
        self.assertFalse(merge_verdict.allowed)
        self.assertIn('prod_release', merge_verdict.redlines)
        for forbidden_env in ('prod', 'host-a', 'staging'):
            with self.assertRaises(ValueError):
                DeliveryWindow(
                    ref='win-bad-env',
                    project='demo-project',
                    environment=forbidden_env,
                    change_kinds=frozenset({'fix'}),
                    reversibility_levels=frozenset({'git_revert_only'}),
                    max_action='local_commit',
                    starts_at=NOW,
                    expires_at=NOW + timedelta(hours=1),
                )


if __name__ == '__main__':
    unittest.main()
