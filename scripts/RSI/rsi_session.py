"""Evaluate a project policy, retain immutable observations and export a replay."""
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
from contextlib import closing
from datetime import datetime, timezone

from rsi_experiments import advance, history
from rsi_policy import choice, decide, fields, fingerprint, flag, identifiers, integer, label, policy


FORMAT = 'rsi-replay/v1'


def read_json(path):
    if path == '-':
        raw = sys.stdin.buffer.read(262145)
    else:
        target = Path(path).resolve(strict=True)
        if target.suffix != '.json' or not target.is_file():
            raise ValueError('input must be a regular JSON file')
        with target.open('rb') as stream:
            raw = stream.read(262145)
    if len(raw) > 262144:
        raise ValueError('input exceeds 256 KiB')
    return json.loads(raw)


def cli(sub):
    group = sub.add_parser('session', help='portable policy, experiments and observational receipts')
    actions = group.add_subparsers(dest='session_command', required=True)
    for name in ('decide', 'compare'):
        action = actions.add_parser(name)
        action.add_argument('--input', required=True, help='JSON file or - for stdin')
        action.add_argument('--policy', help='policy JSON; defaults to conservative baseline')
        if name == 'compare':
            action.add_argument('--candidate-policy', required=True)
        else:
            action.add_argument('--record', action='store_true', help='persist frozen inputs and decision locally')
            action.add_argument('--attempt', default='initial', help='stable host attempt ID, reuse only for retries')
    obs = actions.add_parser('observe')
    obs.add_argument('--run', required=True)
    obs.add_argument('--input', required=True)
    experiment = actions.add_parser('experiment', help='append a revision to a paired test experiment')
    experiment.add_argument('--input', required=True)
    actions.add_parser('export')
    actions.add_parser('version')
    verifier = actions.add_parser('eval', help='verify project evidence through the Node.js evaluation adapter')
    verifier.add_argument('--run', required=True)
    verifier.add_argument('--input', required=True)
    weigh = actions.add_parser('weigh', help='route newly uncovered decision questions')
    weigh.add_argument('--input', required=True)
    weigh.add_argument('--policy')


def db_path(root):
    common = subprocess.check_output(['git', '-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir'], text=True).strip()
    return Path(common) / 'rsi-observations.sqlite3'


def db_open(path, write):
    mode = 'rwc' if write else 'ro'
    conn = sqlite3.connect(path.as_uri() + '?mode=' + mode, uri=True, timeout=10)
    conn.execute('PRAGMA foreign_keys=ON')
    if write:
        conn.execute('CREATE TABLE IF NOT EXISTS decisions (id TEXT PRIMARY KEY, body TEXT NOT NULL, recorded TEXT NOT NULL)')
        conn.execute('CREATE TABLE IF NOT EXISTS observations (run TEXT REFERENCES decisions(id), event TEXT, body TEXT NOT NULL, recorded TEXT NOT NULL, PRIMARY KEY(run,event))')
    return conn


def bundle_digest():
    root = Path(__file__).resolve().parents[2]
    if (root / 'rsi').is_file():
        from rsi_bundle import lock

        return lock()['bundle_sha256']
    from rsi_portable import TOOLKIT

    return fingerprint({p: hashlib.sha256((root / p).read_bytes()).hexdigest() for p in TOOLKIT})


def freeze(req, cfg, attempt='initial'):
    cfg = policy(cfg)
    decision = decide(req, cfg)
    record = {'attempt': label(attempt), 'bundle_sha256': bundle_digest(), 'input_digest': fingerprint(req), 'policy_digest': fingerprint(cfg), 'input': req, 'policy': cfg, 'decision': decision}
    return {'id': fingerprint(record), **record}


def now():
    return datetime.now(timezone.utc).isoformat()


def observe(conn, run, event):
    keys = ('id', 'kind', 'status', 'refs', 'actual_seats', 'model', 'effort', 'human_minutes', 'latency_ms', 'cost_micros', 'missed_severe', 'actor', 'phase', 'outcome', 'retrieval', 'index_state', 'source_verified')
    fields(event, keys, ('id', 'kind', 'status', 'refs', 'actor'))
    label(event['id'])
    choice(event['kind'], ('assessment', 'seat', 'validation', 'execution', 'feedback', 'recovery'))
    choice(event['actor'], ('host', 'maintainer', 'observer'))
    choice(event['status'], ('completed', 'failed', 'partial', 'unknown', 'corrected', 'pending'))
    if not identifiers(event['refs']) and event['status'] in ('completed', 'corrected', 'failed'):
        raise ValueError('observed outcome requires an evidence reference')
    for key in ('actual_seats', 'human_minutes', 'latency_ms', 'cost_micros'):
        if key in event:
            integer(event[key], 0, 2**53 - 1)
    for key in ('missed_severe', 'source_verified'):
        if key in event:
            flag(event[key])
    if 'phase' in event:
        choice(event['phase'], ('frame', 'plan-sources', 'collect', 'challenge', 'judge'))
    if 'outcome' in event:
        choice(event['outcome'], ('adopt', 'reject', 'insufficient', 'needs-owner'))
    if 'retrieval' in event:
        label(event['retrieval'])
    if 'index_state' in event:
        choice(event['index_state'], ('ready', 'missing', 'stale', 'unknown', 'unavailable'))
    for key in ('model', 'effort'):
        if key in event:
            label(event[key])
    body = json.dumps(event, sort_keys=True, ensure_ascii=False, allow_nan=False)
    conn.execute('BEGIN IMMEDIATE')
    if not conn.execute('SELECT 1 FROM decisions WHERE id=?', (run,)).fetchone():
        raise ValueError('unknown run')
    prior = conn.execute('SELECT body FROM observations WHERE run=? AND event=?', (run, event['id'])).fetchone()
    if prior and prior[0] != body:
        raise ValueError('event id already has a different payload')
    if not prior:
        conn.execute('INSERT INTO observations VALUES (?,?,?,?)', (run, event['id'], body, now()))
    return {'id': run, 'event': event['id'], 'duplicate': bool(prior)}


def export(conn):
    records = {}
    for run, body, recorded in conn.execute('SELECT id,body,recorded FROM decisions ORDER BY recorded,id'):
        records[run] = {**json.loads(body), 'recorded': recorded, 'observations': []}
    for run, body, recorded in conn.execute('SELECT run,body,recorded FROM observations ORDER BY recorded,rowid'):
        records[run]['observations'].append({**json.loads(body), 'recorded': recorded})
    return {'schema': FORMAT, 'runs': list(records.values()), 'experiments': history(conn)}


def run_session(args):
    name = args.session_command
    if name == 'version':
        return {'schema': FORMAT, 'bundle_sha256': bundle_digest()}
    if name in ('decide', 'compare'):
        request = read_json(args.input)
        project_policy = Path(args.root) / '.rsi/project.json'
        policy_path = args.policy or (project_policy if project_policy.is_file() else None)
        base = freeze(request, read_json(policy_path) if policy_path else {}, getattr(args, 'attempt', 'initial'))
        if name == 'compare':
            candidate = freeze(request, read_json(args.candidate_policy))
            compared = now()
            unique = {row['id']: row for row in (base, candidate)}
            return {'schema': FORMAT, 'baseline': base, 'candidate': candidate,
                    'runs': [{**row, 'recorded': compared, 'observations': []} for row in unique.values()],
                    'changed': [k for k, v in base['decision'].items() if candidate['decision'][k] != v]}
        if not args.record:
            return base
        with closing(db_open(db_path(args.root), True)) as conn, conn:
            conn.execute('INSERT OR IGNORE INTO decisions VALUES (?,?,?)', (base['id'], json.dumps(base, ensure_ascii=False), now()))
        return base
    if name in ('eval', 'weigh') or (name == 'experiment' and (Path(args.root) / '.rsi/eval.json').exists()):
        raise ValueError('formal evaluation requires the TypeScript session runtime')
    path = db_path(args.root)
    if name == 'export' and not path.exists():
        return {'schema': FORMAT, 'runs': []}
    with closing(db_open(path, False if name == 'export' else True)) as conn, conn:
        if name == 'export':
            conn.execute('BEGIN')
            return export(conn)
        if name == 'experiment':
            return advance(conn, read_json(args.input))
        return observe(conn, args.run, read_json(args.input))
