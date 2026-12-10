"""Judge frozen case endpoints against locally retained producer evidence."""
from __future__ import annotations

import re
from pathlib import Path
from xml.etree.ElementTree import ParseError

from gate_inputs import LEVELS, canonical, file_digest, identifier, json_object, parse_adapters, project_file, sha, text
from summarize_run import count_verdict, parse_artifact


ID_FIELDS = ('policy', 'subject', 'case', 'attempt', 'adapter', 'scope', 'exit_code')
WRITE = {'isolated_write', 'real_write'}
SCALARS = (str, int, bool, float)


def field_map(value, field, required=()):
    if not isinstance(value, dict) or not value or not all(type(v) in SCALARS for v in value.values()):
        raise ValueError(f'{field} needs named scalar values')
    for key in required:
        text(value.get(key), f'{field}.{key}')
    return value


def frozen_policy(root, contract_path, pack_dir):
    contract = json_object(project_file(root, contract_path).read_bytes())
    if contract.get('schema') != 'eval-ultra-contract/v1':
        raise ValueError('unsupported contract schema')
    if not re.fullmatch(r'(?:[a-f0-9]{40}|[a-f0-9]{64})', text(contract.get('subject'), 'subject fingerprint')):
        raise ValueError('subject must be the complete commit or artifact digest')
    evaluator = project_file(root, contract.get('evaluator'))
    profile = project_file(root, str(Path(pack_dir) / 'eval.profile.yaml')).read_bytes()
    adapters = parse_adapters(profile.decode('utf-8'))
    if not adapters:
        raise ValueError('no adapters in the selected profile')
    shadows = contract.get('shadow_adapters', [])
    if not isinstance(shadows, list) or any(not isinstance(n, str) or n not in adapters or adapters[n]['side_effect'] in WRITE for n in shadows):
        raise ValueError('shadow_adapters must name configured read-only or offline observers')
    for name, adapter in adapters.items():
        adapter['shadow'] = name in shadows
    cases = contract.get('cases')
    if not isinstance(cases, list) or not cases:
        raise ValueError('contract requires at least one case')
    by_id, sources = {}, {}
    for case in cases:
        if not isinstance(case, dict):
            raise ValueError('expected a case object')
        key = identifier(case.get('id'), 'case')
        if key in by_id or case.get('required_claim') not in LEVELS:
            raise ValueError(f'duplicate case or invalid required_claim: {key}')
        text(case.get('endpoint'), 'endpoint')
        field_map(case.get('scope'), 'scope', ('env', 'entry'))
        field_map(case.get('expect'), 'expect')
        source = text(case.get('source'), 'case source').partition('#')[0]
        if source not in sources:
            sources[source] = sha(project_file(root, source).read_bytes())
        by_id[key] = case
    scripts = Path(__file__).resolve().parent
    judge = {name: sha((scripts / name).read_bytes()) for name in ('eval-ultra', 'evidence_gate.py', 'gate_inputs.py', 'summarize_run.py', 'run_store.py')}
    policy = sha(canonical({'contract': contract, 'profile': sha(profile), 'sources': sources,
                            'evaluator': sha(evaluator.read_bytes()), 'judge': judge}))
    return contract, by_id, adapters, policy


def receipt_ref(root, path, policy, subject, cases, adapters):
    data = project_file(root, path).read_bytes()
    item = json_object(data)
    if item.get('schema') != 'eval-ultra-receipt/v1' or item.get('policy') != policy:
        raise ValueError('receipt schema or frozen policy mismatch: ' + path)
    if item.get('subject') != subject:
        raise ValueError('receipt candidate differs from the frozen subject')
    key, attempt = identifier(item.get('case'), 'case'), identifier(item.get('attempt'), 'attempt')
    adapter = identifier(item.get('adapter'), 'adapter')
    if key not in cases or adapter not in adapters:
        raise ValueError('unknown case or adapter: ' + path)
    field_map(item.get('scope'), 'receipt scope', ('env', 'entry'))
    effect = adapters[adapter]['side_effect']
    if 'side_effect' in item and item['side_effect'] != effect:
        raise ValueError('receipt side_effect conflicts with the adapter')
    if type(item.get('exit_code')) is not int or item.get('format') not in ('runner', 'observation'):
        raise ValueError('receipt requires producer exit_code and a supported format')
    artifact = item.get('artifact')
    if not isinstance(artifact, dict) or not re.fullmatch('[0-9a-f]{64}', text(artifact.get('sha256'), 'artifact sha256')):
        raise ValueError('receipt requires an artifact SHA-256')
    text(artifact.get('path'), 'artifact path')
    if effect in WRITE or 'reconciles' in item:
        identifier(item.get('operation'), 'operation')
    if effect in WRITE and item.get('outcome') not in ('confirmed', 'unknown'):
        raise ValueError('writes require a confirmed or unknown outcome')
    if effect not in WRITE and 'outcome' in item:
        raise ValueError('write outcome cannot be assigned to a read-only adapter')
    if effect == 'real_write':
        text(item.get('authorization'), 'real-write authorization reference')
        text(item.get('idempotency_key'), 'real-write idempotency key')
    if 'reconciles' in item:
        identifier(item['reconciles'], 'reconciled attempt')
        if effect != 'probe_only':
            raise ValueError('reconciliation requires a read-only adapter')
    return {'case': key, 'attempt': attempt, 'adapter': adapter, 'path': path, 'sha256': sha(data),
            'scope_sha256': sha(canonical(item['scope'])), 'operation': item.get('operation'), 'side_effect': effect}


def producer_record(root, ref, receipt, schema):
    if not isinstance(ref, dict):
        raise ValueError('missing producer reference')
    data = project_file(root, ref.get('path')).read_bytes()
    if sha(data) != ref.get('sha256'):
        raise ValueError('producer artifact bytes changed')
    result = json_object(data)
    verify_identity(result, receipt, schema)
    return result


def verify_identity(result, receipt, schema):
    if result.get('schema') != schema or any(canonical(result.get(k)) != canonical(receipt[k]) for k in ID_FIELDS):
        raise ValueError('observer identity does not match receipt')


def witnesses(root, observed):
    refs = observed.get('witnesses', {})
    if not isinstance(refs, dict):
        raise ValueError('expected named witness references')
    checked = {}
    for name, ref in refs.items():
        if not isinstance(ref, dict):
            raise ValueError(f'invalid {name} witness reference')
        path = project_file(root, ref.get('path'))
        if path.stat().st_size == 0 or file_digest(path) != ref.get('sha256'):
            raise ValueError(f'missing or changed {name} witness: {path.name}')
        checked[name] = {'path': ref['path'], 'sha256': ref['sha256']}
    return checked


def observation_level(facts, scope, refs):
    boundary = facts.get('boundary')
    if boundary == 'in_process' and facts.get('unit_checked') is True:
        return 1
    if boundary in ('live', 'isolated_twin'):
        if facts.get('persisted') is True and {'execution', 'readback'} <= refs.keys():
            surface = facts.get('surface')
            actual_surface = surface in ('web', 'mobile', 'im') and surface == scope.get('surface', scope['entry'])
            driven = all(facts.get(key) is True for key in ('surface_driven', 'rendered', 'reload_persisted'))
            surface_evidence = {'surface', 'reload', 'diagnostics'} <= refs.keys()
            if boundary == 'live' and actual_surface and driven and surface_evidence and exact(facts.get('diagnostic_errors'), 0):
                return 4
            return 3
        if facts.get('preview_observed') is True and 'preview' in refs:
            return 2
    return 0 if facts.get('static_checked') is True else -1


def exact(actual, expected):
    return type(actual) is type(expected) and actual == expected


def inspect_attempt(root, ref, case, adapter, policy):
    row = dict(ref, status='UNVERIFIED', reason='', achieved=None, witness_ceiling=None)
    effect = ref['side_effect']
    if effect in WRITE:
        row['pending_operation'] = ref['operation']
    try:
        receipt = project_file(root, ref['path']).read_bytes()
        if sha(receipt) != ref['sha256']:
            raise ValueError('receipt bytes changed')
        item = json_object(receipt)
        if item['policy'] != policy:
            raise ValueError('frozen policy mismatch')
        row['producer_exit'] = item['exit_code']
        source = item['artifact']
        path = project_file(root, source['path'])
        data = path.read_bytes()
        if sha(data) != source['sha256']:
            raise ValueError('artifact bytes changed')
        row['artifact'] = source
        if item['format'] == 'observation':
            observed = json_object(data)
            verify_identity(observed, item, 'eval-ultra-observation/v1')
            facts = observed.get('facts')
            if not isinstance(facts, dict):
                raise ValueError('missing observer facts')
            for field in ('operation', 'outcome', 'reconciles'):
                if observed.get(field) != item.get(field):
                    raise ValueError(f'observer {field} differs from receipt')
            row['witnesses'] = witnesses(root, observed)
            level = observation_level(facts, item['scope'], row['witnesses'])
        else:
            facts = parse_artifact(data, path.suffix)['counts']
            level = 1
        if canonical(item['scope']) != canonical(case['scope']):
            return dict(row, status='OUT_OF_SCOPE', reason='receipt scope differs from the requested case')
        if item['exit_code'] != 0:
            status = 'UNVERIFIED' if effect in WRITE and item['outcome'] == 'unknown' else 'FAILED'
            return dict(row, status=status, reason=f"producer exited {item['exit_code']}")
        if item['format'] == 'runner':
            result = count_verdict(facts, item['exit_code'])
            if result != 'PASS_AT_CLAIM':
                return dict(row, status='FAILED' if result == 'FAIL' else 'UNVERIFIED', reason=result)
        if effect == 'probe_only':
            if item['format'] == 'runner':
                counter = producer_record(root, item.get('counter'), item, 'eval-ultra-counter/v1')
                before, after = counter.get('before'), counter.get('after')
                if any(type(v) is not int or v < 0 for v in (before, after)):
                    raise ValueError('invalid write counter readings')
                facts['write_delta'] = after - before
                row['counter'] = item['counter']
            if type(facts.get('write_delta')) is not int:
                raise ValueError('missing zero-write readback')
            if facts['write_delta'] != 0:
                return dict(row, status='FAILED', reason='write counter changed during a read-only probe')
        level = min(level, LEVELS.index(adapter['claim_ceiling']))
        if effect in WRITE:
            if item['outcome'] == 'unknown' or facts.get('observed_operation') != item['operation'] or level < 3:
                raise ValueError('operation needs independent readback')
            if effect == 'isolated_write' and facts.get('isolated') is not True:
                raise ValueError('missing isolation witness')
            row.pop('pending_operation')
        if effect == 'none':
            level = min(level, 1)
        if level >= 0:
            row['witness_ceiling'] = LEVELS[level]
        if 'reconciles' in item:
            outcome = facts.get('reconciled_outcome')
            if level < 3 or facts.get('reconciled_operation') != item['operation'] or outcome not in ('applied', 'not_applied'):
                raise ValueError('missing readback of the original operation outcome')
            row['reconciles'] = item['reconciles']
            if outcome == 'not_applied':
                return dict(row, status='FAILED', reason='readback confirms the operation did not take effect')
        missing = [k for k in case['expect'] if k not in facts]
        different = [k for k, v in case['expect'].items() if k in facts and not exact(facts[k], v)]
        if different:
            return dict(row, status='FAILED', reason='observed mismatch: ' + ', '.join(different))
        if missing or level < 0:
            return dict(row, reason='missing observations: ' + ', '.join(missing or ['level witness']))
        met = level >= LEVELS.index(case['required_claim'])
        return dict(row, achieved=LEVELS[level], status='MET' if met else 'PARTIAL',
                    reason='endpoint witnessed' if met else 'required claim exceeds the witnessed level')
    except (ValueError, OSError, KeyError, TypeError, AttributeError, ParseError) as exc:
        return dict(row, reason=str(exc))


def recommend(case, status, adapters, pending):
    rank = LEVELS.index(case['required_claim'])
    if pending:
        return {'method': 'reconcile_read_only', 'operations': sorted(pending),
                'adapters': [n for n, a in adapters.items() if a['side_effect'] == 'probe_only' and LEVELS.index(a['claim_ceiling']) >= 3],
                'why': 'Read back each original operation ID. Record the matching attempt and object before continuing.'}
    if status == 'MET':
        return {'method': 'complete', 'adapters': [], 'why': 'The requested endpoint has matching evidence.'}
    if status == 'FAILED':
        return {'method': 'W1_triage', 'adapters': [], 'why': 'Inspect the failed attempt and its original scope before a new candidate.'}
    methods = [('static_check', 'Collect static output.'), ('unit_contract', 'Run the isolated contract.'),
               ('live_preview', 'Observe the preview through the declared entry.'),
               ('state_readback', 'Read the persisted state for the same object and actor.'),
               ('surface_replay', 'Exercise the target surface as the specified actor and check diagnostics and reload.'),
               ('W4_reliability', 'Use W4 clean independent trials and the frozen reliability budget.')]
    method, why = methods[rank]
    target = case['scope'].get('surface', case['scope']['entry'])
    surface_slots = {'web': ('playwright-web', 'e2e-agentic'), 'mobile': ('e2e-agentic',), 'im': ('im-channel',)}
    effects = {0: ('none',), 1: ('none',), 2: ('probe_only',)}.get(rank, ('probe_only', 'isolated_write'))
    names = []
    for name, adapter in adapters.items():
        if LEVELS.index(adapter['claim_ceiling']) < min(rank, 4) or adapter['side_effect'] not in effects:
            continue
        if rank >= 4:
            matches = adapter['slot'] in surface_slots.get(target, ())
            if 'surface' in adapter:
                matches = adapter['surface'] == target
            if not matches:
                continue
        names.append(name)
    if not names:
        why += ' No configured adapter covers this level. Locate a suitable observer.'
    return {'method': method, 'adapters': names, 'why': why}


def evaluate(root, cases, adapters, policy, refs):
    grouped = {key: [] for key in cases}
    for ref in refs:
        key = ref['case']
        grouped[key].append(inspect_attempt(root, ref, cases[key], adapters[ref['adapter']], policy))
    results = []
    eligible = {name: a for name, a in adapters.items() if not a['shadow']}
    for key, case in cases.items():
        evidence = grouped[key]
        rows = [r for r in evidence if not adapters[r['adapter']]['shadow']]
        writes = {(r['attempt'], r['operation'], r['scope_sha256']) for r in rows if r['side_effect'] in WRITE}
        reconciled = set()
        for row in rows:
            if 'reconciles' in row:
                original = row['reconciles'], row['operation'], row['scope_sha256']
                if original in writes:
                    reconciled.add(original)
                else:
                    row.update(status='UNVERIFIED', achieved=None, reason='matching original write attempt missing')
        outstanding = [r for r in rows if (r['attempt'], r['operation'], r['scope_sha256']) not in reconciled]
        pending = {r['pending_operation'] for r in outstanding if 'pending_operation' in r}
        levels = [LEVELS.index(r['achieved']) for r in rows if r['achieved']]
        statuses = {r['status'] for r in rows}
        unresolved = any(r['status'] == 'UNVERIFIED' for r in outstanding)
        if pending:
            status = 'UNKNOWN_EFFECT'
        elif 'FAILED' in statuses:
            status = 'FAILED'
        elif unresolved:
            status = 'UNVERIFIED'
        elif 'MET' in statuses:
            status = 'MET'
        elif rows:
            status = 'PARTIAL' if levels else 'UNVERIFIED'
        else:
            status = 'MISSING'
        results.append({'case': key, 'endpoint': case['endpoint'], 'source': case['source'], 'scope': case['scope'],
                        'required': case['required_claim'], 'achieved': LEVELS[max(levels)] if levels else None,
                        'status': status, 'attempts': len(evidence),
                        'evidence': [dict(r, shadow=adapters[r['adapter']]['shadow']) for r in evidence],
                        'next': recommend(case, status, eligible, pending)})
    return results
