"""Portable install: copy the RSI toolkit into another local Git project.

Install canonical entrypoints and retire only recognized files from earlier packages.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

from rsi_state import StateError

TOOLKIT = (
    'scripts/RSI/RSI.py',
    'scripts/RSI/rsi_policy.py',
    'scripts/RSI/rsi_session.py',
    'scripts/RSI/rsi_experiments.py',
    '.agents/skills/rsi-assess/SKILL.md',
    '.agents/skills/rsi/references/policy.md',
    '.claude/commands/rsi-assess.md',
    'scripts/RSI/rsi_v1_hashes.json',
    'scripts/RSI/review_metrics.py',
    'scripts/RSI/rsi_adhoc.py',
    'scripts/RSI/rsi_continuity.py',
    'scripts/RSI/rsi_exec.py',
    'scripts/RSI/rsi_hook.py',
    'scripts/RSI/rsi_host.py',
    'scripts/RSI/rsi_portable.py',
    'scripts/RSI/rsi_state.py',
    '.codex/agents/rsi-reviewer.toml',
    '.claude/agents/rsi-reviewer.md',
    '.agents/agents/rsi-reviewer.md',
    '.agents/skills/rsi-review/references/reviewer.md',
    '.agents/skills/rsi-dispatch/references/v1.md',
    '.agents/skills/rsi-review-sha/references/v1.md',
    '.agents/skills/rsi-merge-int/references/v1.md',
    '.agents/skills/rsi-next/references/v1.md',
    '.agents/skills/rsi-tick/references/v1.md',
    '.agents/skills/rsi/SKILL.md',
    '.agents/skills/rsi-next/SKILL.md',
    '.agents/skills/rsi-handover/SKILL.md',
    '.agents/skills/rsi-tick/SKILL.md',
    '.agents/skills/rsi-dispatch/SKILL.md',
    '.agents/skills/rsi-review-sha/SKILL.md',
    '.agents/skills/rsi-merge-int/SKILL.md',
    '.agents/skills/rsi-review/SKILL.md',
    '.agents/skills/rsi-retro/SKILL.md',
    '.claude/commands/rsi.md',
    '.claude/commands/rsi-next.md',
    '.claude/commands/rsi-handover.md',
    '.claude/commands/rsi-tick.md',
    '.claude/commands/rsi-dispatch.md',
    '.claude/commands/rsi-review-sha.md',
    '.claude/commands/rsi-merge-int.md',
    '.claude/commands/rsi-review.md',
    '.claude/commands/rsi-retro.md',

)

AGENTS_BEGIN = "<!-- superagent:begin -->"
AGENTS_END = "<!-- superagent:end -->"
AGENTS_BLOCK = """{begin}
## RSI entry points

Use `.agents/skills/rsi/SKILL.md` to take over or resume work across hosts; explicit review requests and candidate submissions that must be independently reviewed auto-read `.agents/skills/rsi-review/SKILL.md`; for incidents or reviewer changes read `.agents/skills/rsi-retro/SKILL.md`. Read the file directly when the host does not support skills.
When an old skill, `/bot:*`, or `/subtask` is invoked explicitly, only point to the corresponding RSI entry; the original call ends there. Verification, review, authorization, commit, and improvement follow this project's AGENTS and contract; do not build a second policy just because the tooling was installed. An empty ledger does not mean past tasks finished, and an installed template does not mean configuration and acceptance are complete.
{end}"""

PROJECT_TEMPLATE = {
    "integration_branch": "integration",
    "integration_worktree": ".worktrees/integration",
    "max_workers": 2,
    "checks": {},
    "integration_checks": [],
    "sensitive_paths": [],
}


def _retired_file_matches(dst: Path, rel: str, hashes: list[str]) -> bool:
    if dst.is_symlink():
        if rel != '.agents/skills/superagent/SKILL.md' or dst.readlink().as_posix() != '../../../docs/bot/codex-entry.md':
            return False
        backing = dst.parents[3] / 'docs/bot/codex-entry.md'
        if backing.resolve() != backing:
            return False
        if not backing.exists():
            return True
        dst = backing
    return dst.is_file() and hashlib.sha256(dst.read_bytes()).hexdigest() in hashes


def _plan(source: Path, target: Path, history: dict):
    copies: list[tuple[Path, Path]] = []
    retire: list[str] = []
    collisions: list[str] = []
    for rel in (*TOOLKIT, *history['retired'], ".superagent/project.json", "AGENTS.md"):
        if Path(rel).is_absolute() or '..' in Path(rel).parts:
            raise StateError(f"invalid package path: {rel}")
        dst = target / rel
        for parent in dst.parents:
            if parent == target:
                break
            if parent.is_symlink() or (parent.exists() and not parent.is_dir()):
                collisions.append(f"invalid destination ancestor: {parent.relative_to(target)}")
                break
    for rel in (".superagent/project.json", "AGENTS.md", "CLAUDE.md"):
        dst = target / rel
        if dst.is_symlink() or (dst.exists() and not dst.is_file()):
            collisions.append(f"invalid destination file: {rel}")
    if collisions:
        return copies, retire, collisions
    for rel, hashes in history['retired'].items():
        dst = target / rel
        if dst.is_symlink() or dst.exists():
            if _retired_file_matches(dst, rel, hashes):
                retire.append(rel)
            else:
                collisions.append(f"unrecognized retired entry: {rel}")
    for rel in TOOLKIT:
        src = source / rel
        if not src.exists():
            collisions.append(f"missing in source: {rel}")
            continue
        dst = target / rel
        # A broken link is still an existing file: reject before any copies.
        if dst.is_symlink() and not dst.exists():
            collisions.append(f"broken symlink: {rel}")
            continue
        if dst.is_symlink():
            collisions.append(f"unexpected symlink: {rel}")
            continue
        if dst.exists():
            existing_bytes = dst.read_bytes() if dst.is_file() else None
            if existing_bytes != src.read_bytes() and (
                existing_bytes is None or hashlib.sha256(existing_bytes).hexdigest() not in history['upgradable'].get(rel, ())
            ):
                collisions.append(f"would overwrite: {rel}")
                continue
        copies.append((src, dst))
    config = target / ".superagent" / "project.json"
    if config.exists():
        try:
            existing = json.loads(config.read_text(encoding="utf-8"))
        except ValueError:
            collisions.append("existing .superagent/project.json is not valid JSON")
            existing = {}
        if isinstance(existing, dict):
            missing = [k for k in PROJECT_TEMPLATE if k not in existing]
            if missing:
                collisions.append(f"existing project.json missing keys: {', '.join(missing)}")
        else:
            collisions.append("existing project.json must be an object")
    agents = target / "AGENTS.md"
    if agents.exists():
        text = agents.read_text(encoding="utf-8")
        if text.count(AGENTS_BEGIN) != text.count(AGENTS_END) or text.count(AGENTS_BEGIN) > 1 or (
            AGENTS_BEGIN in text and text.index(AGENTS_BEGIN) > text.index(AGENTS_END)
        ):
            collisions.append("ambiguous managed block in AGENTS.md")
    return copies, retire, collisions


def install(source_root: str | Path, target: str | Path, apply: bool = False) -> dict:
    source = Path(source_root).resolve()
    target = Path(target).resolve()
    if not target.is_dir() or not (target / ".git").exists():
        raise StateError(f"target is not a Git worktree root: {target}")
    lock = target / '.rsi/lock.json'
    if lock.exists() or lock.is_symlink():
        raise StateError('target uses current RSI; use the standalone rsi installer')
    history = json.loads(Path(__file__).with_name('rsi_v1_hashes.json').read_text(encoding='utf-8'))
    copies, retire, collisions = _plan(source, target, history)
    result = {
        "target": str(target),
        "apply": bool(apply),
        "files": [str(dst.relative_to(target)) for _, dst in copies],
        "collisions": collisions,
        "retired_entries": retire,
    }
    if collisions:
        return {**result, "ok": False}
    if not apply:
        return {**result, "ok": True, "dry_run": True}
    for src, dst in copies:
        dst.parent.mkdir(parents=True, exist_ok=True)
        if not dst.exists() or dst.read_bytes() != src.read_bytes():
            dst.write_bytes(src.read_bytes())
    config = target / ".superagent" / "project.json"
    if not config.exists():
        config.parent.mkdir(parents=True, exist_ok=True)
        config.write_text(json.dumps(PROJECT_TEMPLATE, ensure_ascii=False, indent=2) + "\n",
                          encoding="utf-8")
        result["files"].append(".superagent/project.json")
    agents = target / "AGENTS.md"
    text = agents.read_text(encoding="utf-8") if agents.exists() else ""
    block = AGENTS_BLOCK.format(begin=AGENTS_BEGIN, end=AGENTS_END)
    if AGENTS_BEGIN in text:
        before, _, rest = text.partition(AGENTS_BEGIN)
        _, _, after = rest.partition(AGENTS_END)
        updated = before + block + after
    else:
        updated = (text + "\n\n" if text else "") + block + "\n"
    if text != updated:
        agents.write_text(updated, encoding="utf-8")
        result["files"].append("AGENTS.md (managed RSI pointer)")
    claude = target / "CLAUDE.md"
    instructions = claude.read_text(encoding="utf-8") if claude.exists() else ""
    if not any(line.strip() in {"@AGENTS.md", "@./AGENTS.md"} for line in instructions.splitlines()):
        claude.write_text((instructions + "\n\n" if instructions else "") + "@AGENTS.md\n", encoding="utf-8")
        result["files"].append("CLAUDE.md (AGENTS import)")
    for rel in retire:
        dst = target / rel
        if dst.parent.resolve() != dst.parent or not _retired_file_matches(dst, rel, history['retired'][rel]):
            raise StateError(f"retired entry changed during installation: {rel}")
        dst.unlink()
    result["note"] = "fill .superagent/project.json checks before claiming tasks"
    return {**result, "ok": True}
