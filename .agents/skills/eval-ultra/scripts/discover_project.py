#!/usr/bin/env python3
"""W0 Bootstrap: scan any repository and generate/preview its eval-ultra data pack.

Zero third-party dependencies (Python 3.9+ stdlib only). Never embeds project-specific
assumptions—discovers languages, runners, existing case sources, and archetypes A1..A5.
"""
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from typing import Any

SKIP_DIRS = {
    ".git", "node_modules", ".venv", "venv", "dist", "build", "__pycache__",
    ".pytest_cache", ".worktrees", "vendor", "models", ".transfer",
}


def iter_files(root: Path, max_depth: int = 4):
    for p in root.rglob("*"):
        try:
            rel = p.relative_to(root)
        except ValueError:
            continue
        if len(rel.parts) > max_depth or any(part in SKIP_DIRS for part in rel.parts):
            continue
        if p.is_file():
            yield rel, p


def detect_repo(root: Path) -> dict[str, Any]:
    archetypes: set[str] = {"A1"}
    adapters: dict[str, dict[str, Any]] = {}
    sources: dict[str, str | None] = {"cases": None, "contracts": None, "handoff": None}
    signals: list[str] = []

    # Canonical sources of truth (Adapter-by-Reference: never duplicate!)
    for cand in ("PROMPTS.md", "TEST_CASES.md", "test-capabilities.yaml", "evals/cases"):
        if (root / cand).exists():
            sources["cases"] = cand
            signals.append(f"existing_cases:{cand}")
            break
    for cand in ("specs", "openapi.json", "docs/api"):
        if (root / cand).exists():
            sources["contracts"] = cand + ("/" if (root / cand).is_dir() else "")
            break
    for cand in ("docs/experience/HANDOFF.md", "HANDOFF.md", "docs/HANDOFF.md"):
        if (root / cand).exists():
            sources["handoff"] = cand
            break

    # Scan manifests up to depth 3
    for rel, path in iter_files(root, max_depth=3):
        name = path.name
        parent_str = str(rel.parent) if str(rel.parent) != "." else "."

        if name in ("pyproject.toml", "pytest.ini", "conftest.py") or (
            name == "tests" and path.is_dir()
        ):
            pass
        if name == "conftest.py" or (name == "pyproject.toml" and "pytest" in path.read_text(errors="ignore")):
            cwd = parent_str if name == "pyproject.toml" else str(rel.parent.parent if rel.parent.name == "tests" else rel.parent)
            cwd = "." if cwd in ("", ".") else cwd
            py_bin = ".venv/bin/python -m pytest" if (root / cwd / ".venv/bin/python").exists() else "pytest"
            slot_key = "unit_py" if cwd == "." else f"unit_py_{Path(cwd).name.replace('-', '_')}"
            adapters.setdefault(slot_key, {
                "slot": "unit-py",
                "cwd": cwd,
                "command": f"{py_bin} -q",
                "claim_ceiling": "L1_unit_contract",
                "side_effect": "none",
            })
            signals.append(f"pytest:{cwd}")

        if name == "package.json":
            try:
                pkg = json.loads(path.read_text(errors="ignore"))
            except Exception:
                pkg = {}
            deps = {**(pkg.get("dependencies") or {}), **(pkg.get("devDependencies") or {})}
            scripts = pkg.get("scripts") or {}
            if "vitest" in deps or "test:ui" in scripts:
                cmd = "npm run test:ui" if "test:ui" in scripts else "npx vitest run"
                adapters.setdefault("unit_ui", {
                    "slot": "unit-js",
                    "cwd": parent_str,
                    "command": cmd,
                    "claim_ceiling": "L1_unit_contract",
                    "side_effect": "none",
                })
                signals.append(f"vitest:{parent_str}")
            if "e2e" in deps or "@e2e-dev/web" in deps or (path.parent / "e2e.config.ts").exists():
                adapters.setdefault("e2e_surface", {
                    "slot": "e2e-agentic",
                    "cwd": parent_str,
                    "command": "E2E_TELEMETRY_DISABLED=1 npx e2e run",
                    "claim_ceiling": "L4_observable",
                    "side_effect": "probe_only",
                })
                signals.append(f"e2e-inc:{parent_str}")
            if "@playwright/test" in deps or (path.parent / "playwright.config.ts").exists() or (path.parent / "playwright.config.js").exists():
                adapters.setdefault("playwright_web", {
                    "slot": "playwright-web",
                    "cwd": parent_str,
                    "command": "npx playwright test",
                    "claim_ceiling": "L4_observable",
                    "side_effect": "probe_only",
                })
                signals.append(f"playwright:{parent_str}")

        if name == "go.mod":
            adapters.setdefault("unit_go", {
                "slot": "unit-go",
                "cwd": parent_str,
                "command": "go test ./...",
                "claim_ceiling": "L1_unit_contract",
                "side_effect": "none",
            })
            signals.append(f"go:{parent_str}")

        if name == "Cargo.toml":
            adapters.setdefault("unit_rust", {
                "slot": "unit-rust",
                "cwd": parent_str,
                "command": "cargo test",
                "claim_ceiling": "L1_unit_contract",
                "side_effect": "none",
            })
            signals.append(f"rust:{parent_str}")

    # Heuristic archetype inference from directory/file names
    sample_paths = " ".join(str(rel).lower() for rel, _ in iter_files(root, max_depth=4))
    if re.search(r"\b(rag|rerank|embedding|vector|qdrant|milvus|pgvector|sql_gen)\b", sample_paths):
        archetypes.add("A2")
    if re.search(r"\b(agent|mcp|prompt|llm|router|chat|copilot)\b", sample_paths):
        archetypes.add("A3")
    if re.search(r"\b(harness|orchestrat|workflow|plan|runtime|subagent|loop)\b", sample_paths):
        archetypes.add("A4")
    if re.search(r"\b(webhook|approval|oa|erp|payment|channel|lark|feishu|slack|discord|deploy)\b", sample_paths):
        archetypes.add("A5")

    return {
        "project": root.resolve().name,
        "archetypes": sorted(archetypes),
        "sources_of_truth": sources,
        "adapters": adapters,
        "signals": sorted(set(signals)),
    }


def render_profile_yaml(info: dict[str, Any], pack_dir_rel: str) -> str:
    arch = ", ".join(info["archetypes"])
    lines = [
        "schema: eval-ultra/v1",
        f"project: {info['project']}",
        f"archetypes: [{arch}]",
        "",
        "# Adapter-by-Reference: point to existing canonical artifacts; never clone a second copy.",
        "sources_of_truth:",
    ]
    for k, v in info["sources_of_truth"].items():
        val = f'"{v}"' if v else "null"
        lines.append(f"  {k}: {val}")

    lines.append("")
    lines.append("adapters:")
    if not info["adapters"]:
        lines.append("  # Add your test runner command here, e.g. pytest / vitest / go test")
        lines.append("  default_unit:")
        lines.append("    slot: custom")
        lines.append('    cwd: "."')
        lines.append('    command: "echo \'configure adapter in eval.profile.yaml\' && exit 1"')
        lines.append("    claim_ceiling: L1_unit_contract")
        lines.append("    side_effect: none")
    else:
        for key, cfg in info["adapters"].items():
            lines.append(f"  {key}:")
            lines.append(f"    slot: {cfg['slot']}")
            lines.append(f'    cwd: "{cfg["cwd"]}"')
            lines.append(f'    command: "{cfg["command"]}"')
            lines.append(f"    claim_ceiling: {cfg['claim_ceiling']}")
            lines.append(f"    side_effect: {cfg['side_effect']}")

    immutable = [f'"{pack_dir_rel}/eval.profile.yaml"', f'"{pack_dir_rel}/frozen/"']
    if info["sources_of_truth"].get("cases"):
        immutable.append(f'"{info["sources_of_truth"]["cases"]}"')

    lines.extend([
        "",
        "autonomy_policy:",
        "  default_tier: T2",
        "  immutable_paths:",
        *[f"    - {p}" for p in immutable],
        "  forbidden_in_automation:",
        '    - "real_production_write"',
        '    - "blind_resend_on_unknown"',
        '    - "unapproved_external_broadcast"',
        "  chronic_red_threshold: 3",
        "",
    ])
    return "\n".join(lines)


def build_router_manifest(info: dict[str, Any]) -> dict[str, Any]:
    """Compile a context-pruning table so agents skip irrelevant reference docs."""
    archs = set(info["archetypes"])
    has_agent_or_rag = bool(archs & {"A2", "A3", "A4"})
    slots = sorted({cfg["slot"] for cfg in info["adapters"].values()})

    active_by_intent = {
        "W0_bootstrap_or_env": ["references/env-isolation.md", "references/schemas.md"],
        "W0_plus_co_evolve": ["references/workflows.md#W0+", "references/claim-ladder.md"],
        "W1_triage": ["references/taxonomy-core.md"] + (["references/taxonomy-agent.md (only if bucket=harness_or_model)"] if has_agent_or_rag else []),
        "W2_explore": ["references/workflows.md#W2", "references/adapters.md"],
        "W3_incident": ["references/workflows.md#W3", "references/claim-ladder.md"],
        "W5_gate": ["references/claim-ladder.md", "references/workflows.md#W5"],
        "W6_sentinel_or_rsi": ["references/rsi-autonomy.md"],
        "specialist": ["references/specialists.md (read matching S1..S8 only)"],
    }
    pruned_skip = ["references/archetypes-2027.md (already bound in eval.profile.yaml)"]
    if has_agent_or_rag:
        active_by_intent["W4_pass_k"] = ["references/claim-ladder.md", "references/workflows.md#W4"]
    else:
        pruned_skip.extend([
            "references/taxonomy-agent.md (project has no A2/A3/A4)",
            "references/workflows.md#W4 (pass^k disabled for pure deterministic repos)",
            "references/specialists.md#S4,S6 (LLM context/model-swap disabled)",
        ])
    return {
        "schema": "eval-ultra-router/v1",
        "archetypes": sorted(archs),
        "active_adapter_slots": slots,
        "load_rule": "Read ONLY the 1-2 files under active_by_intent[current_task]. NEVER load pruned_skip.",
        "active_by_intent": active_by_intent,
        "pruned_skip": pruned_skip,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="Discover project stack and initialize eval-ultra data pack.")
    ap.add_argument("--root", default=".", help="Target repository root")
    ap.add_argument("--pack-dir", default="evals", help="Relative directory for project eval pack")
    ap.add_argument("--write", action="store_true", help="Write skeleton files if missing (never overwrites existing)")
    args = ap.parse_args()

    root = Path(args.root).resolve()
    info = detect_repo(root)
    yaml_text = render_profile_yaml(info, args.pack_dir)

    if not args.write:
        print(json.dumps(info, indent=2, ensure_ascii=False))
        print("\n# --- Preview: eval.profile.yaml ---")
        print(yaml_text)
        return 0

    pack = root / args.pack_dir
    (pack / "incidents").mkdir(parents=True, exist_ok=True)
    (pack / "candidates").mkdir(parents=True, exist_ok=True)

    profile_path = pack / "eval.profile.yaml"
    created: list[str] = []
    skipped: list[str] = []

    if not profile_path.exists():
        profile_path.write_text(yaml_text, encoding="utf-8")
        created.append(str(profile_path.relative_to(root)))
    else:
        skipped.append(str(profile_path.relative_to(root)))

    incidents_idx = pack / "incidents" / "INDEX.md"
    if not incidents_idx.exists():
        incidents_idx.write_text(
            "# Incident-to-Eval Ledger\n\n"
            "Single rolling registry of escaped defects converted into deterministic regressions.\n"
            "Statuses: `draft` → `red-verified` → `merged`.\n\n"
            "| ID | Date | Source / Escaped Where | Root Cause (`L1:L2`) | Target Claim | Regression Test Locus | Status |\n"
            "| --- | --- | --- | --- | --- | --- | --- |\n",
            encoding="utf-8",
        )
        created.append(str(incidents_idx.relative_to(root)))
    else:
        skipped.append(str(incidents_idx.relative_to(root)))

    cand_readme = pack / "candidates" / "README.md"
    if not cand_readme.exists():
        cand_readme.write_text(
            "# Candidate Evaluations\n\n"
            "Staging area for W0+ co-evolved feature cases and W2 exploratory regressions.\n"
            "Items here do NOT gate releases until human/independent review promotes them.\n",
            encoding="utf-8",
        )
        created.append(str(cand_readme.relative_to(root)))

    router_path = pack / "router.manifest.json"
    router_path.write_text(
        json.dumps(build_router_manifest(info), indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    created.append(str(router_path.relative_to(root)))

    print(json.dumps({
        "project": info["project"],
        "archetypes": info["archetypes"],
        "signals": info["signals"],
        "created": created,
        "preserved_existing": skipped,
    }, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
