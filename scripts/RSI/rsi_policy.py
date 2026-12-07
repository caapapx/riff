"""Portable, side-effect-free RSI routing. A recommendation conveys no authority."""
import hashlib
import json
import math
import re
from datetime import datetime


ENGINE = 'rsi-policy/1'
DEFAULT = {'version': 'baseline', 'pilot_percent': 0, 'max_seats': 3, 'max_latency_ms': 120000}
PHASES = ('explore', 'validate', 'operate', 'retire')
ACTIVITIES = ('implement', 'assess', 'diagnose', 'review', 'retro', 'commit', 'deploy')
BOUNDARIES = ('none', 'value', 'identity', 'visibility', 'irreversible', 'authority', 'unknown')
ROLES = ('implement', 'retrieve', 'analyze', 'counterexample', 'verify')
TIERS = ('fast', 'general', 'frontier')


def fingerprint(value):
    encoded = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)
    return hashlib.sha256(encoded.encode()).hexdigest()


def fields(value, allowed, required=()):
    if not isinstance(value, dict) or not set(required) <= value.keys() <= set(allowed):
        raise ValueError(f'expected object with required fields {sorted(required)} and allowed fields {sorted(allowed)}')


def choice(value, options):
    if value not in options:
        raise ValueError(f'expected one of {options}')
    return value


def label(value):
    if not isinstance(value, str) or not re.fullmatch(r'[\w][\w.:/@+-]{0,127}', value):
        raise ValueError('expected a short identifier')
    return value


def integer(value, low, high):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f'expected integer in [{low}, {high}]')
    return value


def flag(value):
    if type(value) is not bool:
        raise ValueError('expected boolean')
    return value


def identifiers(values):
    if not isinstance(values, list) or len(values) > 64:
        raise ValueError('expected bounded identifier list')
    result = [label(value) for value in values]
    if len(result) != len(set(result)):
        raise ValueError('duplicate identifiers')
    return result


def policy(raw):
    fields(raw, DEFAULT)
    result = {**DEFAULT, **raw}
    label(result['version'])
    integer(result['pilot_percent'], 0, 100)
    integer(result['max_seats'], 1, 8)
    integer(result['max_latency_ms'], 1, 3600000)
    return result


def validate_models(rows):
    if not isinstance(rows, list) or len(rows) > 128:
        raise ValueError('expected bounded model profile list')
    for row in rows:
        required = ('model', 'tier', 'role', 'effort', 'qualified', 'cost', 'latency_ms')
        fields(row, required, required)
        label(row['model'])
        choice(row['tier'], TIERS)
        choice(row['role'], ROLES)
        if row['effort'] is not None:
            label(row['effort'])
        flag(row['qualified'])
        if type(row['cost']) not in (int, float) or not math.isfinite(row['cost']) or row['cost'] < 0:
            raise ValueError('cost must be finite and nonnegative')
        integer(row['latency_ms'], 0, 3600000)


def instant(value):
    if not isinstance(value, str):
        raise ValueError('expected timestamp with timezone')
    result = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if result.utcoffset() is None:
        raise ValueError('timestamp requires timezone')
    return result


def window_matches(req, environment):
    window = req.get('window')
    if window is None:
        return False
    keys = ('project', 'module', 'environment', 'actions', 'candidate', 'ref', 'start', 'end', 'as_of', 'revoked')
    fields(window, keys, keys)
    for key in ('project', 'module', 'candidate', 'ref'):
        label(window[key])
    choice(window['environment'], ('test', 'production'))
    actions = identifiers(window['actions'])
    for action in actions:
        choice(action, ('commit', 'deploy'))
    start, end, at = (instant(window[k]) for k in ('start', 'end', 'as_of'))
    if end <= start:
        raise ValueError('window end must follow start')
    return (not flag(window['revoked']) and start <= at < end and window['environment'] == environment
            and req['activity'] in actions and all(window[k] == req[k] for k in ('project', 'module', 'candidate')))


def validate_request(req):
    required = ('project', 'module', 'candidate', 'phase', 'environment', 'activity', 'risk', 'boundary', 'project_review')
    optional = ('freeze', 'live_effect', 'external_unknown', 'conflict', 'independent_sources', 'skills', 'models', 'pinned_model', 'contract', 'skills_verified', 'host_seats', 'pilot_eligible', 'experiment', 'manual_roles', 'sync_review', 'window', 'outcome_state')
    fields(req, required + optional, required)
    for key in ('project', 'module', 'candidate', 'contract', 'pinned_model'):
        if key in req:
            label(req[key])
    choice(req['phase'], PHASES)
    choice(req['environment'], ('test', 'production'))
    choice(req['activity'], ACTIVITIES)
    choice(req['risk'], ('low', 'medium', 'high', 'unknown'))
    choice(req['boundary'], BOUNDARIES)
    choice(req['project_review'], ('self', 'independent', 'joint'))
    choice(req.get('experiment', 'observe'), ('observe', 'shadow', 'pilot'))
    choice(req.get('sync_review', 'none'), ('none', 'waivable', 'required'))
    choice(req.get('outcome_state', 'new'), ('new', 'unknown'))
    for key in ('freeze', 'live_effect', 'external_unknown', 'conflict', 'skills_verified', 'pilot_eligible'):
        if key in req:
            flag(req[key])
    integer(req.get('independent_sources', 1), 1, 8)
    integer(req.get('host_seats', 1), 1, 64)
    identifiers(req.get('skills', []))
    if 'manual_roles' in req:
        roles = req['manual_roles']
        if not isinstance(roles, list) or not 1 <= len(roles) <= 8:
            raise ValueError('manual_roles must contain 1–8 seats')
        for role in roles:
            choice(role, ROLES)
    validate_models(req.get('models', []))


def team(req):
    if 'manual_roles' in req:
        return 'manual', req['manual_roles']
    activity = req['activity']
    if activity == 'review':
        return 'independent-review', ['verify']
    if activity == 'retro':
        return 'paired-replay', ['analyze', 'counterexample', 'verify']
    if req.get('conflict'):
        return 'challenge', ['analyze', 'counterexample', 'verify']
    if req.get('independent_sources', 1) > 1:
        return 'parallel-evidence', ['retrieve', 'verify']
    role = 'analyze' if activity in ('assess', 'diagnose') else 'implement'
    return 'single', [role]


def select_model(req, role, limit):
    options = [m for m in req.get('models', []) if m['role'] == role and m['qualified'] and m['latency_ms'] <= limit]
    if 'pinned_model' in req:
        options = [m for m in options if m['model'] == req['pinned_model']]
    best = min(options, key=lambda m: (m['cost'], m['latency_ms'], m['model'], m['effort'] or ''), default=None)
    if best is None:
        return {'role': role, 'selection': 'unavailable' if req.get('models') or 'pinned_model' in req else 'host-default', 'model': None, 'effort': None}
    return {'role': role, 'selection': 'requested', 'model': best['model'], 'effort': best['effort'], 'tier': best['tier']}


def decide(req, raw_policy):
    validate_request(req)
    cfg = policy(raw_policy)
    environment = 'production' if req.get('live_effect') else req['environment']
    reasons = []
    activity = req['activity']
    if req.get('freeze') and activity in ('deploy', 'commit'):
        reasons.append('frozen')
    if req['phase'] == 'retire' and activity == 'deploy':
        reasons.append('retirement-plan-required')
    if req['phase'] == 'explore' and environment == 'production' and activity == 'deploy':
        reasons.append('exposure-decision-required')
    if req['boundary'] != 'none' or req['risk'] in ('unknown', 'high'):
        reasons.append('owner-decision')
    if req['project_review'] == 'joint' or req.get('sync_review') == 'required':
        reasons.append('project-human-review')
    matching_window = window_matches(req, environment)
    if activity in ('commit', 'deploy'):
        if not matching_window:
            reasons.append('scoped-grant-needed')
        reasons.append('verify-scoped-grant-at-execution')
        if req.get('outcome_state') == 'unknown':
            reasons.append('reconcile-before-retry')
    assessment = activity == 'assess' or req.get('external_unknown', False)
    provider = None
    if assessment:
        if req.get('skills_verified') and 'damn' in req.get('skills', []):
            provider = 'damn'
        else:
            reasons.append('assessment-provider-unavailable')
    mode, roles = team(req)
    capacity = min(cfg['max_seats'], req.get('host_seats', 1))
    if len(roles) > capacity:
        reasons.append('manual-seats-unavailable' if mode == 'manual' else 'insufficient-seat-capacity')
    seats = [select_model(req, role, cfg['max_latency_ms']) for role in roles[:capacity]]
    if any(s['selection'] == 'unavailable' for s in seats):
        reasons.append('model-profile-unavailable')
    cohort = int(fingerprint([req['project'], req['module'], req['candidate']])[:16], 16) % 100
    waivable = req.get('sync_review', 'none') == 'waivable'
    eligible = (waivable and req.get('pilot_eligible', False) and req.get('experiment') == 'pilot' and environment == 'test'
                and req['risk'] == 'medium' and req['phase'] in ('validate', 'operate') and not reasons and not req.get('freeze'))
    trial = bool(eligible and cohort < cfg['pilot_percent'])
    attention = 'follow-project'
    if waivable:
        attention = 'post-audit' if trial else 'before-action'
    return {'engine': ENGINE, 'environment': environment, 'review': req['project_review'], 'attention': attention, 'mode': mode,
            'requested_roles': roles, 'seats': seats, 'reported_window_matches': matching_window, 'provider': provider, 'external_research': req.get('external_unknown', False),
            'reasons': reasons, 'cohort': cohort, 'eligible': eligible, 'trial': trial,
            'human_required': attention == 'before-action' or any(r in ('owner-decision', 'project-human-review', 'exposure-decision-required', 'retirement-plan-required', 'scoped-grant-needed', 'frozen') for r in reasons),
            'execution_authorized': False}
