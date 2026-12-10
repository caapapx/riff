"""Compile host-neutral RSI reviewer definitions into host-specific projections."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import re
from typing import Any


ROOT = Path(__file__).resolve().parents[2]
DEFAULT_SOURCE = '.agents/agents/rsi-reviewer.md'
SUPPORTED_HOSTS = ('neutral', 'antigravity', 'claude', 'codex', 'kimi')
HOST_ALIASES = {
    'neutral': 'neutral',
    'generic': 'neutral',
    'default': 'neutral',
    'antigravity': 'antigravity',
    'agy': 'antigravity',
    'claude': 'claude',
    'claude-code': 'claude',
    'codex': 'codex',
    'kimi': 'kimi',
    'kimi-code': 'kimi',
}

SEMANTIC_CAPABILITIES = ('read_files', 'search_code')
DEFAULT_NAME = 'rsi-reviewer'
DEFAULT_DESCRIPTION = 'Independent read-only RSI reviewer; audits candidate diffs or casts ballots.'
DEFAULT_BODY = (
    'Read `AGENTS.md` in the target checkout and `.agents/skills/rsi-review/references/reviewer.md`. '
    'Complete only the initial review, re-review, or ballot the main session asks for, exactly as that document specifies. '
    'Read-only; no subagents.'
)
CODEX_DEFAULT_DESCRIPTION = 'Independent read-only RSI review or ballot'
CODEX_DEFAULT_INSTRUCTIONS = (
    'Read AGENTS.md and .agents/skills/rsi-review/references/reviewer.md in the target checkout. '
    'Review only the supplied scope. Do not run tests, write or delegate.'
)

CLAUDE_TOOLS = ('Read', 'Grep', 'Glob')
CLAUDE_DISALLOWED = ('Bash', 'Edit', 'Write', 'NotebookEdit', 'Agent', 'Skill')
KIMI_TOOLS = ('Read', 'Grep', 'Glob')
KIMI_DISALLOWED = ('Bash', 'Edit', 'Write', 'Agent', 'Skill')

TARGET_PATHS = {
    'neutral': '.agents/agents/rsi-reviewer.md',
    'antigravity': '.agents/agents/rsi-reviewer.md',
    'kimi': '.agents/agents/rsi-reviewer.md',
    'claude': '.claude/agents/rsi-reviewer.md',
    'codex': '.codex/agents/rsi-reviewer.toml',
}


@dataclass(frozen=True)
class ReviewerSpec:
    """Host-neutral semantic definition for the independent read-only reviewer."""

    name: str = DEFAULT_NAME
    description: str = DEFAULT_DESCRIPTION
    readonly: bool = True
    capabilities: tuple[str, ...] = SEMANTIC_CAPABILITIES
    subagents: tuple[str, ...] = ()
    body: str = DEFAULT_BODY


def resolve_host(host: str | None, *, allow_fallback: bool = True) -> str:
    """Normalize host aliases and optionally fall back to ``neutral`` when unknown."""
    if host is None:
        if allow_fallback:
            return 'neutral'
        raise ValueError('host must not be None')
    key = str(host).strip().lower()
    if not key or key == 'auto':
        if allow_fallback:
            return 'neutral'
        raise ValueError(f'unsupported host: {host!r}')
    if key in HOST_ALIASES:
        return HOST_ALIASES[key]
    if allow_fallback:
        return 'neutral'
    raise ValueError(f'unsupported host: {host!r}')


def _strip_quotes(value: str) -> str:
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in ('"', "'"):
        return value[1:-1]
    return value


def _parse_frontmatter(text: str) -> tuple[dict[str, Any], str]:
    if not text.startswith('---\n'):
        raise ValueError('reviewer markdown must start with YAML frontmatter')
    rest = text.removeprefix('---\n')
    if '\n---\n' not in rest:
        raise ValueError('reviewer markdown missing closing frontmatter delimiter')
    header, body = rest.split('\n---\n', 1)
    data: dict[str, Any] = {}
    current_list_key: str | None = None
    for raw_line in header.splitlines():
        if not raw_line.strip():
            continue
        if raw_line.startswith('  - ') and current_list_key is not None:
            data[current_list_key].append(_strip_quotes(raw_line[4:]))
            continue
        current_list_key = None
        if ':' not in raw_line:
            raise ValueError(f'invalid frontmatter line: {raw_line!r}')
        key, raw_val = raw_line.split(':', 1)
        key = key.strip()
        val = raw_val.strip()
        if not val:
            data[key] = []
            current_list_key = key
        elif val == '[]':
            data[key] = []
        elif val.lower() == 'true':
            data[key] = True
        elif val.lower() == 'false':
            data[key] = False
        elif ',' in val and not (val.startswith('"') and val.endswith('"')):
            data[key] = [_strip_quotes(item) for item in val.split(',') if item.strip()]
        else:
            data[key] = _strip_quotes(val)
    return data, body.strip()


def _infer_capabilities(meta: dict[str, Any]) -> tuple[str, ...]:
    caps = meta.get('capabilities')
    if isinstance(caps, list) and caps:
        cleaned = tuple(str(item).strip() for item in caps if str(item).strip())
        if cleaned:
            return cleaned
    tools = meta.get('tools')
    if isinstance(tools, list) and tools:
        inferred: list[str] = []
        tool_set = {str(t).strip().lower() for t in tools}
        if 'read' in tool_set or 'read_file' in tool_set:
            inferred.append('read_files')
        if 'grep' in tool_set or 'glob' in tool_set or 'search' in tool_set:
            inferred.append('search_code')
        if inferred:
            return tuple(inferred)
    return SEMANTIC_CAPABILITIES


def load_reviewer_spec(
    source_path: str | Path | None = None,
    *,
    text: str | None = None,
    root: Path = ROOT,
    fallback_default: bool = True,
) -> ReviewerSpec:
    """Load and validate a host-neutral ``ReviewerSpec`` from markdown or fallback defaults."""
    raw = text
    if raw is None:
        path = Path(source_path) if source_path is not None else (root / DEFAULT_SOURCE)
        if not path.is_file():
            if fallback_default:
                return ReviewerSpec()
            raise FileNotFoundError(f'reviewer source not found: {path}')
        raw = path.read_text(encoding='utf-8')
    try:
        meta, body = _parse_frontmatter(raw)
    except ValueError:
        if fallback_default:
            return ReviewerSpec()
        raise
    name = str(meta.get('name') or '').strip()
    description = str(meta.get('description') or '').strip()
    readonly = meta.get('readonly')
    if readonly is None:
        readonly = True
    if not isinstance(readonly, bool) or not readonly:
        if not fallback_default:
            raise ValueError('reviewer spec must remain readonly: true')
        readonly = True
    capabilities = _infer_capabilities(meta)
    subagents = tuple(str(x).strip() for x in (meta.get('subagents') or []) if str(x).strip())
    if not name:
        if not fallback_default:
            raise ValueError('reviewer spec requires non-empty name')
        name = DEFAULT_NAME
    if not description:
        description = DEFAULT_DESCRIPTION
    if not body:
        body = DEFAULT_BODY
    return ReviewerSpec(
        name=name,
        description=description,
        readonly=readonly,
        capabilities=capabilities,
        subagents=subagents,
        body=body,
    )


def _escape_yaml_dq(value: str) -> str:
    return value.replace('\\', '\\\\').replace('"', '\\"')


def _escape_toml_dq(value: str) -> str:
    return value.replace('\\', '\\\\').replace('"', '\\"')


def _render_neutral_or_antigravity(spec: ReviewerSpec) -> str:
    cap_lines = '\n'.join(f'  - {cap}' for cap in spec.capabilities)
    sub_val = '[]' if not spec.subagents else '\n' + '\n'.join(f'  - {s}' for s in spec.subagents)
    return (
        '---\n'
        f'name: {spec.name}\n'
        f'description: "{_escape_yaml_dq(spec.description)}"\n'
        f'readonly: {"true" if spec.readonly else "false"}\n'
        'capabilities:\n'
        f'{cap_lines}\n'
        f'subagents: {sub_val}\n'
        '---\n\n'
        f'{spec.body}\n'
    )


def _render_kimi(spec: ReviewerSpec) -> str:
    tools = _tools_for_capabilities(spec.capabilities, KIMI_TOOLS)
    tool_lines = '\n'.join(f'  - {tool}' for tool in tools)
    deny_lines = '\n'.join(f'  - {tool}' for tool in KIMI_DISALLOWED)
    sub_val = '[]' if not spec.subagents else '\n' + '\n'.join(f'  - {s}' for s in spec.subagents)
    return (
        '---\n'
        f'name: {spec.name}\n'
        f'description: "{_escape_yaml_dq(spec.description)}"\n'
        'tools:\n'
        f'{tool_lines}\n'
        'disallowedTools:\n'
        f'{deny_lines}\n'
        f'subagents: {sub_val}\n'
        '---\n\n'
        f'{spec.body}\n'
    )


def _tools_for_capabilities(capabilities: tuple[str, ...], default_tools: tuple[str, ...]) -> tuple[str, ...]:
    selected: list[str] = []
    cap_set = set(capabilities)
    if 'read_files' in cap_set:
        selected.append('Read')
    if 'search_code' in cap_set:
        selected.extend(['Grep', 'Glob'])
    if not selected:
        return default_tools
    return tuple(dict.fromkeys(selected))


def _render_claude(spec: ReviewerSpec, *, plugin_mode: bool = False) -> str:
    tools = ', '.join(_tools_for_capabilities(spec.capabilities, CLAUDE_TOOLS))
    disallowed = ', '.join(CLAUDE_DISALLOWED)
    body = spec.body
    if plugin_mode:
        body = body.replace(
            '.agents/skills/rsi-review/references/reviewer.md',
            '${CLAUDE_PLUGIN_ROOT}/skills/rsi-review/references/reviewer.md',
        )
    permission_line = '' if plugin_mode else 'permissionMode: plan\n'
    return (
        '---\n'
        f'name: {spec.name}\n'
        f'description: "{_escape_yaml_dq(spec.description)}"\n'
        f'tools: {tools}\n'
        f'disallowedTools: {disallowed}\n'
        f'{permission_line}'
        'maxTurns: 30\n'
        '---\n\n'
        f'{body}\n'
    )


def _render_codex(spec: ReviewerSpec) -> str:
    if spec.name == DEFAULT_NAME and spec.description == DEFAULT_DESCRIPTION:
        description = CODEX_DEFAULT_DESCRIPTION
    else:
        description = spec.description
    if spec.body == DEFAULT_BODY:
        instructions = CODEX_DEFAULT_INSTRUCTIONS
    else:
        instructions = re.sub(r'\s+', ' ', spec.body).strip()
    return (
        f'name = "{_escape_toml_dq(spec.name)}"\n'
        f'description = "{_escape_toml_dq(description)}"\n'
        'sandbox_mode = "read-only"\n'
        f'developer_instructions = "{_escape_toml_dq(instructions)}"\n'
    )


def compile_reviewer(
    host: str | None,
    spec: ReviewerSpec | None = None,
    *,
    root: Path = ROOT,
    allow_fallback: bool = True,
    plugin_mode: bool = False,
) -> str:
    """Compile a neutral ``ReviewerSpec`` into the host-specific artifact text."""
    resolved = resolve_host(host, allow_fallback=allow_fallback)
    active = spec if spec is not None else load_reviewer_spec(root=root, fallback_default=allow_fallback)
    if resolved in ('neutral', 'antigravity'):
        return _render_neutral_or_antigravity(active)
    if resolved == 'kimi':
        return _render_kimi(active)
    if resolved == 'claude':
        return _render_claude(active, plugin_mode=plugin_mode)
    if resolved == 'codex':
        return _render_codex(active)
    raise ValueError(f'unsupported host: {host!r}')


def target_path_for_host(host: str | None, *, allow_fallback: bool = True) -> str:
    """Return the relative project path where the compiled reviewer belongs for ``host``."""
    resolved = resolve_host(host, allow_fallback=allow_fallback)
    return TARGET_PATHS[resolved]


def compile_install_projections(
    host: str | None,
    *,
    root: Path = ROOT,
    allow_fallback: bool = True,
) -> dict[str, bytes]:
    """Return ``{relative_path: encoded_bytes}`` to overlay in ``rsi_bundle.install()``."""
    resolved = resolve_host(host, allow_fallback=allow_fallback)
    spec = load_reviewer_spec(root=root, fallback_default=allow_fallback)
    rel = target_path_for_host(resolved, allow_fallback=allow_fallback)
    compiled = compile_reviewer(resolved, spec, root=root, allow_fallback=allow_fallback)
    return {rel: compiled.encode('utf-8')}
