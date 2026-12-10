#!/usr/bin/env python3
"""Cross-platform dependency probe & isolated sandbox installer for eval-ultra slots.

- Read-only by default (`--check`): detects OS, arch, Python/uv/Node/Playwright caches,
  and checks every adapter in `evals/eval.profile.yaml`.
- Isolated install (`--install --slot <slot>`): creates a dedicated venv/npm prefix under
  `~/.cache/eval-ultra/` (or `--env-root`) without touching system packages or repo lockfiles.
"""
from __future__ import annotations

import argparse
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

from gate_inputs import read_adapters

SLOT_SPECS: dict[str, dict] = {
    "unit-py": {
        "ecosystem": "python",
        "probe_module": "pytest",
        "packages": ["pytest>=8.0", "pytest-xdist>=3.5", "hypothesis>=6.100"],
        "entry": "pytest",
    },
    "api-contract": {
        "ecosystem": "python",
        "probe_module": "schemathesis",
        "packages": ["pytest>=8.0", "httpx>=0.27", "schemathesis>=3.30"],
        "entry": "schemathesis",
    },
    "agent-eval": {
        "ecosystem": "python",
        "probe_module": "inspect_ai",
        "packages": ["inspect-ai>=0.3", "pytest>=8.0"],
        "entry": "inspect",
    },
    "unit-js": {
        "ecosystem": "node",
        "probe_bin": "vitest",
        "packages": ["vitest"],
        "entry": "vitest",
    },
    "playwright-web": {
        "ecosystem": "node",
        "probe_bin": "playwright",
        "packages": ["@playwright/test"],
        "entry": "playwright",
    },
    "e2e-agentic": {
        "ecosystem": "node",
        "probe_bin": "e2e",
        "packages": ["e2e", "@e2e-dev/web"],
        "entry": "e2e",
        "min_node": (22, 22, 3),
    },
    "security-redteam": {
        "ecosystem": "node",
        "probe_bin": "promptfoo",
        "packages": ["promptfoo"],
        "entry": "promptfoo",
    },
}


def parse_node_version() -> tuple[int, int, int] | None:
    node = shutil.which("node")
    if not node:
        return None
    proc = subprocess.run([node, "-v"], capture_output=True, text=True)
    if proc.returncode != 0:
        return None
    m = re.match(r"v?(\d+)\.(\d+)\.(\d+)", proc.stdout.strip())
    return (int(m.group(1)), int(m.group(2)), int(m.group(3))) if m else None


def probe_url(url: str, timeout: float = 2.5) -> bool:
    try:
        req = urllib.request.Request(url, method="HEAD")
        with urllib.request.urlopen(req, timeout=timeout):
            return True
    except Exception:
        return False


def host_profile(env_root: Path) -> dict:
    node_ver = parse_node_version()
    pw_cache = Path.home() / ".cache" / "ms-playwright"
    if platform.system() == "Darwin":
        pw_cache = Path.home() / "Library" / "Caches" / "ms-playwright"
    has_browsers = pw_cache.exists() and any(pw_cache.iterdir())
    return {
        "os": platform.system(),
        "arch": platform.machine(),
        "python": sys.version.split()[0],
        "python_executable": sys.executable,
        "uv": shutil.which("uv"),
        "node": ".".join(map(str, node_ver)) if node_ver else None,
        "npm": shutil.which("npm"),
        "pnpm": shutil.which("pnpm"),
        "playwright_browser_cache": str(pw_cache) if has_browsers else None,
        "isolated_env_root": str(env_root),
    }


def check_profile_adapters(root: Path, pack_dir: str, env_root: Path) -> list[dict]:
    profile = root / pack_dir / "eval.profile.yaml"
    if not profile.exists():
        return []
    results = [dict(fields, adapter=name) for name, fields in read_adapters(profile).items()]

    for item in results:
        cwd = root / item.get("cwd", ".")
        cmd = item.get("command", "")
        slot = item.get("slot", "custom")
        ready = False
        resolved_via = "missing"

        # Check repo-local binary first
        first_tok = cmd.split()[0] if cmd else ""
        if "=" in first_tok and len(cmd.split()) > 1:
            # Handle Leading ENV=1 npx ...
            tokens = [t for t in cmd.split() if "=" not in t]
            first_tok = tokens[0] if tokens else ""
            second_tok = tokens[1] if len(tokens) > 1 else ""
        else:
            tokens = cmd.split()
            second_tok = tokens[1] if len(tokens) > 1 else ""

        if first_tok.startswith(".") and (cwd / first_tok).exists():
            ready, resolved_via = True, f"repo_venv:{cwd / first_tok}"
        elif first_tok in ("npx", "npm") and second_tok:
            pkg_bin = second_tok if first_tok == "npx" else "vitest"
            if (cwd / "node_modules" / ".bin" / pkg_bin).exists():
                ready, resolved_via = True, f"repo_node_modules:{cwd / 'node_modules/.bin' / pkg_bin}"
        elif first_tok and shutil.which(first_tok):
            # Verify python venv if plain pytest
            if first_tok == "pytest" and (cwd / ".venv" / "bin" / "pytest").exists():
                ready, resolved_via = True, f"repo_venv:{cwd / '.venv/bin/pytest'}"
            else:
                ready, resolved_via = True, f"path:{shutil.which(first_tok)}"

        # Check isolated sidecar sandbox
        if not ready and slot in SLOT_SPECS:
            shim = env_root / "bin" / f"eval-{slot}"
            if shim.exists():
                ready, resolved_via = True, f"isolated_sandbox:{shim}"

        item["ready"] = ready
        item["resolved_via"] = resolved_via
        if not ready and slot in SLOT_SPECS:
            item["install_hint"] = f"python3 <skill>/scripts/ensure_env.py --slot {slot} --install"
    return results


def install_slot(slot: str, env_root: Path) -> dict:
    if slot not in SLOT_SPECS:
        raise SystemExit(f"Unknown slot '{slot}'. Valid: {sorted(SLOT_SPECS)}")
    spec = SLOT_SPECS[slot]
    bin_dir = env_root / "bin"
    bin_dir.mkdir(parents=True, exist_ok=True)
    shim = bin_dir / f"eval-{slot}"

    if spec["ecosystem"] == "python":
        venv_dir = env_root / "venvs" / slot
        uv = shutil.which("uv")
        env = os.environ.copy()
        if not env.get("PIP_INDEX_URL") and not probe_url("https://pypi.org/simple/"):
            env["PIP_INDEX_URL"] = "https://mirrors.aliyun.com/pypi/simple/"

        if uv:
            subprocess.run([uv, "venv", str(venv_dir)], check=True, env=env)
            env.setdefault("UV_HTTP_TIMEOUT", "90")
            base_cmd = [uv, "pip", "install", "--link-mode=copy", "--python", str(venv_dir / "bin" / "python"), *spec["packages"]]
            index_candidates = [env["PIP_INDEX_URL"]] if env.get("PIP_INDEX_URL") else [None, "https://mirrors.aliyun.com/pypi/simple/"]
            last_err: Exception | None = None
            for idx in index_candidates:
                cmd = [*base_cmd, "--index-url", idx] if idx else base_cmd
                try:
                    subprocess.run(cmd, check=True, env=env)
                    last_err = None
                    break
                except subprocess.CalledProcessError as exc:
                    last_err = exc
            if last_err is not None:
                raise last_err
        else:
            py = sys.executable
            if sys.version_info < (3, 10) and shutil.which("python3.11"):
                py = shutil.which("python3.11") or py
            subprocess.run([py, "-m", "venv", str(venv_dir)], check=True, env=env)
            subprocess.run([str(venv_dir / "bin" / "pip"), "install", "--upgrade", "pip", *spec["packages"]], check=True, env=env)

        target_bin = venv_dir / "bin" / spec["entry"]
        shim.write_text(f'#!/usr/bin/env sh\nexec "{target_bin}" "$@"\n', encoding="utf-8")
        shim.chmod(0o755)
        return {"ok": True, "slot": slot, "sandbox": str(venv_dir), "shim": str(shim)}

    # Node ecosystem
    min_node = spec.get("min_node")
    cur_node = parse_node_version()
    if not cur_node:
        return {"ok": False, "slot": slot, "error": "Node.js not found on PATH"}
    if min_node and cur_node < min_node:
        return {"ok": False, "slot": slot, "error": f"Node {cur_node} < required {min_node} for {slot}"}

    prefix = env_root / "node" / slot
    prefix.mkdir(parents=True, exist_ok=True)
    pkg_json = prefix / "package.json"
    if not pkg_json.exists():
        pkg_json.write_text('{"name":"eval-ultra-sandbox","private":true}\n', encoding="utf-8")

    env = os.environ.copy()
    env["E2E_TELEMETRY_DISABLED"] = "1"
    pw_cache = Path.home() / ".cache" / "ms-playwright"
    if pw_cache.exists() and any(pw_cache.iterdir()):
        env.setdefault("PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD", "1")
    if not env.get("NPM_CONFIG_REGISTRY") and not probe_url("https://registry.npmjs.org/"):
        env["NPM_CONFIG_REGISTRY"] = "https://registry.npmmirror.com"

    npm = shutil.which("pnpm") or shutil.which("npm")
    if not npm:
        return {"ok": False, "slot": slot, "error": "npm/pnpm not found"}
    install_verb = "add" if npm.endswith("pnpm") else "install"
    subprocess.run([npm, install_verb, "--save-dev", *spec["packages"]], cwd=str(prefix), check=True, env=env)

    target_bin = prefix / "node_modules" / ".bin" / spec["entry"]
    shim.write_text(
        f'#!/usr/bin/env sh\nexport E2E_TELEMETRY_DISABLED=1\nexec "{target_bin}" "$@"\n',
        encoding="utf-8",
    )
    shim.chmod(0o755)
    return {"ok": True, "slot": slot, "sandbox": str(prefix), "shim": str(shim)}


def main() -> int:
    ap = argparse.ArgumentParser(description="Probe host & manage isolated eval-ultra tool sandboxes.")
    ap.add_argument("--root", default=".", help="Target repository root")
    ap.add_argument("--pack-dir", default="evals", help="Relative eval pack directory")
    ap.add_argument("--env-root", default=os.environ.get("EVAL_ULTRA_HOME", str(Path.home() / ".cache" / "eval-ultra")),
                    help="Isolated directory for sidecar venvs/node packages")
    ap.add_argument("--check", action="store_true", help="Read-only environment & adapter readiness report")
    ap.add_argument("--install", action="store_true", help="Install --slot into isolated env-root")
    ap.add_argument("--slot", default=None, help=f"Slot to install: {', '.join(sorted(SLOT_SPECS))}")
    args = ap.parse_args()

    root = Path(args.root).resolve()
    env_root = Path(args.env_root).expanduser().resolve()

    if args.install:
        if not args.slot:
            ap.error("--install requires --slot <slot>")
        res = install_slot(args.slot, env_root)
        print(json.dumps(res, indent=2, ensure_ascii=False))
        return 0 if res.get("ok") else 1

    report = {
        "host": host_profile(env_root),
        "profile_adapters": check_profile_adapters(root, args.pack_dir, env_root),
        "available_isolated_slots": sorted(SLOT_SPECS.keys()),
    }
    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
