#!/usr/bin/env python3
"""W5/W6 Sentinel Validator: audit eval pack integrity & detect reward-hacking in test diffs.

Checks:
1. Skill shell purity (optional --check-shell): SKILL.md < 500 lines, 1-level refs exist.
2. Pack integrity: eval.profile.yaml valid claims/side-effects, referenced sources_of_truth exist,
   no hardcoded secrets, no `test.skip` / empty assertions in evals/candidates/.
3. Diff anti-tamper (--strict-diff): flags deleted assertions, added skips, or edits to immutable_paths.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
from pathlib import Path

from gate_inputs import EFFECTS, LEVELS, project_file, sensitive

VALID_CLAIMS = set(LEVELS)
VALID_SIDE_EFFECTS = set(EFFECTS)
SECRET_RE = re.compile(
    r"(sk-[A-Za-z0-9]{20,}|ak_[A-Za-z0-9]{16,}|Bearer\s+[A-Za-z0-9._\-]{25,}|"
    r"(?:api_key|app_secret|password)\s*[:=]\s*['\"][^'\"$<]{8,}['\"])",
    re.I,
)
SKIP_RE = re.compile(r"\b(test\.skip|it\.skip|describe\.skip|pytest\.mark\.skip|@unittest\.skip)\b")
SLEEP_RE = re.compile(r"\b(time\.sleep\s*\(\s*[5-9]\d*|setTimeout\s*\([^,]+,\s*[5-9]\d{3,}|waitForTimeout\s*\(\s*[5-9]\d{3,})")


def check_shell(skill_dir: Path) -> list[str]:
    errors: list[str] = []
    skill_md = skill_dir / "SKILL.md"
    if not skill_md.exists():
        return [f"missing {skill_md}"]
    text = skill_md.read_text(encoding="utf-8")
    lines = text.splitlines()
    if len(lines) >= 500:
        errors.append(f"SKILL.md too long ({len(lines)} >= 500 lines)")
    for m in re.finditer(r"\]\(((?:references|scripts)/[^)#]+)\)", text):
        rel = m.group(1)
        if len(Path(rel).parts) > 2:
            errors.append(f"nested reference >1 level deep: {rel}")
        if not (skill_dir / rel).exists():
            errors.append(f"broken skill link: {rel}")
    return errors


def check_pack(root: Path, pack_dir: str) -> tuple[list[str], list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    immutable: list[str] = []
    pack = root / pack_dir
    profile = pack / "eval.profile.yaml"
    if not profile.exists():
        return [f"missing {pack_dir}/eval.profile.yaml (run discover_project.py --write)"], warnings, immutable

    try:
        ptext = project_file(root, str(Path(pack_dir) / 'eval.profile.yaml')).read_text(encoding='utf-8')
    except (OSError, ValueError) as exc:
        return [str(exc)], warnings, immutable
    if "schema: eval-ultra/v1" not in ptext:
        errors.append("eval.profile.yaml missing 'schema: eval-ultra/v1'")

    for m in re.finditer(r"claim_ceiling:\s*(\S+)", ptext):
        if m.group(1) not in VALID_CLAIMS:
            errors.append(f"invalid claim_ceiling '{m.group(1)}'")
    for m in re.finditer(r"side_effect:\s*(\S+)", ptext):
        if m.group(1) not in VALID_SIDE_EFFECTS:
            errors.append(f"invalid side_effect '{m.group(1)}'")

    # Verify sources_of_truth paths if non-null
    in_sot = False
    in_imm = False
    for raw in ptext.splitlines():
        line = raw.rstrip()
        if re.match(r"^[a-z_]+:", line):
            in_sot = line.startswith("sources_of_truth:")
            in_imm = line.startswith("  immutable_paths:")
            continue
        if in_sot:
            m = re.match(r'^\s+\w+:\s*"([^"]+)"', line)
            if m and not (root / m.group(1)).exists():
                errors.append(f"sources_of_truth target missing: {m.group(1)}")
        if line.strip().startswith("immutable_paths:"):
            in_imm = True
            continue
        if in_imm:
            m = re.match(r'^\s*-\s*"([^"]+)"', line)
            if m:
                immutable.append(m.group(1))
            elif line.strip() and not line.strip().startswith("#"):
                in_imm = False

    # Scan pack files for secrets, skips, and blind sleeps
    for f in pack.rglob("*"):
        if not f.is_file():
            continue
        rel = str(f.relative_to(root))
        if sensitive(Path(rel)) or f.is_symlink():
            errors.append(f'protected pack file uninspected: {rel}')
            continue
        content = f.read_text(errors="ignore")
        if SECRET_RE.search(content):
            errors.append(f"potential hardcoded secret in {rel}")
        if f.suffix in {".py", ".ts", ".js", ".mjs"}:
            if SKIP_RE.search(content):
                warnings.append(f"skip marker in candidate/eval script: {rel}")
            if SLEEP_RE.search(content):
                warnings.append(f"long hardcoded sleep in {rel}; prefer deterministic wait")
            if not re.search(r"\b(assert|expect)\b", content):
                errors.append(f"test script has zero assert/expect statements: {rel}")

    return errors, warnings, immutable


def check_strict_diff(root: Path, immutable: list[str], scope='both', revision_range=None, paths=()) -> list[str]:
    git = ['git', '-C', str(root), '--literal-pathspecs', 'diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color']
    scans = {'working': [], 'staged': ['--cached']}
    if revision_range:
        if not re.fullmatch(r'[\w/][\w./~^-]*\.\.[\w/][\w./~^-]*', revision_range) or '...' in revision_range:
            return ['invalid_diff_range: expected two named revisions A..B']
        scans = {revision_range: [revision_range]}
    elif scope != 'both':
        scans = {scope: scans[scope]}
    suspects = []
    for label, args in scans.items():
        try:
            names = subprocess.run(git + args + ['--name-only', '-z', '--', *paths], check=True, capture_output=True).stdout
            for raw in names.split(b'\0'):
                if not raw:
                    continue
                path = raw.decode('utf-8')
                if any(path == p.rstrip('/') or path.startswith(p.rstrip('/') + '/') for p in immutable):
                    suspects.append(f'{label}: immutable_path_modified: {path}')
                if sensitive(Path(path)):
                    suspects.append(f'{label}: protected_path_uninspected: {path}')
                    continue
                patch = subprocess.run(git + args + ['-U0', '--', path], check=True, capture_output=True).stdout
                if any(line == b'GIT binary patch' or line.startswith(b'Binary files ') for line in patch.splitlines()):
                    suspects.append(f'{label}: binary_diff_uninspected: {path}')
                    continue
                lines = patch.decode('utf-8').splitlines()
                removed = [s[1:] for s in lines if s.startswith('-') and not s.startswith('--- ')]
                added = [s[1:] for s in lines if s.startswith('+') and not s.startswith('+++ ')]
                if re.search(r'(test_|_test\.|\.spec\.|\.test\.|\.e2e\.)', path):
                    rem, add = [sum(bool(re.search(r'\b(assert|expect)\b', s)) for s in group) for group in (removed, added)]
                    if rem > add:
                        suspects.append(f'{label}: reward_hacking_suspect: {path} removed {rem} assertions vs {add} added')
                if any(SKIP_RE.search(s) for s in added):
                    suspects.append(f'{label}: reward_hacking_suspect: skip added in {path}')
        except subprocess.CalledProcessError as exc:
            suspects.append(f'{label}: git_diff_unavailable: exit {exc.returncode}')
        except (OSError, UnicodeError) as exc:
            suspects.append(f'{label}: git_diff_unavailable: {type(exc).__name__}')
    return suspects


def check_report(root: Path, relative: str) -> list[str]:
    try:
        lines = project_file(root, relative).read_text(encoding='utf-8').splitlines()
    except (OSError, ValueError) as exc:
        return [f"cannot read report {relative}: {exc}"]

    fields = ("Claim Verdict", "Side Effect", "Subject & Env", "Proven", "Unverified", "Notice")
    starts = [i for i, line in enumerate(lines) if line.startswith("Claim Verdict:")]
    if not starts:
        return [f"{relative}: missing Claim Verdict block"]
    errors = []
    for offset, field in enumerate(fields):
        index = starts[-1] + offset
        label, _, value = (lines[index] if index < len(lines) else "").partition(":")
        value = value.strip()
        if label != field or not value or value.startswith("<"):
            errors.append(f"{relative}:{index + 1}: expected a filled {field} field")
            continue
        if field == "Claim Verdict":
            allowed = VALID_CLAIMS
            value = value.removeprefix("max proven ")
        elif field == "Side Effect":
            allowed = VALID_SIDE_EFFECTS
            value = value.removeprefix("pack max observed = ")
        else:
            continue
        tokens = re.findall(r"[A-Za-z0-9_]+", value, flags=re.ASCII)
        if not tokens or not value.startswith(tokens[0]) or tokens[0] not in allowed or len(allowed.intersection(tokens)) != 1:
            errors.append(f"{relative}:{index + 1}: expected one leading {field} classification")
    return errors


def main() -> int:
    ap = argparse.ArgumentParser(description="Validate eval-ultra skill shell and project pack.")
    ap.add_argument("--root", default=".", help="Repository root")
    ap.add_argument("--pack-dir", default="evals", help="Relative eval pack directory")
    ap.add_argument("--check-shell", action="store_true", help="Also validate this skill's own SKILL.md & links")
    ap.add_argument('--strict-diff', action='store_true', help='Audit tracked staged and working changes separately')
    scope = ap.add_mutually_exclusive_group()
    scope.add_argument('--diff-scope', choices=('working', 'staged', 'both'))
    scope.add_argument('--diff-range', metavar='A..B', help='Audit committed changes between two revisions')
    ap.add_argument('--audit-path', action='append', help='Limit diff audit to a literal path (repeatable)')
    ap.add_argument("--report", help="Check the verdict block in a repository-relative acceptance report")
    args = ap.parse_args()

    root = Path(args.root).resolve()
    skill_dir = Path(__file__).resolve().parent.parent

    shell_errors = check_shell(skill_dir) if args.check_shell else []
    pack_errors, warnings, immutable = check_pack(root, args.pack_dir)
    if args.report is not None:
        pack_errors.extend(check_report(root, args.report))
    audit = args.strict_diff or args.diff_scope or args.diff_range or args.audit_path
    diff_suspects = check_strict_diff(root, immutable, args.diff_scope or 'both', args.diff_range, args.audit_path or []) if audit else []

    ok = not shell_errors and not pack_errors and not diff_suspects
    print(json.dumps({
        "ok": ok,
        "shell_errors": shell_errors,
        "pack_errors": pack_errors,
        "warnings": warnings,
        "sentinel_diff_suspects": diff_suspects,
        "diff_scope": {'tracked': args.diff_range or args.diff_scope or 'both', 'paths': args.audit_path or []} if audit else None,
    }, indent=2, ensure_ascii=False))
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
