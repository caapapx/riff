"""Project inputs shared by the evidence gate and environment discovery."""
from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path


LEVELS = ('L0_static', 'L1_unit_contract', 'L2_plan_or_preview', 'L3_executed', 'L4_observable', 'L5_pass_k')
EFFECTS = ('none', 'probe_only', 'isolated_write', 'real_write')


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def file_digest(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def canonical(data) -> bytes:
    return json.dumps(data, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode()


def json_object(data: bytes) -> dict:
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError('duplicate JSON field: ' + key)
            result[key] = value
        return result

    def invalid_number(_):
        raise ValueError('non-finite JSON number')

    result = json.loads(data, object_pairs_hook=unique, parse_constant=invalid_number)
    if not isinstance(result, dict):
        raise ValueError('expected a JSON object')
    return result


def sensitive(path: Path) -> bool:
    protected = {'.git', '.svn', '.hg', '.ssh', '.aws', '.gnupg', '.kube', '.secrets', 'secrets', 'credentials',
                 '.netrc', '.npmrc', '.pypirc', 'id_rsa', 'id_ed25519', 'id_dsa', 'id_ecdsa'}
    for part in path.parts:
        name = part.lower()
        if (name in protected or name == '.env' or name.startswith(('.env.', 'credentials.', 'secrets.'))
                or name.endswith(('.env', '.key', '.pem', '.p12', '.pfx'))):
            return True
    return False


def project_file(root: Path, relative: str) -> Path:
    text(relative, 'project file')
    path = Path(relative)
    if path.is_absolute() or '..' in path.parts or sensitive(path):
        raise ValueError(f'protected or non-project path: {relative}')
    target = root / path
    if target.resolve() != target or not target.is_file():
        raise ValueError(f'expected a regular project file without symlinks: {relative}')
    return target


def text(value, field: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f'missing or invalid {field}')
    return value


def identifier(value, field: str) -> str:
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}', text(value, field)):
        raise ValueError(f'invalid {field} identifier')
    return value


def read_adapters(profile: Path) -> dict:
    return parse_adapters(profile.read_text(encoding='utf-8'))


def parse_adapters(contents: str) -> dict:
    """Read the flat strings in the adapter map emitted by discover_project.py."""
    adapters = {}
    if [line.split(' #', 1)[0].strip() for line in contents.splitlines() if line.startswith('schema:')] != ['schema: eval-ultra/v1']:
        raise ValueError('expected one eval-ultra/v1 profile schema')
    active = seen = False
    name = None
    for number, line in enumerate(contents.splitlines(), 1):
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        if not line[0].isspace():
            active = line.strip() == 'adapters:'
            if active and seen:
                raise ValueError('duplicate adapters section')
            seen |= active
            continue
        if not active:
            continue
        entry = re.fullmatch(r'  ([\w.-]+):\s*', line)
        if entry:
            name = entry[1]
            if name in adapters:
                raise ValueError(f'duplicate adapter: {name}')
            adapters[name] = {}
            continue
        pair = re.fullmatch(r'    ([a-z_]+):\s+(.+?)\s*', line)
        if name is None or not pair or pair[1] in adapters[name]:
            raise ValueError(f'unsupported or duplicate adapter field at profile line {number}')
        key, value = pair.groups()
        if value.startswith('"'):
            value = json.loads(value)
        elif value.startswith("'") and value.endswith("'"):
            value = value[1:-1].replace("''", "'")
        elif value[0] in "'&*!|>{[":
            raise ValueError(f'expected a flat adapter field at profile line {number}')
        else:
            value = value.split(' #', 1)[0].strip()
        adapters[name][key] = text(value, key)
    for name, item in adapters.items():
        for field in ('slot', 'command', 'cwd'):
            text(item.get(field), f'{name}.{field}')
        if item.get('claim_ceiling') not in LEVELS or item.get('side_effect') not in EFFECTS:
            raise ValueError(f'invalid claim_ceiling or side_effect for adapter {name}')
    return adapters
