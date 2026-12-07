import hashlib
import json
import sqlite3
import subprocess
from contextlib import closing
from pathlib import Path


def preview(root, source=None):
    common = subprocess.check_output(
        ['git', '-C', str(root), 'rev-parse', '--path-format=absolute', '--git-common-dir'], text=True,
    ).strip()
    legacy = Path(common) / 'superagent' / 'state.sqlite3'
    docs = Path(source) if source else Path(root) / 'docs/bot'
    leads = []
    documents = {}
    for name in ('state.md', 'runs.jsonl'):
        path = docs / name
        if not path.is_file():
            continue
        check = hashlib.sha256()
        malformed = 0
        with path.open('rb') as stream:
            for number, line in enumerate(stream, 1):
                check.update(line)
                if name != 'runs.jsonl' or not line.strip():
                    continue
                try:
                    row = json.loads(line)
                    if not isinstance(row, dict):
                        raise ValueError('expected an object')
                except ValueError:
                    malformed += 1
                    continue
                leads.append({'source': name, 'line': number, 'status': 'unverified'})
        documents[name] = {'sha256': check.hexdigest(), 'malformed_rows': malformed}
    ledger_status = 'absent'
    if legacy.is_file():
        if any(legacy.with_name(legacy.name + suffix).exists() for suffix in ('-wal', '-shm', '-journal')):
            ledger_status = 'snapshot-required'
        else:
            ledger_status = 'unsupported'
            with closing(sqlite3.connect(legacy.as_uri() + '?mode=ro&immutable=1', uri=True)) as conn:
                tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
                if 'tasks' in tables:
                    ledger_status = 'read'
                    for task, status in conn.execute('SELECT id, state FROM tasks ORDER BY id'):
                        leads.append({'source': 'state.sqlite3', 'task': task, 'historical_status': status,
                                      'status': 'unverified'})
    return {'schema': 'rsi-legacy-preview/v1', 'ledger_status': ledger_status,
            'documents': documents, 'leads': leads, 'execution_authorized': False}
