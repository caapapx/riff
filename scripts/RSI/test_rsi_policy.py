import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from rsi_policy import decide


ROOT = Path(__file__).resolve().parents[2]
REQ = dict(project='demo', module='receipts', candidate='case-1', phase='validate', environment='test', activity='diagnose', risk='medium', boundary='none', project_review='independent', experiment='pilot', sync_review='waivable', pilot_eligible=True, host_seats=3, independent_sources=2)


class PolicyTests(unittest.TestCase):
    def test_same_cohort_and_review_floor(self):
        base = decide(REQ, {})
        trial = decide(REQ, {'pilot_percent': 100})
        self.assertEqual(base['cohort'], trial['cohort'])
        self.assertEqual(base['attention'], 'before-action')
        self.assertEqual(trial['attention'], 'post-audit')
        self.assertEqual(trial['review'], 'independent')
        self.assertFalse(trial['execution_authorized'])
        for overrides in ({'phase':'explore'}, {'phase':'retire'}, {'freeze':True}, {'live_effect':True}, {'environment':'production'}, {'project_review':'joint'}, {'boundary':'visibility'}, {'risk':'unknown'}, {'activity':'deploy'}, {'experiment':'shadow'}):
            with self.subTest(overrides=overrides):
                self.assertFalse(decide({**REQ, **overrides}, {'pilot_percent':100})['trial'])

    def test_authority_preview_and_seat_degradation(self):
        req = {**REQ, 'activity':'deploy', 'sync_review':'none'}
        window = dict(project=req['project'], module=req['module'], candidate=req['candidate'], environment='test', actions=['deploy'], ref='owner/notice', start='2026-11-01T12:00:00Z', end='2026-11-01T13:00:00Z', as_of='2026-11-01T12:30:00Z', revoked=False)
        self.assertTrue(decide(req,{})['human_required'])
        match = decide({**req,'window':window},{})
        self.assertTrue(match['reported_window_matches'])
        self.assertFalse(match['execution_authorized'])
        self.assertFalse(match['human_required'])
        for changed in ({'revoked':True},{'as_of':window['end']},{'environment':'production'},{'module':'different'}):
            self.assertTrue(decide({**req,'window':{**window,**changed}}, {})['human_required'])
        self.assertTrue(decide({**req,'window':window, 'freeze':True},{})['human_required'])
        self.assertIn('reconcile-before-retry',decide({**req,'window':window, 'outcome_state':'unknown'},{})['reasons'])
        self.assertFalse(decide({**REQ,'sync_review':'none'}, {'pilot_percent':100})['eligible'])
        short = decide({**REQ, 'activity':'retro','host_seats':1},{})
        self.assertIn('insufficient-seat-capacity',short['reasons'])
        self.assertEqual(len(short['requested_roles']),3)
        self.assertEqual(len(short['seats']),1)

    def test_models_and_assessment(self):
        profile = dict(model='local', role='retrieve', tier='general', qualified=True, effort=None, cost=4, latency_ms=200)
        decision = decide({**REQ, 'models':[profile, {**profile, 'model':'fast', 'cost':1, 'effort':'low'}], 'external_unknown':True}, {})
        self.assertEqual(decision['seats'][0]['model'], 'fast')
        self.assertEqual(decision['seats'][1]['selection'], 'unavailable')
        self.assertIn('assessment-provider-unavailable', decision['reasons'])
        present = decide({**REQ, 'activity':'assess', 'skills_verified':True, 'skills':['damn']}, {})
        self.assertEqual(present['provider'], 'damn')
        manual = decide({**REQ, 'host_seats':1, 'manual_roles':['retrieve','verify'], 'pinned_model':'not-exposed'}, {})
        self.assertIn('manual-seats-unavailable', manual['reasons'])
        self.assertIn('model-profile-unavailable', manual['reasons'])

    def test_invalid_inputs(self):
        for req, cfg in (({**REQ, 'live_effect':0}, {}), (REQ, {'max_seats':True}), (REQ, {'pilot_percent':101}), ({**REQ, 'extra':'no'}, {})):
            with self.assertRaises(ValueError):
                decide(req, cfg)

    def test_experiment_rejects_noncomparable_pairs_and_unresolved_observations(self):
        import sqlite3
        from rsi_experiments import advance
        from rsi_session import freeze
        base = freeze(REQ,{})
        candidate = freeze(REQ,{'pilot_percent':100})
        other = freeze({**REQ,'candidate':'other'},{'pilot_percent':100})
        two = freeze(REQ,{'max_seats':2,'pilot_percent':100})
        build = {**candidate,'id':'another-build','bundle_sha256':'different'}
        with sqlite3.connect(':memory:') as conn:
            conn.execute('CREATE TABLE decisions (id TEXT PRIMARY KEY,body TEXT)')
            conn.execute('CREATE TABLE observations (run TEXT,body TEXT)')
            for row in (base,candidate,other,two,build):
                conn.execute('INSERT INTO decisions VALUES (?,?)',(row['id'],json.dumps(row)))
            conn.commit()
            event = dict(experiment='fixed',event='start',expected_revision=0,stage='proposed',baseline=base['id'],candidate=candidate['id'],refs=['fixture'])
            for bad in (other,two,build):
                with self.assertRaises(ValueError), conn:
                    advance(conn,{**event,'candidate':bad['id']})
            for revision, stage in enumerate(('proposed','compared','pilot')):
                with conn:
                    advance(conn,{**event,'event':stage,'stage':stage,'expected_revision':revision})
            end = {**event,'event':'end','stage':'concluded','expected_revision':3,'outcome':'adopt'}
            with self.assertRaisesRegex(ValueError,'replace'), conn:
                advance(conn,{**end,'candidate':two['id']})
            for row in (base,candidate):
                conn.execute('INSERT INTO observations VALUES (?,?)',(row['id'],json.dumps({'kind':'validation','status':'completed'})))
            conn.commit()
            for status, missed in [('pending',False),('failed',False),('unknown',False),('partial',False),('completed',True)]:
                with self.subTest(status=status,missed=missed):
                    with conn:
                        conn.execute('INSERT INTO observations VALUES (?,?)',(candidate['id'],json.dumps(dict(kind='feedback',status=status,missed_severe=missed))))
                    with self.assertRaisesRegex(ValueError,'unresolved'),conn:
                        advance(conn,end)
                    with conn:
                        conn.execute('DELETE FROM observations WHERE rowid = (SELECT MAX(rowid) FROM observations)')

    def test_installed_entry_and_replay(self):
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp)
            subprocess.run(['git','init','-q',temp],check=True)
            cli = Path('scripts/RSI/RSI.py')
            subprocess.run([sys.executable,'-B',str(ROOT/cli),'install','--target',temp,'--apply'],check=True,stdout=subprocess.PIPE)
            def invoke(*args, payload=None, code=0):
                result = subprocess.run([sys.executable,'-B',str(cli),'session',*args],cwd=target,input=json.dumps(payload),text=True,capture_output=True)
                self.assertEqual(result.returncode,code,result.stderr)
                return json.loads(result.stdout) if not code else result.stderr
            version = invoke('version')['bundle_sha256']
            self.assertEqual(len(version),64)
            self.assertEqual(invoke('export')['runs'],[])
            self.assertFalse((target/'.git/rsi-observations.sqlite3').exists())
            frozen = invoke('decide','--input','-','--record',payload=REQ)
            self.assertEqual(frozen['id'],invoke('decide','--input','-','--record',payload=REQ)['id'])
            obs = dict(id='v1', actor='observer', kind='validation', status='completed', refs=['tests/receipt-1'], human_minutes=0)
            self.assertFalse(invoke('observe','--run',frozen['id'],'--input','-',payload=obs)['duplicate'])
            self.assertTrue(invoke('observe','--run',frozen['id'],'--input','-',payload=obs)['duplicate'])
            self.assertIn('different payload', invoke('observe','--run',frozen['id'],'--input','-',payload={**obs,'human_minutes':1},code=2))
            self.assertEqual(len(invoke('export')['runs'][0]['observations']),1)
            (target/'candidate.json').write_text('{"pilot_percent":100}')
            pairs = invoke('compare','--input','-','--candidate-policy','candidate.json',payload=REQ)
            self.assertEqual(pairs['baseline']['input_digest'],pairs['candidate']['input_digest'])
            self.assertIn('attention',pairs['changed'])
            candidate = invoke('decide','--input','-','--policy','candidate.json','--record',payload=REQ)
            event = dict(experiment='audit-trial', event='start', expected_revision=0, stage='proposed', baseline=frozen['id'], candidate=candidate['id'], refs=[])
            def transition(**update):
                return {**event, **update}
            self.assertEqual(invoke('experiment','--input','-',payload=event)['revision'],1)
            self.assertTrue(invoke('experiment','--input','-',payload=event)['duplicate'])
            self.assertIn('stale',invoke('experiment','--input','-',payload=transition(event='skip',expected_revision=1,stage='pilot',refs=['check']),code=2))
            for revision, stage in [(1,'compared'),(2,'pilot')]:
                self.assertEqual(invoke('experiment','--input','-',payload=transition(event=stage,expected_revision=revision,stage=stage,refs=['check']))['revision'],revision+1)
            adoption = transition(event='end',expected_revision=3,stage='concluded',refs=['case'],outcome='adopt')
            self.assertIn('validation',invoke('experiment','--input','-',payload=adoption,code=2))
            invoke('observe','--run',candidate['id'],'--input','-',payload=obs)
            invoke('experiment','--input','-',payload=adoption)
            self.assertEqual([s['stage'] for s in invoke('export')['experiments']],['proposed','compared','pilot','concluded'])
            self.assertFalse((target/'.git/superagent').exists())
