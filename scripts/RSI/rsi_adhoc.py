"""Bounded, opt-in task coordination. Does not launch agents or grant permissions."""
from __future__ import annotations

from contextlib import contextmanager
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import time
import uuid

from rsi_continuity import Continuity, digest, fingerprint, git, location, safe_text, validate_scope
from rsi_state import StateError


def text(value, limit=1600):
    if not isinstance(value, str) or not value.strip() or len(value) > limit or safe_text(value, limit) != value:
        raise StateError("nonempty, bounded, credential-free text required")
    return value.strip()


def artifact(value, vault=None):
    p = Path(text(value, 4096))
    resolved = p.resolve()
    if not p.is_absolute() or p != resolved or any(
        part.startswith('.env') or part in {'.ssh', '.aws', '.gnupg'} for part in resolved.parts
    ):
        raise StateError("artifact requires a canonical nonprivate absolute file path")
    if '.git' in resolved.parts and (vault is None or not resolved.is_relative_to(vault.resolve())):
        raise StateError('private Git storage cannot be evidence input')
    if not p.is_file() or p.stat().st_size > 8_000_000:
        raise StateError("missing or oversized evidence file")
    return {"path": str(p), "sha256": digest(p.read_bytes())}


def intact(item, vault=None):
    if artifact(item['path'], vault) != item:
        raise StateError("evidence file changed")


def check_inputs(argv, worktree):
    """Record explicit executable/file inputs; caller still declares transitive scope."""
    values = []
    for index, arg in enumerate(argv):
        if not isinstance(arg, str) or safe_text(arg, 10000) != arg:
            raise StateError('credential-free argv required')
        name = (shutil.which(arg) or arg) if index == 0 else arg
        p = Path(name) if Path(name).is_absolute() else Path(worktree) / name
        try:
            resolved = p.resolve()
            if any(x.startswith('.env') or x in {'.ssh', '.aws', '.gnupg', '.git'} for x in resolved.parts):
                raise StateError('private check input')
            if p.is_file():
                if index and not resolved.is_relative_to(Path(worktree)):
                    raise StateError('file input outside worktree')
                if p.stat().st_size > 64_000_000:
                    raise StateError('oversized check input')
                values.append({'path': str(resolved), 'sha256': digest(resolved.read_bytes())})
        except OSError:
            continue  # inline -c expressions may not be valid paths
    return values


class Adhoc(Continuity):
    def __init__(self, root):
        super().__init__(root)
        # No DDL, writes or hook changes in the running CNR/legacy database.
        self.db = self.db.parent / 'adhoc' / 'state.sqlite3'

    def init(self):
        super().init()
        with self.connect(True) as c:
            c.execute('''CREATE TABLE IF NOT EXISTS adhoc_tasks(
                id TEXT PRIMARY KEY, dedupe TEXT UNIQUE NOT NULL, request TEXT NOT NULL,
                state TEXT NOT NULL, attempt TEXT, session TEXT, handle TEXT,
                baseline TEXT, evidence TEXT, audit TEXT NOT NULL, updated REAL NOT NULL)''')
            c.execute('''CREATE TABLE IF NOT EXISTS adhoc_checks(
                task_id TEXT NOT NULL, attempt TEXT NOT NULL, run_id TEXT PRIMARY KEY, inputs TEXT NOT NULL)''')
        return {'adhoc_version': 1, 'db': str(self.db), 'legacy_unchanged': True}

    @contextmanager
    def transaction(self):
        with self.connect(True) as c:
            c.execute('BEGIN IMMEDIATE')
            yield c

    def _row(self, c, task_id, attempt=None, states=None):
        row = c.execute('SELECT * FROM adhoc_tasks WHERE id=?', (task_id,)).fetchone()
        if row is None:
            raise StateError('unknown adhoc task')
        r = dict(row)
        for name in ('request', 'baseline', 'evidence', 'audit'):
            r[name] = json.loads(r[name]) if r[name] else None
        if attempt is not None and attempt != r['attempt']:
            raise StateError('stale attempt')
        if states is not None and r['state'] not in states:
            raise StateError('state does not permit operation: ' + r['state'])
        return r

    def _save(self, c, r, event, **updates):
        r.update(updates)
        r['audit'].append({'event': event, 'attempt': r['attempt'], 'session': r['session'],
                           'handle': r['handle'], 'time': time.time()})
        c.execute('''UPDATE adhoc_tasks SET state=?,attempt=?,session=?,handle=?,baseline=?,
                     evidence=?,audit=?,updated=? WHERE id=?''',
                  (r['state'], r['attempt'], r['session'], r['handle'], json.dumps(r['baseline']),
                   json.dumps(r['evidence']), json.dumps(r['audit']), time.time(), r['id']))

    def open(self, data):
        required = {'key', 'title', 'worktree', 'scope', 'mode', 'acceptance', 'checks'}
        if not isinstance(data, dict) or required - data.keys() or data.keys() - required - {
            'parent', 'constraints', 'authorization_refs'
        }:
            raise StateError('invalid task contract fields')
        p = dict(data)
        p['key'] = ' '.join(text(p['key'], 160).split()).casefold()
        p['title'] = text(p['title'])
        p['acceptance'] = text(p['acceptance'])
        p['parent'] = text(p['parent'], 128) if p.get('parent') else ''
        worktree, db = location(text(p['worktree'], 4096))
        if db != location(self.root)[1] or str(worktree) != git(worktree, 'rev-parse', '--show-toplevel').decode().strip():
            raise StateError('worktree must be a root in the same Git project')
        p['worktree'] = str(worktree)
        p['scope'] = sorted(set(validate_scope(p['scope'])))
        if p['mode'] not in ('read', 'write'):
            raise StateError('mode must be read or write')
        for name in ('checks', 'constraints', 'authorization_refs'):
            values = p.get(name, [])
            if not isinstance(values, list) or len(values) > 20:
                raise StateError('bounded list required')
            p[name] = sorted(set(text(x, 600) for x in values))
        if p['mode'] == 'write' and not p['checks']:
            raise StateError('write tasks require declared verification cases')
        fp = fingerprint(worktree, p['scope'])
        key = digest([p['parent'], p['key']])
        with self.transaction() as c:
            old = c.execute('SELECT id,request FROM adhoc_tasks WHERE dedupe=?', (key,)).fetchone()
            if old:
                if json.loads(old['request']) != p:
                    raise StateError('same key has a different contract; restore it or use a distinct key')
                return {'id': old['id'], 'created': False, 'dispatch': False}
            task_id = 'AT-' + uuid.uuid4().hex[:12]
            c.execute('INSERT INTO adhoc_tasks VALUES(?,?,?,?,NULL,NULL,NULL,?,NULL,?,?)',
                      (task_id, key, json.dumps(p), 'ready', json.dumps(fp), '[]', time.time()))
            payload = dict(goal=p['title'], worktree=p['worktree'], scope=p['scope'],
                           constraints=p['constraints'], authorization_refs=p['authorization_refs'])
            c.execute('INSERT INTO continuations VALUES(?,?,?,?,?)',
                      (task_id, 0, json.dumps(payload), json.dumps(fp), time.time()))
        return {'id': task_id, 'created': True, 'dispatch': False}

    def list(self):
        if not self.db.exists():
            return []
        with self.connect() as c:
            return [dict(x) for x in c.execute('''SELECT id,state,session,handle,
                    json_extract(request,'$.key') AS key,json_extract(request,'$.parent') AS parent,
                    json_extract(request,'$.title') AS title FROM adhoc_tasks ORDER BY updated DESC''')]

    def restore(self, task_id):
        with self.connect() as c:
            r = self._row(c, task_id)
        p = r['request']
        r['drift'] = fingerprint(p['worktree'], p['scope']) != r['baseline']
        r['dispatch'] = False
        r['next'] = {'ready': 'reserve after checking worktree/in-flight', 'launching': 'check original call; do not re-dispatch unknowns',
                     'running': 'check original handle; keep waiting or resume the original worker', 'checking': 'check original check process; do not release unknowns',
                     'awaiting_evidence': 'run the claimed check and submit, or explicitly retry',
                     'reported': 'verify evidence and accept; do not re-dispatch', 'accepted': 'this slice is accepted; verify delivery authorization separately'}[r['state']]
        return r

    def reserve(self, task_id, session, external_running):
        session = text(session, 160)
        if type(external_running) is not int or external_running < 0:
            raise StateError('explicit nonnegative external running count required')
        with self.transaction() as c:
            r = self._row(c, task_id, states={'ready'})
            p = r['request']
            config = json.loads((Path(p['worktree']) / '.superagent/project.json').read_text())
            maximum = config.get('max_workers')
            if type(maximum) is not int or maximum < 1:
                raise StateError('invalid project worker budget')
            active = [self._row(c, x[0]) for x in c.execute("SELECT id FROM adhoc_tasks WHERE state NOT IN ('ready','accepted')")]
            if len(active) + external_running >= maximum:
                raise StateError('worker budget exhausted (external count must include unmanaged descendants)')
            for other in active:
                q = other['request']
                if p['worktree'] == q['worktree'] and 'write' in (p['mode'], q['mode']):
                    raise StateError('checkout has an unresolved read/write occupant')
            fp = fingerprint(p['worktree'], p['scope'])
            attempt = uuid.uuid4().hex
            self._save(c, r, 'reserved', state='launching', attempt=attempt, session=session,
                       handle=None, baseline=fp, evidence=None)
            c.execute('UPDATE continuations SET revision=revision+1,fingerprint=?,updated=? WHERE alias=?',
                      (json.dumps(fp), time.time(), task_id))
        return {'id': task_id, 'attempt': attempt, 'dispatch': True, 'session': session,
                'worktree': p['worktree'], 'request': p}

    def attach(self, task_id, attempt, session, handle):
        handle = text(handle, 240)
        with self.transaction() as c:
            r = self._row(c, task_id, attempt, {'launching', 'running'})
            if session != r['session'] or (r['handle'] and handle != r['handle']):
                raise StateError('session/handle mismatch')
            if c.execute('SELECT id FROM adhoc_tasks WHERE session=? AND handle=? AND id!=?',
                         (session, handle, task_id)).fetchone():
                raise StateError('handle belongs to another task')
            if r['state'] == 'launching':
                self._save(c, r, 'attached', state='running', handle=handle)
        return {'id': task_id, 'state': 'running', 'dispatch': False}

    def settle(self, task_id, attempt, data):
        if not isinstance(data, dict) or set(data) != {'all_exited', 'observer', 'reason', 'evidence'} or data['all_exited'] is not True:
            raise StateError('explicit all-descendants exit observation required')
        if not isinstance(data['evidence'], list) or not 1 <= len(data['evidence']) <= 10:
            raise StateError('exit evidence references required')
        proof = {'observer': text(data['observer'], 160), 'reason': text(data['reason']),
                 'references': [artifact(x) for x in data['evidence']], 'independently_proven': False}
        with self.transaction() as c:
            r = self._row(c, task_id, attempt, {'launching', 'running', 'checking'})
            r['audit'].append({'event': 'exit_observation', 'attempt': attempt, 'proof': proof})
            self._save(c, r, 'settled', state='awaiting_evidence')
        return {'state': 'awaiting_evidence', 'exit': 'controller_observed', 'dispatch': False}

    def retry(self, task_id, attempt):
        with self.transaction() as c:
            r = self._row(c, task_id, attempt, {'awaiting_evidence', 'reported'})
            self._save(c, r, 'retry_requested', state='ready', evidence=None)
        return {'id': task_id, 'state': 'ready', 'dispatch': False}

    def check_task(self, task_id, attempt, case, argv):
        with self.transaction() as c:
            r = self._row(c, task_id, attempt, {'awaiting_evidence', 'reported'})
            if case not in r['request']['checks']:
                raise StateError('case was not declared in the task contract')
            inputs = check_inputs(argv, r['request']['worktree'])
            self._save(c, r, 'check_started', state='checking', evidence=None)
        # An interrupted recorder remains checking; recovery never starts another check automatically.
        result = super().check(task_id, case, argv)
        with self.transaction() as c:
            r = self._row(c, task_id, attempt, {'checking'})
            after = check_inputs(argv, r['request']['worktree'])
            c.execute('INSERT INTO adhoc_checks VALUES(?,?,?,?)',
                      (task_id, attempt, result['id'], json.dumps({'before': inputs, 'after': after})))
            # Timeout does not prove descendant exit; require an explicit new exit observation.
            self._save(c, r, 'check_finished', state='checking' if result['exit_code'] == 124 else 'awaiting_evidence')
        return result

    def submit(self, task_id, attempt, data):
        if not isinstance(data, dict) or set(data) != {'summary', 'report', 'sources'} or not isinstance(data['sources'], list) or len(data['sources']) > 20:
            raise StateError('summary/report/sources required')
        files = [artifact(data['report'])] + [artifact(x) for x in data['sources']]
        summary = text(data['summary'])
        with self.transaction() as c:
            r = self._row(c, task_id, attempt, {'awaiting_evidence', 'reported'})
            p = r['request']; current = fingerprint(p['worktree'], p['scope'])
            if p['mode'] == 'read' and (not data['sources'] or current != r['baseline']):
                raise StateError('read result needs sources and unchanged scoped inputs')
            evidence = {'attempt': attempt, 'summary': summary, 'files': files, 'fingerprint': current}
            if p['mode'] == 'write':
                # Bind the real diff plus fingerprint of tracked/untracked scoped files.
                diff = git(p['worktree'], 'diff', '--no-ext-diff', '--binary', 'HEAD', '--', *p['scope'])
                folder = self.db.parent / 'diffs'; folder.mkdir(mode=0o700, exist_ok=True)
                path = folder / (uuid.uuid4().hex + '.diff')
                fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(fd, 'wb') as f: f.write(diff)
                evidence['diff'] = artifact(str(path.resolve()), self.db.parent)
            self._save(c, r, 'submitted', state='reported', evidence=evidence)
        return {'id': task_id, 'state': 'reported', 'accepted': False}

    def accept(self, task_id, attempt):
        with self.transaction() as c:
            r = self._row(c, task_id, attempt, {'reported'})
            p, e = r['request'], r['evidence']
            current = fingerprint(p['worktree'], p['scope'])
            if e['attempt'] != attempt or current != e['fingerprint']:
                raise StateError('source/rule drift or stale evidence')
            for f in e['files']: intact(f)
            if 'diff' in e: intact(e['diff'], self.db.parent)
            revision = c.execute('SELECT revision FROM continuations WHERE alias=?', (task_id,)).fetchone()[0]
            checks = []
            for case in p['checks']:
                row = c.execute('''SELECT x.payload,a.inputs FROM continuity_checks x JOIN adhoc_checks a ON a.run_id=x.id
                                   WHERE x.alias=? AND x.revision=? AND x.case_id=? AND a.task_id=? AND a.attempt=?
                                   ORDER BY x.created DESC LIMIT 1''', (task_id, revision, case, task_id, attempt)).fetchone()
                if row is None:
                    raise StateError('missing executor evidence for case: ' + case)
                check = json.loads(row[0]); intact({'path': str(Path(check['log']).resolve()), 'sha256': check['log_sha256']}, self.db.parent)
                inputs = json.loads(row['inputs'])
                if inputs['before'] != inputs['after'] or check_inputs(check['argv'], p['worktree']) != inputs['after']:
                    raise StateError('check executable/file inputs changed')
                if check['engineering'] != 'passed' or check['after'] != current or check['exit_code'] != 0:
                    raise StateError('latest check failed or no longer matches source')
                checks.append(check['id'])
            e.update(checks=checks, outcome='read_complete' if p['mode'] == 'read' else 'validated',
                     reviewed='unknown', approved='unknown', merged=False, runtime_verified=False)
            self._save(c, r, 'accepted', state='accepted', evidence=e)
        return {'id': task_id, 'state': 'accepted', **e}


def add_parser(sub):
    root = sub.add_parser('adhoc', help='bounded temporary tasks; no automatic model launch')
    commands = root.add_subparsers(dest='adhoc_command', required=True)
    for name in ('init', 'list'): commands.add_parser(name)
    p = commands.add_parser('open'); p.add_argument('--file', required=True)
    for name in ('restore', 'reserve', 'attach', 'settle', 'retry', 'check', 'submit', 'accept'):
        p = commands.add_parser(name); p.add_argument('--id', required=True)
        if name not in ('restore', 'reserve'): p.add_argument('--attempt', required=True)
        if name in ('reserve', 'attach'): p.add_argument('--session', required=True)
        if name == 'reserve': p.add_argument('--external-running', type=int, required=True)
        if name == 'attach': p.add_argument('--handle', required=True)
        if name in ('settle', 'submit'): p.add_argument('--file', required=True)
        if name == 'check':
            p.add_argument('--case', required=True); p.add_argument('argv', nargs=argparse.REMAINDER)


def run(args):
    a = Adhoc(args.root); op = args.adhoc_command
    if op == 'init': return a.init()
    if op == 'list': return {'tasks': a.list()}
    if op in ('open', 'settle', 'submit'):
        # Never interpret task text as a command, and do not read credential files.
        source = artifact(str(Path(args.file).resolve()))
        data = json.loads(Path(source['path']).read_text())
        if op == 'open': return a.open(data)
        return getattr(a, op)(args.id, args.attempt, data)
    if op == 'restore': return a.restore(args.id)
    if op == 'reserve': return a.reserve(args.id, args.session, args.external_running)
    if op == 'attach': return a.attach(args.id, args.attempt, args.session, args.handle)
    if op == 'check':
        argv = args.argv[1:] if args.argv[:1] == ['--'] else args.argv
        return a.check_task(args.id, args.attempt, args.case, argv)
    return getattr(a, op)(args.id, args.attempt)
