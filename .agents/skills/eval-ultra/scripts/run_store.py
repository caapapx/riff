"""Local, opt-in index of immutable run inputs and receipt references."""
from __future__ import annotations

import json
import os
import sqlite3
import tempfile
from contextlib import contextmanager
from pathlib import Path

from gate_inputs import sensitive


APPLICATION = 0x45554C54
SCHEMA = '''
CREATE TABLE runs (id TEXT PRIMARY KEY, root TEXT NOT NULL, contract TEXT NOT NULL, pack TEXT NOT NULL, policy TEXT NOT NULL);
CREATE TABLE attempts (run TEXT NOT NULL REFERENCES runs(id), case_id TEXT NOT NULL, attempt TEXT NOT NULL,
                       ref TEXT NOT NULL, PRIMARY KEY(run, case_id, attempt));
'''


def default_path():
    state = Path(os.environ.get('XDG_STATE_HOME') or Path.home() / '.local' / 'state')
    return state / 'eval-ultra' / 'runs.sqlite3'


def initialize(path):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(dir=path.parent, prefix='.eval-ultra-')
    os.close(fd)
    try:
        conn = sqlite3.connect(name)
        try:
            conn.executescript(f'PRAGMA application_id={APPLICATION}; PRAGMA user_version=1;\n' + SCHEMA)
        finally:
            conn.close()
        try:
            os.link(name, path)
        except FileExistsError:
            pass
    finally:
        os.unlink(name)


@contextmanager
def open_store(path, write):
    path = path.expanduser().absolute()
    if sensitive(path) or path.is_symlink():
        raise ValueError('invalid state database path')
    if not path.exists():
        if not write:
            raise ValueError('state database does not exist')
        try:
            initialize(path)
        except sqlite3.Error as exc:
            raise ValueError(f'cannot initialize run state: {exc}') from exc
    if not path.is_file():
        raise ValueError('state database must be a regular file')
    mode = 'rw' if write else 'ro'
    conn = None
    try:
        conn = sqlite3.connect(path.as_uri() + '?mode=' + mode, uri=True, timeout=10, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute('PRAGMA trusted_schema=OFF')
        if conn.execute('PRAGMA application_id').fetchone()[0] != APPLICATION or conn.execute('PRAGMA user_version').fetchone()[0] != 1:
            raise ValueError('not an eval-ultra v1 state database')
        conn.execute('PRAGMA foreign_keys=ON')
        conn.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
        yield conn
        conn.commit()
    except sqlite3.Error as exc:
        raise ValueError(f'cannot access run state: {exc}') from exc
    finally:
        if conn is not None:
            conn.close()


def previous(conn, run):
    row = conn.execute('SELECT root, contract, pack, policy FROM runs WHERE id=?', (run,)).fetchone()
    refs = [json.loads(r[0]) for r in conn.execute('SELECT ref FROM attempts WHERE run=? ORDER BY case_id, attempt', (run,))]
    return row, refs


def record(conn, run, root, contract, pack, policy, new_run, refs):
    if new_run:
        conn.execute('INSERT INTO runs VALUES (?,?,?,?,?)', (run, str(root), contract, pack, policy))
    conn.executemany('INSERT INTO attempts VALUES (?,?,?,?)',
                     [(run, r['case'], r['attempt'], json.dumps(r, sort_keys=True)) for r in refs])
