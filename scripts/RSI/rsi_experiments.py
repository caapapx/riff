"""Versioned, paired policy experiments; promotion is always a separate project action."""
import json
from datetime import datetime, timezone

from rsi_policy import choice, fields, identifiers, integer, label


TABLE = '''CREATE TABLE IF NOT EXISTS experiments (
 experiment TEXT NOT NULL, revision INTEGER NOT NULL, event TEXT NOT NULL,
 body TEXT NOT NULL, recorded TEXT NOT NULL, PRIMARY KEY(experiment,revision), UNIQUE(experiment,event))'''
ALLOWED = {None: ('proposed',), 'proposed': ('compared', 'concluded'),
           'compared': ('pilot', 'concluded'), 'pilot': ('concluded',), 'concluded': ()}


def advance(conn, event):
    keys = ('experiment', 'event', 'expected_revision', 'stage', 'baseline', 'candidate', 'refs', 'outcome')
    fields(event, keys, keys[:-1])
    name, eid = label(event['experiment']), label(event['event'])
    expected = integer(event['expected_revision'], 0, 2**31-1)
    stage = choice(event['stage'], ('proposed', 'compared', 'pilot', 'concluded'))
    if stage == 'concluded':
        choice(event.get('outcome'), ('adopt', 'reject', 'insufficient'))
    elif 'outcome' in event:
        raise ValueError('outcome belongs to a concluded experiment')
    refs = identifiers(event['refs'])
    if stage != 'proposed' and not refs:
        raise ValueError('stage needs prior evidence references')
    conn.execute('BEGIN IMMEDIATE')
    conn.execute(TABLE)
    body = json.dumps(event, sort_keys=True, ensure_ascii=False)
    prior = conn.execute('SELECT revision,body FROM experiments WHERE experiment=? AND event=?', (name,eid)).fetchone()
    if prior:
        if prior[1] != body:
            raise ValueError('experiment event conflicts with original')
        return {'experiment':name,'revision':prior[0],'duplicate':True}
    latest = conn.execute('SELECT revision,body FROM experiments WHERE experiment=? ORDER BY revision DESC LIMIT 1',(name,)).fetchone()
    old = json.loads(latest[1]) if latest else {}
    if expected != (latest[0] if latest else 0) or stage not in ALLOWED[old.get('stage')]:
        raise ValueError('stale revision or invalid experiment transition')
    runs = []
    for key in ('baseline', 'candidate'):
        run_id = label(event[key])
        if latest and run_id != old[key]:
            raise ValueError('cannot replace a frozen experiment pair')
        row = conn.execute('SELECT body FROM decisions WHERE id=?', (run_id,)).fetchone()
        if not row:
            raise ValueError('unknown paired run')
        runs.append(json.loads(row[0]))
    base, candidate = runs
    if base['input_digest'] != candidate['input_digest'] or base['bundle_sha256'] != candidate['bundle_sha256']:
        raise ValueError('pair needs identical input and engine build')
    changes = [key for key in base['policy'] if key != 'version' and base['policy'][key] != candidate['policy'][key]]
    if len(changes) != 1:
        raise ValueError('experiment requires one changed policy parameter')
    if stage == 'pilot' and not candidate['decision']['trial']:
        raise ValueError('candidate outside test pilot cohort')
    if event.get('outcome') == 'adopt':
        if old.get('stage') != 'pilot':
            raise ValueError('adoption requires a pilot')
        for run in runs:
            events = [json.loads(r[0]) for r in conn.execute('SELECT body FROM observations WHERE run=?', (run['id'],))]
            if not any(e['kind']=='validation' and e['status']=='completed' for e in events):
                raise ValueError('both runs need validation observations')
            if any(e.get('missed_severe') or e['status'] in ('failed','unknown','partial','pending') for e in events):
                raise ValueError('unresolved observations require adjudication in a new experiment')
    recorded = datetime.now(timezone.utc).isoformat()
    conn.execute('INSERT INTO experiments VALUES (?,?,?,?,?)',(name,expected+1,eid,body,recorded))
    return {'experiment':name,'stage':stage,'revision':expected+1,'duplicate':False}


def history(conn):
    if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='experiments'").fetchone() is None:
        return []
    return [{**json.loads(body), 'revision':revision, 'recorded':recorded}
            for revision, body, recorded in conn.execute('SELECT revision,body,recorded FROM experiments ORDER BY experiment,revision')]
