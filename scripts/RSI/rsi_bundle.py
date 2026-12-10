import hashlib
import json
import os
import shutil
import subprocess
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
SKILLS = ('rsi', 'rsi-assess', 'rsi-dispatch', 'rsi-eval', 'rsi-handover', 'rsi-merge-int',
          'rsi-next', 'rsi-retro', 'rsi-review', 'rsi-review-sha', 'rsi-tick', 'rsi-weigh',
          'damn', 'eval-ultra', 'agentic-ui', 'grilling')
COMPANION_SKILLS = ('damn', 'eval-ultra', 'agentic-ui', 'grilling')
CLAUDE_COMMAND_NAMES = {
    'grilling': 'grill-me',
}
FILES = tuple(json.loads((ROOT / 'integration/release-files.json').read_text(encoding='utf-8')))
PROJECTION = (
    *(f'.agents/skills/{name}/SKILL.md' for name in SKILLS if name not in COMPANION_SKILLS),
    '.agents/skills/rsi/references/policy.md',
    '.agents/skills/rsi-review/references/reviewer.md',
    *(path for path in FILES if any(path.startswith(f'.agents/skills/{name}/') for name in COMPANION_SKILLS)),
    *(f'.claude/commands/{CLAUDE_COMMAND_NAMES.get(name, name)}.md' for name in SKILLS),
    '.agents/agents/rsi-reviewer.md',
    '.claude/agents/rsi-reviewer.md',
    '.codex/agents/rsi-reviewer.toml',
)
LOCK = '.rsi/lock.json'
LAUNCHER = 'scripts/RSI/RSI.py'
STUB = (b"#!/usr/bin/env bash\nprintf '%s\\n' 'Superagent/bot lane retired. See docs/RSI/README.md. "
        b"For historical leads use rsi legacy preview.' >&2\nexit 2\n")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def lock():
    files = {name: digest((ROOT / name).read_bytes()) for name in FILES}
    bundle = json.dumps(files, sort_keys=True, separators=(',', ':')).encode()
    return {'package': 'rsi', 'receipt_schema': 'rsi-replay/v1',
            'bundle_sha256': digest(bundle), 'files': files}


def project_root(path):
    path = Path(path).resolve(strict=True)
    found = subprocess.check_output(['git', '-C', str(path), 'rev-parse', '--show-toplevel'], text=True)
    return Path(found.strip()).resolve()


def destination(root, name):
    path = root / name
    if path.resolve() != path or (path.exists() and not path.is_file()):
        raise ValueError(f'unsafe destination: {name}')
    return path


def legacy_plan(target, plan):
    history = json.loads((ROOT / 'integration/legacy-manifest.json').read_text())
    old = json.loads((ROOT / 'scripts/RSI/rsi_v1_hashes.json').read_text())
    candidates = old['retired'] | history['bot']
    candidates.update({name: [sha] for name, sha in history['prior'].items() if name not in plan})
    retire = []
    for name, known in candidates.items():
        path = target / name
        if not path.exists() and not path.is_symlink():
            continue
        if name == '.agents/skills/superagent/SKILL.md' and path.is_symlink():
            expected = destination(target, 'docs/bot/codex-entry.md')
            if path.parent.resolve() != path.parent or path.resolve() != expected:
                raise ValueError(f'unrecognized legacy link: {name}')
            payload = expected.read_bytes()
        else:
            payload = destination(target, name).read_bytes()
        bot_entry = name in history['bot'] and name.startswith('scripts/bot/')
        if bot_entry and payload == STUB:
            continue
        if digest(payload) not in known:
            if name.startswith('.claude/agents/') and name in history['bot'] and not (target / '.claude/settings.bot.json').exists():
                continue
            raise ValueError(f'unrecognized legacy file: {name}')
        archive = destination(target, f'docs/bot/archive/install/{name}.txt')
        if archive.exists() and archive.read_bytes() != payload:
            raise ValueError(f'legacy archive conflict: {name}')
        retire.append((name, archive, payload, bot_entry))
    return history['prior'], old['upgradable'], retire


def _load_host_compile():
    try:
        import host_compile
        return host_compile
    except ImportError:
        import importlib.util
        module_path = Path(__file__).with_name('host_compile.py')
        if not module_path.is_file():
            raise ValueError('host_compile.py not available for host projection')
        spec = importlib.util.spec_from_file_location('host_compile', module_path)
        if spec is None or spec.loader is None:
            raise ValueError('unable to load host_compile.py')
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod


def install(target, apply=False, migrate_legacy=False, host='neutral', init_rules=False):
    target = Path(target).resolve(strict=True)
    if target != project_root(target):
        raise ValueError('target must be a Git worktree root')
    pin = lock()
    lock_path = destination(target, LOCK)
    prior_files = {}
    if lock_path.exists():
        prior = json.loads(lock_path.read_text())
        if not isinstance(prior, dict) or prior.get('package') != 'rsi' or not isinstance(prior.get('files'), dict):
            raise ValueError('invalid prior lock manifest')
        prior_files = prior['files']
        encoded = json.dumps(prior_files, sort_keys=True, separators=(',', ':')).encode()
        if digest(encoded) != prior.get('bundle_sha256'):
            raise ValueError('invalid prior lock manifest digest')
    plan = {name: (ROOT / name).read_bytes() for name in PROJECTION}
    plan[LAUNCHER] = (ROOT / 'integration/launch.py').read_bytes()
    if host is not None and host != 'neutral':
        plan.update(_load_host_compile().compile_install_projections(host, root=ROOT))
    old_release, old_upgrades, retire = legacy_plan(target, plan)
    replacements = []
    for name, payload in plan.items():
        path = destination(target, name)
        previous = prior_files.get('integration/launch.py' if name == LAUNCHER else name)
        if not path.exists() or digest(path.read_bytes()) in (digest(payload), previous):
            continue
        if digest(path.read_bytes()) not in (old_release.get(name), *old_upgrades.get(name, ())):
            raise ValueError(f'project file has local changes: {name}')
        replacements.append(name)
    needs_migration = bool(retire or replacements)
    if apply and needs_migration and not migrate_legacy:
        raise ValueError('legacy files found; preview and re-run with --migrate-legacy --apply')
    if apply:
        for name, archive, payload, bot_entry in retire:
            if not archive.exists():
                archive.parent.mkdir(parents=True, exist_ok=True)
                with archive.open('xb') as stream:
                    stream.write(payload)
            path = target / name
            if bot_entry:
                path.write_bytes(STUB)
            else:
                path.unlink()
        for name, payload in plan.items():
            path = destination(target, name)
            if not path.exists() or path.read_bytes() != payload:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(payload)
            src = ROOT / ('integration/launch.py' if name == LAUNCHER else name)
            if src.is_file() and os.access(src, os.X_OK):
                path.chmod(0o755)
        lock_path.parent.mkdir(parents=True, exist_ok=True)
        lock_path.write_text(json.dumps(pin, indent=2, sort_keys=True) + '\n')
    initialized_rules = []
    if init_rules:
        rule_templates = (
            ('AGENTS.md', 'AGENTS.md'),
            ('PROJECT.md', 'templates/PROJECT.md'),
            ('docs/experience/HANDOFF.md', 'templates/HANDOFF.md'),
            ('docs/experience/INDEX.md', 'templates/experience-INDEX.md'),
        )
        for dest_name, src_name in rule_templates:
            dest_path = destination(target, dest_name)
            if not dest_path.exists():
                initialized_rules.append(dest_name)
                if apply:
                    dest_path.parent.mkdir(parents=True, exist_ok=True)
                    dest_path.write_bytes((ROOT / src_name).read_bytes())
    return {'applied': apply, 'bundle_sha256': pin['bundle_sha256'], 'files': [*plan, LOCK],
            'retired_entries': [row[0] for row in retire], 'replaced_legacy_entries': replacements,
            'needs_migration': needs_migration, 'initialized_rules': initialized_rules}


def package(host, output):
    output = Path(output).absolute()
    pin = lock()
    output.mkdir()
    for name in FILES:
        path = output / name
        path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / name, path)
    for name in SKILLS:
        files = [path for path in PROJECTION if path.startswith(f'.agents/skills/{name}/')]
        for path in files:
            dest = output / path.removeprefix('.agents/')
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / path, dest)
    metadata = {'name': 'rsi', 'version': '0.2.0-rsi.h' + pin['bundle_sha256'],
                'description': 'Versioned RSI workflow and offline policy CLI'}
    manifest = output / ('.claude-plugin/plugin.json' if host == 'claude' else 'plugin.json')
    if host == 'claude':
        (output / 'agents').mkdir()
        try:
            rendered = _load_host_compile().compile_reviewer('claude', root=ROOT, plugin_mode=True)
        except ValueError:
            body = (ROOT / '.claude/agents/rsi-reviewer.md').read_text()
            body = body.replace('.agents/skills/rsi-review/references/reviewer.md',
                                '${CLAUDE_PLUGIN_ROOT}/skills/rsi-review/references/reviewer.md')
            rendered = body.replace('permissionMode: plan\n', '')
        (output / 'agents/rsi-reviewer.md').write_text(rendered)
        binary = output / 'bin/rsi'
        binary.parent.mkdir()
        binary.write_text('#!/bin/sh\nexec python3 -I -B "$(dirname "$0")/../rsi" "$@"\n')
        binary.chmod(0o755)
    else:
        metadata['$schema'] = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'
        if host in ('kimi', 'antigravity'):
            (output / 'agents').mkdir()
            rendered = _load_host_compile().compile_reviewer(host, root=ROOT)
            (output / 'agents/rsi-reviewer.md').write_text(rendered)
    manifest.parent.mkdir(parents=True, exist_ok=True)
    manifest.write_text(json.dumps(metadata, indent=2) + '\n')
    (output / 'release-lock.json').write_text(json.dumps(pin, indent=2, sort_keys=True) + '\n')
    return {'host': host, 'directory': str(output), 'bundle_sha256': pin['bundle_sha256']}
