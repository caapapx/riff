from __future__ import annotations

from contextlib import closing
from dataclasses import dataclass
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import time

from delivery import DeliveryStore, Plan, Step, digest, identifier


SCHEMA = 'rsi-delivery-preflight/v1'
MAX_INPUT = 16384


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'))


def unique_keys(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError('Duplicate observation or contract key')
    return result


def read_input(path: Path) -> bytes:
    if path.is_symlink():
        raise ValueError('Preflight input must not be a symlink')
    flags = os.O_RDONLY | getattr(os, 'O_NONBLOCK', 0) | getattr(os, 'O_NOFOLLOW', 0)
    with os.fdopen(os.open(path, flags), 'rb') as handle:
        if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
            raise ValueError('Preflight input must be a regular file')
        value = handle.read(MAX_INPUT + 1)
    if len(value) > MAX_INPUT:
        raise ValueError('Preflight input exceeds 16 KiB')
    return value


def require_digest(value, length, label):
    if not isinstance(value, str) or len(value) != length or not re.fullmatch('[0-9a-f]+', value):
        raise ValueError(f'Invalid {label}')


def labels(value):
    if not isinstance(value, list) or not all(identifier(item) for item in value):
        raise ValueError('Expected a list of preflight identifiers')
    if len(set(value)) != len(value):
        raise ValueError('Duplicate preflight identifier')
    return tuple(value)


@dataclass(frozen=True)
class Match:
    field: str
    equals: str
    missing: str


def matches(value):
    if not isinstance(value, list):
        raise ValueError('Expected a list of digest matches')
    result = []
    for rule in value:
        if (not isinstance(rule, dict) or set(rule) != {'field', 'equals', 'missing'}
                or not identifier(rule['field']) or not identifier(rule['missing'])
                or rule['equals'] not in ('candidate', 'artifact')):
            raise ValueError('Invalid preflight digest match')
        result.append(Match(**rule))
    return tuple(result)


class Preflight:
    def __init__(self, contract, candidate: str, artifact: str):
        require_digest(candidate, 40, 'candidate SHA')
        require_digest(artifact, 64, 'artifact digest')
        keys = {'schema', 'project', 'target', 'artifact_field', 'baseline', 'common', 'common_refs', 'branches'}
        if not isinstance(contract, dict) or set(contract) != keys or contract['schema'] != SCHEMA:
            raise ValueError('Unsupported preflight contract')
        if not all(identifier(contract[key]) for key in ('project', 'target', 'artifact_field')):
            raise ValueError('Invalid preflight contract identifier')
        artifact_field = contract['artifact_field']
        if artifact_field in ('candidate', 'target', 'scope', 'refs'):
            raise ValueError('Reserved preflight artifact field')
        branches = contract['branches']
        if not isinstance(branches, dict) or not branches or len(branches) > 32 or 'baseline' in branches:
            raise ValueError('Invalid preflight branches')
        labels(list(branches))
        self.branches = {branch: labels(refs) for branch, refs in branches.items()}
        self.baseline = matches(contract['baseline'])
        self.common = matches(contract['common'])
        self.common_refs = labels(contract['common_refs'])
        self.digest_matches = {rule.field: rule.equals for rule in (*self.baseline, *self.common)}
        self.references = set(self.common_refs).union(*self.branches.values())
        if (not self.baseline or len(self.digest_matches) != len(self.baseline) + len(self.common)
                or (self.references | self.digest_matches.keys()) & {'scope', 'refs'}
                or self.references & self.digest_matches.keys()):
            raise ValueError('Conflicting preflight requirements')
        self.scope = {'candidate': candidate, 'target': contract['target'], artifact_field: artifact}
        self.expected = {'candidate': candidate, 'artifact': artifact}
        self.contract_id = digest(canonical({'contract': contract, 'branch_order': list(branches)}))
        self.plan = Plan(contract['project'], candidate, 'isolated', (
            Step('baseline', f'baseline-{artifact}', 'probe_only'),
            *(Step(name, f'preflight-{name}', 'probe_only', ('baseline',)) for name in branches),
        ))

    def validate(self, data):
        fields = self.digest_matches.keys() | {'scope', 'refs'}
        if not isinstance(data, dict) or data.keys() - fields or data.get('scope') != self.scope:
            raise ValueError('Observations must match this candidate, target and artifact')
        for name, expected in self.digest_matches.items():
            if data.get(name) is not None:
                require_digest(data[name], len(self.expected[expected]), name)
        refs = data.get('refs', {})
        if not isinstance(refs, dict) or refs.keys() - self.references:
            raise ValueError('Unknown readiness reference')
        if any(not isinstance(ref, str) or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}', ref)
               for ref in refs.values()):
            raise ValueError('Readiness references must be short evidence identifiers')

    def open_store(self, state, evidence, payload, *, bind_legacy):
        if state.is_symlink() or not state.name.endswith('.rsi-delivery.sqlite'):
            raise ValueError('Use a dedicated .rsi-delivery.sqlite file, not a symlink')
        state = state.parent.resolve(strict=True) / state.name
        if state.exists() and not state.is_file():
            raise ValueError('Delivery state must be a regular file')
        uninitialized = not state.exists() or state.stat().st_size == 0
        engine = {'runs', 'steps', 'observations'}
        legacy = {'preflight_run', 'preflight_inputs'}
        current = legacy | {'preflight_contract'}
        with closing(sqlite3.connect(state)) as conn, conn:
            conn.execute('BEGIN IMMEDIATE')
            tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            allowed = (engine, legacy, current, engine | legacy, engine | current)
            if tables not in allowed and not (uninitialized and not tables):
                raise ValueError('Existing file is not a delivery state database')
            if 'runs' in tables and conn.execute('SELECT 1 FROM runs WHERE id<>? LIMIT 1', (self.plan.id,)).fetchone():
                raise ValueError('Delivery state belongs to another plan')
            if tables and 'preflight_contract' not in tables:
                if not bind_legacy:
                    raise ValueError('Legacy delivery state requires a verified original contract digest')
                self.verify_legacy(conn, tables)
            elif 'preflight_contract' in tables:
                bound = conn.execute('SELECT digest FROM preflight_contract WHERE slot=1').fetchone()
                if bound != (self.contract_id,):
                    raise ValueError('Delivery state belongs to another preflight contract')
            conn.execute('CREATE TABLE IF NOT EXISTS preflight_run (slot INTEGER PRIMARY KEY CHECK (slot=1), run_id TEXT NOT NULL)')
            conn.execute('INSERT OR IGNORE INTO preflight_run VALUES (1, ?)', (self.plan.id,))
            if conn.execute('SELECT run_id FROM preflight_run WHERE slot=1').fetchone()[0] != self.plan.id:
                raise ValueError('Delivery state belongs to another plan')
            conn.execute('CREATE TABLE IF NOT EXISTS preflight_contract (slot INTEGER PRIMARY KEY CHECK (slot=1), digest TEXT NOT NULL)')
            conn.execute('INSERT OR IGNORE INTO preflight_contract VALUES (1, ?)', (self.contract_id,))
            conn.execute('CREATE TABLE IF NOT EXISTS preflight_inputs (evidence TEXT PRIMARY KEY, observation TEXT NOT NULL)')
            conn.execute('INSERT OR IGNORE INTO preflight_inputs VALUES (?, ?)', (evidence, payload))
        return DeliveryStore(state)

    def verify_legacy(self, conn, tables):
        if 'observations' not in tables:
            return
        if 'preflight_inputs' not in tables:
            if conn.execute('SELECT 1 FROM observations LIMIT 1').fetchone():
                raise ValueError('Legacy preflight receipts have no original observations')
            return
        rows = conn.execute('SELECT s.id, o.status, o.evidence, i.observation FROM observations o '
                            'LEFT JOIN steps s USING(operation_id) LEFT JOIN preflight_inputs i USING(evidence)')
        for step, status, evidence, payload in rows:
            if status != 'succeeded' or not isinstance(payload, str) or evidence != f'preflight:{digest(payload)}':
                raise ValueError('Legacy preflight receipt has no valid source')
            data = json.loads(payload, object_pairs_hook=unique_keys)
            self.validate(data)
            baseline, common, branches = self.gaps(data)
            if baseline or (step != 'baseline' and (step not in branches or common or branches[step])):
                raise ValueError('Legacy preflight receipt does not match the supplied contract')

    def receipt_sources(self, state, observations, step_ids):
        receipts = []
        baseline_fields = tuple(rule.field for rule in self.baseline)
        with closing(sqlite3.connect(state.as_uri() + '?mode=ro', uri=True)) as conn:
            for item in observations:
                evidence = item['evidence']
                row = conn.execute('SELECT observation FROM preflight_inputs WHERE evidence=?', (evidence,)).fetchone()
                step = step_ids[item['operation_id']]
                covered = baseline_fields
                if step != 'baseline':
                    covered += (*[rule.field for rule in self.common], *self.common_refs, *self.branches[step])
                source = None
                if row and evidence == f'preflight:{digest(row[0])}':
                    try:
                        data = json.loads(row[0], object_pairs_hook=unique_keys)
                        self.validate(data)
                        source = {key: value for key, value in {**data, **data.get('refs', {})}.items() if key in covered}
                    except (ValueError, RecursionError):
                        pass
                receipts.append({'step': step, 'operation_id': item['operation_id'], 'evidence': evidence,
                                 'kind': 'preflight_check', 'covered': list(covered), 'reported_source': source})
        return receipts

    def gaps(self, data):
        refs = data.get('refs', {})
        baseline = [rule.missing for rule in self.baseline if data.get(rule.field) != self.expected[rule.equals]]
        common = [key for key in self.common_refs if key not in refs]
        common.extend(rule.missing for rule in self.common if data.get(rule.field) != self.expected[rule.equals])
        branches = {name: [key for key in needed if key not in refs] for name, needed in self.branches.items()}
        return baseline, common, branches

    def scan(self, data, state, *, bind_legacy=False):
        self.validate(data)
        baseline, common, branches = self.gaps(data)
        missing = {'baseline': baseline, **{name: [*baseline, *common, *gaps] for name, gaps in branches.items()}}
        payload = canonical(data)
        evidence = f'preflight:{digest(payload)}'
        store = self.open_store(state, evidence, payload, bind_legacy=bind_legacy)
        run = store.register(self.plan)
        delivery = store.record_local_checks(run, missing, evidence)
        ids = {row['operation_id']: row['id'] for row in delivery['steps']}
        held = {row['id'] for row in delivery['steps'] if row['status'] in ('claimed', 'unknown')}
        projections = {}
        for name, gaps in branches.items():
            status = 'blocked' if missing[name] else 'conditions_reported'
            if status == 'conditions_reported' and ('baseline' in held or name in held):
                status = 'reconciliation_required'
            projections[name] = {'missing': gaps, 'preflight': status, 'field_acceptance': 'unverified'}
        result = {'schema': SCHEMA, 'scope': data['scope'], 'baseline_missing': baseline, 'common_missing': common,
                  'branches': projections, 'delivery': delivery,
                  'preflight_receipts': self.receipt_sources(store.path, delivery['observations'], ids)}
        if held:
            result['pending_reconciliation'] = [row['operation_id'] for row in delivery['steps'] if row['id'] in held]
        return result


def emit(event, **fields):
    print(json.dumps({'event': event, **fields}, ensure_ascii=False), flush=True)


def execute(args, pin, pin_bytes):
    contract_bytes = read_input(args.contract)
    preflight = Preflight(json.loads(contract_bytes, object_pairs_hook=unique_keys), args.candidate, args.artifact_sha256)
    if args.delivery_command == 'preflight':
        legacy_digest = args.legacy_contract_sha256
        if legacy_digest is not None:
            require_digest(legacy_digest, 64, 'legacy contract digest')
            if legacy_digest != sha256(contract_bytes).hexdigest():
                raise ValueError('Original contract digest does not match the supplied contract')
        data = json.loads(read_input(args.observations), object_pairs_hook=unique_keys)
        return preflight.scan(data, args.db, bind_legacy=legacy_digest is not None)
    if not 1 <= args.watch_seconds <= 3600 or not 50 <= args.interval_ms <= 5000:
        raise ValueError('Watch duration must be 1–3600 s, interval must be 50–5000 ms')
    deadline = time.monotonic() + args.watch_seconds
    previous_data = previous_report = rejection = None
    while time.monotonic() < deadline:
        if (pin.read_bytes() if pin.is_file() else None) != pin_bytes:
            raise ValueError('RSI project lock changed; restart the watcher to verify the new package')
        if read_input(args.contract) != contract_bytes:
            raise ValueError('Preflight contract changed; restart the watcher')
        try:
            data = json.loads(read_input(args.observations), object_pairs_hook=unique_keys)
            preflight.validate(data)
        except OSError:
            reason = 'observation_unavailable'
        except (ValueError, RecursionError):
            reason = 'observation_invalid'
        else:
            reason = None
        if reason is not None and reason != rejection:
            emit('observation_rejected', reason=reason)
        if reason is None:
            changed = data != previous_data
            if changed:
                previous_report = preflight.scan(data, args.db)
                previous_data = data
            if changed or rejection is not None:
                emit('preflight', result=previous_report)
        rejection = reason
        remaining = deadline - time.monotonic()
        if remaining > 0:
            time.sleep(min(args.interval_ms / 1000, remaining))
    emit('watch_finished', reason='time_window_elapsed')
    return None
