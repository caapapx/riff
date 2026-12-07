from __future__ import annotations

import argparse
from collections.abc import Callable, Mapping
from contextlib import closing, contextmanager
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import sqlite3
from typing import Literal


Effect = Literal['probe_only', 'isolated_write']
Status = Literal['succeeded', 'failed', 'unknown']
IDENTIFIER = re.compile(r'[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}')


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def identifier(value: str) -> bool:
    return isinstance(value, str) and bool(IDENTIFIER.fullmatch(value))


@dataclass(frozen=True)
class Step:
    id: str
    action: str
    effect: Effect
    requires: tuple[str, ...] = ()
    on_failure: str | None = None


@dataclass(frozen=True)
class Plan:
    project: str
    candidate: str
    environment: str
    steps: tuple[Step, ...]
    rollback_candidate: str | None = None

    def __post_init__(self):
        if not identifier(self.project) or not re.fullmatch(r'[0-9a-f]{40}', self.candidate):
            raise ValueError('Expected a project identifier and full candidate Git SHA')
        if self.environment != 'isolated' or not self.steps:
            raise ValueError('Only nonempty isolated delivery plans are supported')
        if self.rollback_candidate is not None and (
            self.rollback_candidate == self.candidate or not re.fullmatch(r'[0-9a-f]{40}', self.rollback_candidate)
        ):
            raise ValueError('Expected a distinct full rollback Git SHA')
        previous: dict[str, Step] = {}
        rollback_targets: set[str] = set()
        for step in self.steps:
            if (not identifier(step.id) or not identifier(step.action) or step.id in previous
                    or step.effect not in ('probe_only', 'isolated_write')):
                raise ValueError(f'Invalid delivery step: {step.id}')
            if len(set(step.requires)) != len(step.requires) or set(step.requires) - previous.keys():
                raise ValueError(f'Dependencies must name distinct earlier steps: {step.id}')
            if step.on_failure is not None:
                if (self.rollback_candidate is None or step.effect != 'isolated_write'
                        or step.on_failure not in previous or len(step.requires) != 1):
                    raise ValueError(f'Invalid rollback dependencies: {step.id}')
                check = previous[step.on_failure]
                deployment = step.requires[0]
                if (check.effect != 'probe_only' or deployment not in check.requires
                        or previous[deployment].effect != 'isolated_write' or deployment in rollback_targets):
                    raise ValueError(f'Expected one deployment and failure check per rollback: {step.id}')
                rollback_targets.add(deployment)
            previous[step.id] = step

    @property
    def frozen(self) -> str:
        return json.dumps(asdict(self), sort_keys=True, separators=(',', ':'))

    @property
    def id(self) -> str:
        return digest(self.frozen)

    @classmethod
    def from_json(cls, value: str) -> Plan:
        data = json.loads(value)
        data['steps'] = tuple(Step(**{**step, 'requires': tuple(step['requires'])}) for step in data['steps'])
        return cls(**data)


@dataclass(frozen=True)
class Request:
    run_id: str
    project: str
    candidate: str
    environment: str
    step: Step
    rollback_candidate: str | None

    @property
    def operation_id(self) -> str:
        return digest(f'{self.run_id}:{self.step.id}')


@dataclass(frozen=True)
class Grant:
    ref: str
    run_id: str
    environment: str
    steps: frozenset[str]
    starts_at: datetime
    expires_at: datetime
    revoked: bool = False

    def applies(self, request: Request, now: datetime) -> bool:
        return (
            bool(self.ref.strip()) and not self.revoked and self.run_id == request.run_id
            and self.environment == request.environment and request.step.id in self.steps
            and self.starts_at <= now < self.expires_at
        )


@dataclass(frozen=True)
class Outcome:
    status: Status
    evidence: str

    def __post_init__(self):
        if self.status not in ('succeeded', 'failed', 'unknown') or not isinstance(self.evidence, str) or not self.evidence.strip():
            raise ValueError('An outcome must have a known status and evidence reference')


@dataclass(frozen=True)
class Operation:
    effect: Effect
    execute: Callable[[Request], Outcome]
    ready: Callable[[Request], str | None] | None = None


SCHEMA = '''
CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, plan TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS steps (
    run_id TEXT NOT NULL REFERENCES runs(id), id TEXT NOT NULL, operation_id TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending', reason TEXT, evidence TEXT, grant_ref TEXT,
    PRIMARY KEY (run_id, id)
);
CREATE TABLE IF NOT EXISTS observations (
    sequence INTEGER PRIMARY KEY, operation_id TEXT NOT NULL REFERENCES steps(operation_id),
    status TEXT NOT NULL, evidence TEXT NOT NULL
);
'''


class DeliveryStore:
    def __init__(self, path: Path):
        self.path = path

    @contextmanager
    def _connect(self, *, readonly: bool = False):
        path = self.path.absolute().as_uri() + '?mode=ro' if readonly else self.path
        with closing(sqlite3.connect(path, uri=readonly)) as conn, conn:
            conn.row_factory = sqlite3.Row
            conn.execute('PRAGMA foreign_keys = ON')
            yield conn

    def register(self, plan: Plan) -> str:
        with self._connect() as conn:
            conn.executescript(SCHEMA)
            conn.execute('INSERT OR IGNORE INTO runs VALUES (?, ?)', (plan.id, plan.frozen))
            conn.executemany(
                'INSERT OR IGNORE INTO steps (run_id, id, operation_id) VALUES (?, ?, ?)',
                [(plan.id, step.id, digest(f'{plan.id}:{step.id}')) for step in plan.steps],
            )
        return plan.id

    @staticmethod
    def _load(conn: sqlite3.Connection, run_id: str) -> tuple[Plan, dict[str, dict]]:
        row = conn.execute('SELECT plan FROM runs WHERE id=?', (run_id,)).fetchone()
        if row is None:
            raise ValueError('Unknown delivery run')
        plan = Plan.from_json(row['plan'])
        if plan.id != run_id:
            raise ValueError('Frozen delivery plan digest mismatch')
        rows = conn.execute('SELECT * FROM steps WHERE run_id=?', (run_id,)).fetchall()
        return plan, {row['id']: dict(row) for row in rows}

    def status(self, run_id: str) -> dict:
        with self._connect(readonly=True) as conn:
            conn.execute('BEGIN')
            plan, rows = self._load(conn, run_id)
            evidence = [dict(row) for row in conn.execute(
                'SELECT o.* FROM observations o JOIN steps s USING(operation_id) '
                'WHERE s.run_id=? ORDER BY o.sequence', (run_id,),
            )]
        return {
            'run_id': run_id, 'candidate': plan.candidate, 'environment': plan.environment,
            'rollback_candidate': plan.rollback_candidate,
            'steps': [{**asdict(step), **rows[step.id]} for step in plan.steps], 'observations': evidence,
        }

    def _pending_reason(self, operation_id: str, reason: str):
        with self._connect() as conn:
            conn.execute('UPDATE steps SET reason=? WHERE operation_id=? AND status=?', (reason, operation_id, 'pending'))

    def _claim(self, request: Request, grant: Grant | None, blockers: Callable[[dict[str, dict]], str | None]) -> bool:
        with self._connect() as conn:
            conn.execute('BEGIN IMMEDIATE')
            rows = conn.execute('SELECT * FROM steps WHERE run_id=?', (request.run_id,)).fetchall()
            blocked = blockers({row['id']: dict(row) for row in rows})
            if blocked is not None:
                conn.execute('UPDATE steps SET reason=? WHERE operation_id=? AND status=?',
                             (blocked, request.operation_id, 'pending'))
                return False
            return conn.execute(
                'UPDATE steps SET status=?, reason=NULL, grant_ref=? WHERE operation_id=? AND status=?',
                ('claimed', grant.ref if grant else None, request.operation_id, 'pending'),
            ).rowcount == 1

    def _release_unstarted(self, request: Request, reason: str):
        with self._connect() as conn:
            conn.execute(
                'UPDATE steps SET status=?, reason=?, grant_ref=NULL WHERE operation_id=? AND status=?',
                ('pending', reason, request.operation_id, 'claimed'),
            )

    @staticmethod
    def _finish_in(conn, operation_id: str, outcome: Outcome, expected: tuple[str, ...]) -> bool:
        placeholders = ','.join('?' for _ in expected)
        changed = conn.execute(
            f'UPDATE steps SET status=?, evidence=?, reason=NULL WHERE operation_id=? AND status IN ({placeholders})',
            (outcome.status, outcome.evidence, operation_id, *expected),
        ).rowcount
        if changed:
            conn.execute('INSERT INTO observations (operation_id, status, evidence) VALUES (?, ?, ?)',
                         (operation_id, outcome.status, outcome.evidence))
            return True
        row = conn.execute('SELECT status, evidence FROM steps WHERE operation_id=?', (operation_id,)).fetchone()
        return row is not None and tuple(row) == (outcome.status, outcome.evidence)

    def _finish(self, operation_id: str, outcome: Outcome, expected: tuple[str, ...]) -> bool:
        with self._connect() as conn:
            return self._finish_in(conn, operation_id, outcome, expected)

    def record_local_checks(self, run_id: str, missing: Mapping[str, list[str]], evidence: str) -> dict:
        outcome = Outcome('succeeded', evidence)
        with self._connect() as conn:
            conn.execute('BEGIN IMMEDIATE')
            plan, rows = self._load(conn, run_id)
            if any(step.effect != 'probe_only' for step in plan.steps):
                raise ValueError('Local check results require a probe-only plan')
            if set(missing) != rows.keys():
                raise ValueError('Local check results must match the frozen plan')
            for step in plan.steps:
                row = rows[step.id]
                if row['status'] != 'pending':
                    continue
                reason = next((f'dependency:{dep}' for dep in step.requires if rows[dep]['status'] != 'succeeded'), None)
                reason = reason or ','.join(missing[step.id])
                if reason:
                    conn.execute('UPDATE steps SET reason=? WHERE operation_id=?', (reason, row['operation_id']))
                elif self._finish_in(conn, row['operation_id'], outcome, ('pending',)):
                    row['status'] = 'succeeded'
        return self.status(run_id)

    def reconcile(self, operation_id: str, outcome: Outcome) -> bool:
        """Trusted host only, after it has proved the prior owner stopped and checked the same operation."""
        if outcome.status == 'unknown':
            raise ValueError('Reconciliation requires a definite outcome')
        return self._finish(operation_id, outcome, ('claimed', 'unknown'))

    def advance(
        self,
        run_id: str,
        *,
        operations: Mapping[str, Operation],
        current_grant: Callable[[Request], Grant | None],
        clock: Callable[[], datetime] = lambda: datetime.now(timezone.utc),
    ) -> dict:
        with self._connect(readonly=True) as conn:
            conn.execute('BEGIN')
            plan, rows = self._load(conn, run_id)
        ancestors: dict[str, set[str]] = {}
        for step in plan.steps:
            ancestors[step.id] = set(step.requires).union(*(ancestors[dependency] for dependency in step.requires))
        for step in plan.steps:
            if rows[step.id]['status'] != 'pending':
                continue
            request = Request(run_id, plan.project, plan.candidate, plan.environment, step, plan.rollback_candidate)
            operation = operations.get(step.action)

            def blockers(current: dict[str, dict]) -> str | None:
                return self._dependency_block(step, current, plan, ancestors)

            blocked = blockers(rows)
            if blocked is None and (operation is None or operation.effect != step.effect):
                blocked = 'operation_unavailable'
            if blocked is None and operation is not None:
                blocked = self._readiness(operation, request)
            if blocked is not None:
                self._pending_reason(request.operation_id, blocked)
                continue
            assert operation is not None
            grant = None
            if step.effect == 'isolated_write':
                grant = self._grant(request, current_grant, clock)
                if grant is None:
                    self._pending_reason(request.operation_id, 'grant_required')
                    continue
            if not self._claim(request, grant, blockers):
                continue
            if grant is not None:
                blocked = self._readiness(operation, request)
                if blocked is not None:
                    self._release_unstarted(request, blocked)
                    continue
                if self._grant(request, current_grant, clock) != grant:
                    self._release_unstarted(request, 'grant_changed')
                    continue
            try:
                outcome = operation.execute(request)
                if not isinstance(outcome, Outcome):
                    raise TypeError('Operation did not return an Outcome')
            except Exception as exc:
                outcome = Outcome('unknown', f'operation-error:{type(exc).__name__}')
            self._finish(request.operation_id, outcome, ('claimed',))
            rows[step.id]['status'] = outcome.status
        return self.status(run_id)

    @staticmethod
    def _readiness(operation: Operation, request: Request) -> str | None:
        if operation.ready is None:
            return None
        try:
            return operation.ready(request)
        except Exception:
            return 'readiness_unavailable'

    @staticmethod
    def _grant(request: Request, lookup: Callable[[Request], Grant | None], clock: Callable[[], datetime]) -> Grant | None:
        try:
            grant = lookup(request)
            return grant if grant is not None and grant.applies(request, clock()) else None
        except Exception:
            return None

    @staticmethod
    def _dependency_block(step: Step, rows: dict[str, dict], plan: Plan, ancestors: dict[str, set[str]]) -> str | None:
        for dependency in step.requires:
            if rows[dependency]['status'] != 'succeeded':
                return f'dependency:{dependency}'
        for rollback in plan.steps:
            if rollback.on_failure is None:
                continue
            failed = rows[rollback.on_failure]['status'] == 'failed'
            deployment = rollback.requires[0]
            if rollback.id == step.id:
                if not failed:
                    return f'wait-for-definite-failure:{rollback.on_failure}'
                for related, dependencies in ancestors.items():
                    if (related != step.id and deployment in dependencies
                            and rows[related]['status'] in ('claimed', 'unknown')):
                        return f'outcome-unresolved:{related}'
            elif failed and deployment in ancestors[step.id]:
                return f'candidate-failed:{rollback.on_failure}'
        return None


def main() -> int:
    parser = argparse.ArgumentParser(description='Read a local RSI delivery run')
    parser.add_argument('--db', type=Path, required=True)
    parser.add_argument('--run', required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(DeliveryStore(args.db).status(args.run), ensure_ascii=False, indent=2))
    except (OSError, ValueError, sqlite3.Error) as exc:
        parser.exit(2, f'{exc}\n')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
