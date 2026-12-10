# Isolated Toolchain & Dependency Management（系统环境自动识别与零污染隔离安装）

`eval-ultra` governance scripts (`scripts/*.py`) use **100% Python 3.9+ standard library** and run anywhere with zero installation.
When a project needs external test/eval engines (`pytest`, `hypothesis`, `schemathesis`, `inspect-ai`, `e2e`, `@playwright/test`, `promptfoo`), **`scripts/ensure_env.py`** detects the OS/toolchain and installs them into an **isolated sandbox**—never polluting system Python, global npm, or the application's own production lockfile.

---

## 1. Isolation Architecture（三层零污染原则）

1. **Reuse Project-Native Runner First（优先复用项目自带环境）**：
   - If the target repo already has `<service>/.venv/bin/pytest` or `<ui>/node_modules/.bin/vitest` / `e2e`, `ensure_env.py` binds directly to them without downloading anything.
2. **Isolated Sidecar Sandbox for Missing Tools（缺失工具进独立沙箱）**：
   - Default location: `~/.cache/eval-ultra/venvs/<slot>` (Python) and `~/.cache/eval-ultra/node/<slot>` (Node), overridable via `EVAL_ULTRA_HOME` or `--env-root <repo>/.eval-ultra-env` (auto-gitignored).
   - **Never** runs `sudo pip`, `pip install --break-system-packages`, or edits the project's `package.json` / `pyproject.toml` unless the user explicitly asks to vendor a dependency.
3. **Auto-Detected Package Manager & Mirror Fallback（系统与网络自适应）**：
   - **OS / Arch**: Detects `Linux` / `Darwin` (macOS) / `Windows` and `x86_64` / `arm64` (`aarch64`).
   - **Python**: Prefers `uv venv` + `uv pip install --link-mode=copy` (fast, hardlink-safe across filesystems) → falls back to `python3 -m venv` + `pip`.
   - **Node**: Prefers `pnpm` → `npm` inside isolated prefix directory; sets `E2E_TELEMETRY_DISABLED=1` and `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` when host browsers already exist in `~/.cache/ms-playwright`.
   - **Network / Registry**: Probes default index with a 3s timeout; on timeout in restricted/CN networks, suggests or applies configured mirror (`PIP_INDEX_URL` / `NPM_CONFIG_REGISTRY`) without hardcoding private URLs.

---

## 2. Standard Commands（探测与按需安装命令）

- **Read-only probe (safe anytime, default in W0)**:
  ```bash
  python3 <skill>/scripts/ensure_env.py --root . --check
  ```
  Outputs JSON: OS/arch, available managers (`uv`, `python3`, `node`, `npm`), which profile adapters are already runnable (`ready: true`), and exact isolated install recipes for missing optional slots.

- **Isolated install for a specific slot (run when needed & authorized)**:
  ```bash
  # Examples:
  python3 <skill>/scripts/ensure_env.py --slot api-contract --install     # isolated schemathesis + httpx + pytest
  python3 <skill>/scripts/ensure_env.py --slot agent-eval --install       # isolated inspect-ai
  python3 <skill>/scripts/ensure_env.py --slot e2e-agentic --install      # isolated e2e + @e2e-dev/web
  python3 <skill>/scripts/ensure_env.py --slot security-redteam --install # isolated promptfoo
  ```
  Generates a ready-to-run shim at `<env_root>/bin/eval-<slot>` and prints its exact path.
