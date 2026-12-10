"""Bounded continuation and RSI observations; never an approval/lease authority."""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
import time
import uuid

from rsi_state import StateError

VERSION = 1
LAYERS = {"prompt", "skill", "tool", "hook_guard", "workflow_state", "validator"}


def digest(value):
    return hashlib.sha256(value if isinstance(value, bytes) else
                          json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def safe_text(value, limit=1200):
    text = str(value)
    text = re.sub(r"(?i)((?:bearer|basic)\s+)[\w.+/=\-]+", r"\1[redacted]", text)
    text = re.sub(r'''(?i)((?:[\w.-]*(?:api[_-]?key|password|passwd|token|secret|authorization|cookie))["']?\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}]+)''',
                  r"\1[redacted]", text)
    return text[:limit]


def git(root, *args):
    result = subprocess.run(["git", "-C", str(root), *args], capture_output=True, timeout=20)
    if result.returncode:
        raise StateError("git inspection failed: " + safe_text(result.stderr.decode(errors="replace"), 180))
    return result.stdout


def location(root):
    root = Path(root).resolve()
    common = Path(git(root, "rev-parse", "--path-format=absolute", "--git-common-dir").decode().strip())
    return root, common / "superagent" / "state.sqlite3"


def validate_scope(scope):
    if not isinstance(scope, list) or not scope:
        raise StateError("scope requires literal project-relative paths")
    for item in scope:
        if not isinstance(item,str):raise StateError('scope entries must be strings')
        p = Path(item)
        if not isinstance(item, str) or p.is_absolute() or ".." in p.parts or any(c in item for c in "*?[]"):
            raise StateError("invalid continuation scope")
        if any(part.startswith('.env') or part == '.git' for part in p.parts):
            raise StateError("private/config storage cannot be a continuation source")
    return scope


def fingerprint(root, scope):
    root = Path(root).resolve()
    validate_scope(scope)
    files = sorted(set(git(root, "ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", *scope).split(b"\0")) - {b""})
    values = []
    for raw in files:
        rel = os.fsdecode(raw)
        if any(p.startswith('.env') for p in Path(rel).parts):
            continue
        path = root / rel
        if path.is_symlink() or not path.resolve().is_relative_to(root):
            raise StateError("scope contains symlink/escaped source: " + rel)
        if path.exists() and path.stat().st_size > 8_000_000:
            raise StateError("scope source exceeds 8MB; narrow scope: " + rel)
        values.append((rel, digest(path.read_bytes()) if path.is_file() else "deleted"))
    rule_files = ["AGENTS.md", "PROJECT.md", ".agents/skills/rsi/SKILL.md",
                  ".agents/skills/rsi-review/SKILL.md", ".agents/skills/rsi-review/references/reviewer.md",
                  ".superagent/project.json"]
    rules = [(name, digest((root/name).read_bytes()) if (root/name).is_file() else None) for name in rule_files]
    return {"head": git(root, "rev-parse", "HEAD").decode().strip(),
            "source": digest(values), "rules": digest(rules), "file_count": len(values),
            "dirty": bool(git(root, "status", "--porcelain", "--", *scope).strip())}


class Continuity:
    def __init__(self, root):
        self.root, self.db = location(root)

    @contextmanager
    def connect(self, write=False):
        if not self.db.exists():
            raise StateError("continuity not initialized; run continuity init explicitly")
        conn = sqlite3.connect(str(self.db) if write else self.db.as_uri()+"?mode=ro", uri=not write, timeout=3)
        conn.row_factory = sqlite3.Row
        try:
            row = conn.execute("SELECT version FROM continuity_meta WHERE id=1").fetchone()
            if row is None or row[0] != VERSION:
                raise StateError("unsupported continuity extension version")
        except sqlite3.Error as exc:
            conn.close()
            raise StateError("continuity not initialized") from exc
        try:
            with conn:
                yield conn
        finally:
            conn.close()

    def init(self):
        self.db.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with sqlite3.connect(self.db, timeout=3) as c:
            exists = c.execute("SELECT name FROM sqlite_master WHERE name='continuity_meta'").fetchone()
            if exists:
                row = c.execute("SELECT version FROM continuity_meta WHERE id=1").fetchone()
                if row is None or row[0] != VERSION:
                    raise StateError("unsupported continuity extension version")
            c.executescript("""
            CREATE TABLE IF NOT EXISTS continuity_meta(id INTEGER PRIMARY KEY, version INTEGER NOT NULL);
            INSERT OR IGNORE INTO continuity_meta VALUES(1,1);
            CREATE TABLE IF NOT EXISTS continuations(
              alias TEXT PRIMARY KEY, revision INTEGER NOT NULL, payload TEXT NOT NULL,
              fingerprint TEXT NOT NULL, updated REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS continuity_events(
              alias TEXT NOT NULL, session TEXT NOT NULL, event_id TEXT NOT NULL,
              kind TEXT NOT NULL, payload TEXT NOT NULL, created REAL NOT NULL,
              PRIMARY KEY(alias,session,event_id));
            CREATE TABLE IF NOT EXISTS continuity_checks(
              id TEXT PRIMARY KEY, alias TEXT NOT NULL, revision INTEGER NOT NULL,
              case_id TEXT NOT NULL, cache_key TEXT NOT NULL, payload TEXT NOT NULL, created REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS continuity_rsi(
              alias TEXT NOT NULL, signature TEXT NOT NULL, state TEXT NOT NULL,
              trials INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL, updated REAL NOT NULL,
              PRIMARY KEY(alias,signature));
            CREATE TABLE IF NOT EXISTS continuity_sessions(
              session TEXT PRIMARY KEY, alias TEXT NOT NULL, updated REAL NOT NULL);
            """)
        os.chmod(self.db, 0o600)
        return {"extension_version": VERSION, "legacy_protocol_unchanged": True}

    def record(self, alias):
        with self.connect() as c:
            row = c.execute("SELECT * FROM continuations WHERE alias=?", (alias,)).fetchone()
        if row is None:
            raise StateError("unknown continuation: " + alias)
        return {**dict(row), "payload": json.loads(row["payload"]), "fingerprint": json.loads(row["fingerprint"])}

    def checkpoint(self, alias, data):
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", alias):
            raise StateError("invalid continuation id")
        allowed = {"goal", "worktree", "scope", "next_steps", "constraints", "authorization_refs",
                   "evidence_refs", "source_session", "source_pid"}
        if not isinstance(data, dict) or set(data)-allowed:
            raise StateError("unknown checkpoint fields")
        if not data.get("goal") or not data.get("worktree"):
            raise StateError("goal/worktree required")
        worktree, db = location(data["worktree"])
        if db != self.db:
            raise StateError("continuation worktree belongs to a different Git project")
        data = dict(data, worktree=str(worktree), scope=validate_scope(data.get("scope")))
        data["goal"] = safe_text(data["goal"], 1800)
        for key in ("next_steps", "constraints", "authorization_refs", "evidence_refs"):
            values = data.get(key, [])
            if not isinstance(values, list) or len(values)>20 or not all(isinstance(x,str) for x in values):
                raise StateError("bounded string list required: " + key)
            data[key] = [safe_text(x, 600) for x in values]
        data["source_session"] = safe_text(data.get("source_session", ""), 128)
        data["source_pid"] = int(data.get("source_pid") or 0)
        fp = fingerprint(worktree, data["scope"])
        with self.connect(True) as c:
            c.execute("BEGIN IMMEDIATE")
            row = c.execute("SELECT revision FROM continuations WHERE alias=?", (alias,)).fetchone()
            revision = row[0]+1 if row else 1
            c.execute("INSERT OR REPLACE INTO continuations VALUES(?,?,?,?,?)",
                      (alias, revision, json.dumps(data,ensure_ascii=False), json.dumps(fp), time.time()))
        return {"id": alias, "revision": revision, "fingerprint": fp}

    def restore(self, alias):
        row = self.record(alias)
        p = row["payload"]
        current = fingerprint(p["worktree"], p["scope"])
        with self.connect() as c:
            events = [dict(x) for x in c.execute("SELECT session,kind,payload FROM continuity_events WHERE alias=? ORDER BY created", (alias,))]
            rsi = [dict(x) for x in c.execute("SELECT signature,state,trials,payload FROM continuity_rsi WHERE alias=? AND state!='accepted'", (alias,))]
        agents = {}
        sessions = {}
        latest_summary = ""
        for e in events:
            item = json.loads(e["payload"])
            if e['kind'] in ('SessionStart','SessionEnd'):
                sessions[e['session']]='end_observed_exit_unconfirmed' if e['kind']=='SessionEnd' else 'started_exit_unconfirmed'
            if item.get("agent_id"):
                agents[(e["session"],item["agent_id"])] = "reported_stop" if e["kind"]=="SubagentStop" else "unknown"
            if item.get("summary"):
                latest_summary = item["summary"]
        owner = "unknown"
        if p["source_pid"]:
            try: os.kill(p["source_pid"], 0); owner = "process_present_check_identity"
            except ProcessLookupError: owner = "process_absent"
            except PermissionError: pass
        return {"id": alias,"revision":row["revision"],**p,"saved_fingerprint":row["fingerprint"],
                "current_fingerprint":current,"drift":current!=row["fingerprint"],"owner_observation":owner,
                "agent_observations":[{"session":s,"agent":a,"state":v} for (s,a),v in agents.items()],
                "session_observations":sessions,
                "last_summary_unverified":latest_summary,"rsi_candidates":rsi,
                "authority":"observation only; preserve current AGENTS, user authority and active leases"}

    def brief(self, alias):
        r = self.restore(alias)
        clipped = False
        def section(value, budget):
            nonlocal clipped
            text = '；'.join(value) if isinstance(value,list) else value
            if len(text)>budget:
                clipped=True
                return text[:budget]+'…[truncated; read the full record as needed]'
            return text
        # Safety/ownership and the full-read route precede long descriptive text.
        text = (f"RSI resume {alias} / revision {r['revision']}\n"
                f"Full record: continuity restore --id {alias} (when constraints are truncated, read it fully before any write/dispatch)\n"
                f"Worktree: {section(r['worktree'],300)}\n"
                f"Originating process: {r['owner_observation']}; source/rule drift={r['drift']}; agent observations={len(r['agent_observations'])}, plus session observations to reconcile\n"
                "Constraints: "+section(r['constraints'],850)+
                "\nAuthorization sources (no scope expansion): "+section(r['authorization_refs'],400)+
                "\nGoal: "+section(r['goal'],450)+"\nNext steps: "+section(r['next_steps'],450)+
                "\nEvidence index: "+section(r['evidence_refs'],400)+
                f"\nRSI pending={len(r['rsi_candidates'])}. Call continuity restore --id {alias} as needed for detailed state.\n"
                "Reconcile the old execution against current rules before continuing; do not re-dispatch unknowns, and do not pass unverified items. The controller dispatches bounded tasks with short read-only receipts; keep user replies to at most three sentences and keep advancing the authorized main line.")
        return ('Summary is truncated; the full record is the basis for boundary checks.\n' if clipped else '')+text

    def bind_session(self, alias, session):
        self.record(alias)
        if not session or len(session)>160:raise StateError('invalid session id')
        with self.connect(True) as c:
            c.execute('INSERT OR REPLACE INTO continuity_sessions VALUES(?,?,?)',(session,alias,time.time()))

    def session_alias(self, session):
        with self.connect() as c:
            row=c.execute('SELECT alias FROM continuity_sessions WHERE session=?',(session,)).fetchone()
        return row[0] if row else None

    def observe(self, alias, data):
        self.record(alias)
        kind = str(data.get("kind", ""))
        if kind not in {"SessionStart","UserPromptSubmit","PreCompact","Stop","SessionEnd",
                        "SubagentStart","SubagentStop","PostToolUseFailure","context_delivered"}:
            raise StateError("unknown event kind")
        session, eid = str(data.get("session_id", "")), str(data.get("event_id", ""))
        if not session or not eid or len(session)>160 or len(eid)>256:
            raise StateError("bounded session/event id required")
        payload = {k:safe_text(data[k],900 if k=="summary" else 400) for k in
                   ("agent_id","tool","failure","summary") if k in data}
        signature = digest([payload.get("tool"),payload.get("failure")]) if payload.get("failure") else None
        if signature: payload["signature"] = signature
        with self.connect(True) as c:
            c.execute("BEGIN IMMEDIATE")
            inserted = c.execute("INSERT OR IGNORE INTO continuity_events VALUES(?,?,?,?,?,?)",
                                 (alias,session,eid,kind,json.dumps(payload,ensure_ascii=False),time.time())).rowcount
            queued=False
            if inserted and signature:
                count = c.execute("SELECT count(*) FROM continuity_events WHERE alias=? AND kind='PostToolUseFailure' AND json_extract(payload,'$.signature')=?",(alias,signature)).fetchone()[0]
                if count>=2:
                    queued=bool(c.execute("INSERT OR IGNORE INTO continuity_rsi VALUES(?,?,?,0,?,?)",
                              (alias,signature,"queued",json.dumps({"failure":payload,"baseline_event":eid}),time.time())).rowcount)
        return {"inserted":bool(inserted),"signature":signature,"queued":queued}

    def context_once(self, alias, session, cycle='initial'):
        row = self.record(alias)
        return self.observe(alias,{"session_id":session,"event_id":"context:"+str(row["revision"])+':'+cycle,"kind":"context_delivered"})["inserted"]

    def check(self, alias, case, argv, level="local", force=False, reuse=False):
        row = self.record(alias); p=row["payload"]
        sensitive_flag=re.compile(r'(?i)^--?(?:password|passwd|secret|token|access-token|api-key|authorization|cookie)(?:=|$)')
        if not argv or any(safe_text(arg,10000)!=arg or sensitive_flag.search(arg) for arg in argv):
            raise StateError("check requires credential-free argv")
        before = fingerprint(p["worktree"],p["scope"])
        interpreter = subprocess.run([argv[0],"--version"],capture_output=True,text=True,timeout=15) if "python" in Path(argv[0]).name.lower() else None
        environment = {"recorder":sys.version.split()[0],"invoked":safe_text((interpreter.stdout or interpreter.stderr).strip(),200) if interpreter else "not_python",
                       "identity":digest(dict(os.environ))}
        inputs=[]
        for index,arg in enumerate(argv):
            if index==0:arg=shutil.which(arg) or arg
            path=Path(arg) if Path(arg).is_absolute() else Path(p['worktree'])/arg
            if any(part.startswith('.env') for part in path.parts):raise StateError('private input not allowed')
            try:
                resolved=path.resolve()
                if any(part.startswith('.env') or part in {'.ssh','.aws','.gnupg'} for part in resolved.parts):
                    raise StateError('resolved private input not allowed')
                if path.is_file():
                    if index and not resolved.is_relative_to(Path(p['worktree'])):
                        raise StateError('file input outside declared worktree; use an isolated local fixture')
                    inputs.append((str(resolved),digest(resolved.read_bytes())))
            except OSError:pass  # Inline -c arguments aren't necessarily paths.
        key=digest([before,argv,inputs,case,level,environment])
        with self.connect() as c:
            rows=c.execute("SELECT payload FROM continuity_checks WHERE alias=? AND cache_key=? ORDER BY created DESC",(alias,key)).fetchall()
        if reuse and not force and level=='local':
            for old in rows:
                item=json.loads(old[0]);log=Path(item["log"])
                if item["engineering"]=="passed" and log.is_file() and digest(log.read_bytes())==item["log_sha256"]:
                    return {**item,"reused":True}
        rid="run_"+uuid.uuid4().hex
        logs=self.db.parent/'continuity-logs';logs.mkdir(mode=0o700,exist_ok=True)
        log=logs/(rid+'.log');start=time.time()
        # Capture only this explicitly invoked check, not the process environment.
        try:
            result=subprocess.run(argv,cwd=p["worktree"],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=900)
            output,exit_code=result.stdout,result.returncode
        except subprocess.TimeoutExpired as exc:
            output,exit_code=(exc.stdout or b'')+b'\ncheck timed out',124
        except OSError as exc:
            output,exit_code=str(exc).encode(),127
        content=safe_text(output.decode(errors='replace'),8_000_000)
        fd=os.open(log,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
        with os.fdopen(fd,'w') as f:f.write(content)
        after=fingerprint(p["worktree"],p["scope"])
        item={"id":rid,"alias":alias,"revision":row["revision"],"case":case,"argv":argv,"cwd":p["worktree"],
              "environment":environment,"before":before,"after":after,"exit_code":exit_code,
              "started_at":start,"ended_at":time.time(),"log":str(log),"log_sha256":digest(log.read_bytes()),
              "level":level,"engineering":"passed" if exit_code==0 and before==after else "failed",
              "business":"unknown","reused":False}
        with self.connect(True) as c:c.execute("INSERT INTO continuity_checks VALUES(?,?,?,?,?,?,?)",
              (rid,alias,row["revision"],case,key,json.dumps(item,ensure_ascii=False),time.time()))
        if item['engineering']!='passed':
            self.observe(alias,{"kind":"PostToolUseFailure","session_id":"check-runner","event_id":rid,
                                "tool":case,"failure":"check failed: "+str(exit_code)})
        return item

    def rsi_begin(self,alias,signature,layer,hypothesis):
        if layer not in LAYERS or not hypothesis.strip():raise StateError("layer and hypothesis required")
        with self.connect(True) as c:
            c.execute('BEGIN IMMEDIATE')
            row=c.execute('SELECT * FROM continuity_rsi WHERE alias=? AND signature=?',(alias,signature)).fetchone()
            if row is None or row['state'] not in ('queued','rejected') or row['trials']>=2:
                raise StateError('RSI not queued or trial budget exhausted')
            p=json.loads(row['payload'])
            count=c.execute("SELECT count(*) FROM continuity_events WHERE alias=? AND json_extract(payload,'$.signature')=?",(alias,signature)).fetchone()[0]
            if row['state']=='rejected' and count<=p.get('event_count',0):raise StateError('new failure evidence required for another trial')
            p.update(layer=layer,hypothesis=safe_text(hypothesis),trial_started=time.time(),event_count=count)
            c.execute('UPDATE continuity_rsi SET state=?,trials=trials+1,payload=?,updated=? WHERE alias=? AND signature=?',
                      ('experiment',json.dumps(p),time.time(),alias,signature))
        return {"state":"experiment","trial":row['trials']+1,"activation":"requires normal review/authorization"}

    def rsi_finish(self,alias,signature,baseline,candidate,neighbor):
        with self.connect(True) as c:
            c.execute('BEGIN IMMEDIATE')
            row=c.execute('SELECT * FROM continuity_rsi WHERE alias=? AND signature=?',(alias,signature)).fetchone()
            if row is None or row['state']!='experiment':raise StateError('no active RSI experiment')
            runs=[]
            for rid in [baseline,candidate,neighbor]:
                r=c.execute('SELECT payload FROM continuity_checks WHERE alias=? AND id=?',(alias,rid)).fetchone()
                if not r:raise StateError('missing runner evidence')
                item=json.loads(r[0]);log=Path(item['log'])
                if not log.is_file() or digest(log.read_bytes())!=item['log_sha256']:raise StateError('evidence log mismatch')
                runs.append(item)
            b,a,n=runs
            payload=json.loads(row['payload'])
            ok=(len({baseline,candidate,neighbor})==3 and b['engineering']=='failed' and a['engineering']==n['engineering']=='passed'
                and b['case']==a['case'] and b['argv']==a['argv'] and b['environment']==a['environment']
                and n['case']!=a['case'] and a['after']==n['after'] and b['ended_at']<=a['started_at']
                and a['started_at']>=payload['trial_started']
                and payload['failure'].get('tool')==b['case'])
            payload['comparison']={'baseline':baseline,'candidate':candidate,'neighbor':neighbor}
            state='accepted' if ok else 'rejected'
            c.execute('UPDATE continuity_rsi SET state=?,payload=?,updated=? WHERE alias=? AND signature=?',
                      (state,json.dumps(payload),time.time(),alias,signature))
        return {"state":state,"experimental_only":True,"rule_activation":"normal review and user authorization"}


def add_parser(sub):
    p=sub.add_parser('continuity',help='short continuation, observed events and bounded RSI')
    s=p.add_subparsers(dest='continuity_command',required=True)
    s.add_parser('init')
    for name in ['checkpoint','observe']:
        q=s.add_parser(name);q.add_argument('--id',required=True);q.add_argument('--file',required=True)
    q=s.add_parser('restore');q.add_argument('--id',required=True);q.add_argument('--brief',action='store_true')
    q=s.add_parser('check');q.add_argument('--id',required=True);q.add_argument('--case',required=True)
    q.add_argument('--level',choices=['local','live'],default='local');q.add_argument('--force',action='store_true');q.add_argument('--reuse',action='store_true',help='local only: caller declares scope+argv files cover all relevant inputs');q.add_argument('argv',nargs=argparse.REMAINDER)
    q=s.add_parser('rsi-begin');q.add_argument('--id',required=True);q.add_argument('--signature',required=True)
    q.add_argument('--layer',choices=sorted(LAYERS),required=True);q.add_argument('--hypothesis',required=True)
    q=s.add_parser('rsi-finish');q.add_argument('--id',required=True);q.add_argument('--signature',required=True)
    for field in ['baseline','candidate','neighbor']:q.add_argument('--'+field,required=True)


def run(args):
    c=Continuity(args.root);cmd=args.continuity_command
    if cmd=='init':return c.init()
    if cmd in ('checkpoint','observe'):
        data=json.loads(Path(args.file).read_text());return getattr(c,cmd)(args.id,data)
    if cmd=='restore':return {"brief":c.brief(args.id)} if args.brief else c.restore(args.id)
    if cmd=='check':return c.check(args.id,args.case,args.argv[1:] if args.argv[:1]==['--'] else args.argv,args.level,args.force,args.reuse)
    if cmd=='rsi-begin':return c.rsi_begin(args.id,args.signature,args.layer,args.hypothesis)
    return c.rsi_finish(args.id,args.signature,args.baseline,args.candidate,args.neighbor)
