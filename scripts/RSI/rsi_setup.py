"""On-demand initial setup for optional external tools (latest stable, no auto-updates).

Supports:
  - rg        (ripgrep: fast exact code search)
  - zg        (@zvec/zvec-grep: local semantic code search)
  - codegraph (@colbymchenry/codegraph: AST symbol/caller graph)
  - speckit   (specify-cli: GitHub Spec Kit workflow; optional — riff intake works without it)

Default mode is read-only check. `--apply` installs only missing tools at their
latest stable release and skips already-installed tools unless `--upgrade` is
explicitly passed. Routine runs never invoke this installer automatically.
"""
from __future__ import annotations

import shutil
import subprocess
from typing import Callable


TOOL_SPECS = {
    'rg': {
        'binary': 'rg',
        'role': 'code_retrieval',
        'required': False,
        'fallback': 'grep -R or host file search',
        'installers': (
            ('brew', ['brew', 'install', 'ripgrep'], ['brew', 'upgrade', 'ripgrep']),
            ('cargo', ['cargo', 'install', 'ripgrep'], ['cargo', 'install', 'ripgrep']),
        ),
        'manual_hint': 'Install ripgrep via your OS package manager (e.g. brew install ripgrep / apt install ripgrep)',
    },
    'zg': {
        'binary': 'zg',
        'role': 'code_retrieval',
        'required': False,
        'fallback': 'host semantic search MCP, or rg + source reads',
        'installers': (
            ('npm', ['npm', 'install', '-g', '@zvec/zvec-grep@latest'], ['npm', 'install', '-g', '@zvec/zvec-grep@latest']),
        ),
        'manual_hint': 'npm install -g @zvec/zvec-grep@latest',
    },
    'codegraph': {
        'binary': 'codegraph',
        'role': 'code_retrieval',
        'required': False,
        'fallback': 'host code-graph MCP, or manual import/caller tracing',
        'installers': (
            ('npm', ['npm', 'install', '-g', '@colbymchenry/codegraph@latest'], ['npm', 'install', '-g', '@colbymchenry/codegraph@latest']),
        ),
        'manual_hint': 'npm install -g @colbymchenry/codegraph@latest',
    },
    'speckit': {
        'binary': 'specify',
        'role': 'spec_workflow',
        'required': False,
        'fallback': './rsi intake compiles prompts, sketches, or repos into .rsi/intent.json and .rsi/backlog.json without spec-kit',
        'installers': (
            ('uv', ['uv', 'tool', 'install', 'specify-cli'], ['uv', 'tool', 'upgrade', 'specify-cli']),
            ('pipx', ['pipx', 'install', 'specify-cli'], ['pipx', 'upgrade', 'specify-cli']),
        ),
        'manual_hint': 'uv tool install specify-cli (or uv tool install specify-cli --from git+https://github.com/github/spec-kit.git)',
    },
}

DEFAULT_ORDER = ('rg', 'zg', 'codegraph', 'speckit')


def _pick_installer(spec: dict, which_fn: Callable[[str], str | None], upgrade: bool) -> list[str] | None:
    for manager, install_cmd, upgrade_cmd in spec['installers']:
        if which_fn(manager):
            return list(upgrade_cmd if upgrade else install_cmd)
    return None


def setup_tools(
    only: list[str] | None = None,
    apply: bool = False,
    upgrade: bool = False,
    *,
    which_fn: Callable[[str], str | None] = shutil.which,
    run_fn: Callable[[list[str]], int] | None = None,
) -> dict:
    if only:
        selected = []
        for raw in only:
            for item in raw.split(','):
                name = item.strip().lower()
                if not name:
                    continue
                if name not in TOOL_SPECS:
                    raise ValueError(f'unknown setup tool: {name} (expected: {", ".join(DEFAULT_ORDER)})')
                if name not in selected:
                    selected.append(name)
    else:
        selected = list(DEFAULT_ORDER)

    if run_fn is None:
        def _default_run(cmd: list[str]) -> int:
            return subprocess.run(cmd, check=False).returncode
        run_fn = _default_run

    results = []
    installed_now = []
    skipped_installed = []
    failed = []
    missing_manager = []

    for name in selected:
        spec = TOOL_SPECS[name]
        binary_path = which_fn(spec['binary'])
        already_installed = bool(binary_path)
        should_upgrade = already_installed and upgrade
        cmd = _pick_installer(spec, which_fn, upgrade=should_upgrade)

        entry = {
            'tool': name,
            'binary': spec['binary'],
            'role': spec['role'],
            'installed': already_installed,
            'path': binary_path,
            'fallback': spec['fallback'],
            'command': cmd,
            'manual_hint': spec['manual_hint'],
            'action': 'noop',
        }

        if already_installed and not upgrade:
            entry['action'] = 'skipped_installed'
            skipped_installed.append(name)
        elif not apply:
            entry['action'] = 'would_upgrade' if should_upgrade else ('would_install' if cmd else 'manual_required')
            if not cmd:
                missing_manager.append(name)
        else:
            if not cmd:
                entry['action'] = 'manual_required'
                missing_manager.append(name)
            else:
                rc = run_fn(cmd)
                entry['exit_code'] = rc
                if rc == 0:
                    entry['action'] = 'upgraded' if should_upgrade else 'installed'
                    entry['installed'] = True
                    entry['path'] = which_fn(spec['binary']) or binary_path
                    installed_now.append(name)
                else:
                    entry['action'] = 'failed'
                    failed.append(name)

        results.append(entry)

    return {
        'applied': apply,
        'upgrade': upgrade,
        'auto_update_during_runs': False,
        'tools': results,
        'installed_now': installed_now,
        'skipped_installed': skipped_installed,
        'missing_manager': missing_manager,
        'failed': failed,
    }
