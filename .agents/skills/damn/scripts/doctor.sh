#!/usr/bin/env bash
# damn toolchain doctor: probe → suggest → opt-in install → re-check.
# Never prints secret values. Default is probe-only (no install).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CODE_ROOT="$PWD"
JSON=0
SUGGEST=0
INSTALL=""
WRITE_PROFILE=""
QUIET=0

usage() {
  cat <<'EOF'
Usage: bash scripts/doctor.sh [options]

  (default)     Probe required/optional tools; exit 0 if required_local ok
  --json        Machine-readable summary on stdout
  --suggest     Print install / login hints for missing optionals
  --install charts
                Opt-in: pip install matplotlib numpy (optional_export only)
  --write-profile PATH
                Write CapabilityProfile-like JSON (no secrets) to PATH
  --code-root PATH
                Repository to probe for code indexes (default: cwd)
  --quiet       Less human chatter (still prints JSON if --json)

See references/toolchain-matrix.md and references/code-retrieval.md
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --json) JSON=1; shift ;;
    --suggest) SUGGEST=1; shift ;;
    --install)
      INSTALL="${2:-}"
      [[ -n "$INSTALL" ]] || { echo "error: --install needs charts" >&2; exit 2; }
      shift 2
      ;;
    --write-profile)
      WRITE_PROFILE="${2:-}"
      [[ -n "$WRITE_PROFILE" ]] || { echo "error: --write-profile needs PATH" >&2; exit 2; }
      shift 2
      ;;
    --code-root)
      CODE_ROOT="${2:-}"
      [[ -n "$CODE_ROOT" ]] || { echo "error: --code-root needs PATH" >&2; exit 2; }
      shift 2
      ;;
    --quiet) QUIET=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "error: unknown arg: $1" >&2; usage; exit 2 ;;
  esac
done

have_cmd() { command -v "$1" >/dev/null 2>&1; }

# key status: unset | set | invalid_shape (non-empty but suspiciously short)
key_status() {
  local name="$1" val="${!1-}"
  if [[ -z "${val}" ]]; then
    echo unset
  elif [[ ${#val} -lt 8 ]]; then
    echo invalid_shape
  else
    echo set
  fi
}

probe_python_mod() {
  python3 -c "import $1" >/dev/null 2>&1
}

log() { [[ "$QUIET" -eq 1 ]] || echo "$*"; }

# --- optional install (explicit only) ---
if [[ -n "$INSTALL" ]]; then
  case "$INSTALL" in
    charts)
      log "install: pip install matplotlib numpy"
      python3 -m pip install --user matplotlib numpy
      ;;
    *)
      echo "error: unsupported --install '$INSTALL' (only: charts)" >&2
      echo "hint: Agent Reach / search API keys are manual; see --suggest" >&2
      exit 2
      ;;
  esac
fi

# --- probes ---
PY=missing; have_cmd python3 && PY=ok
CURL=missing; have_cmd curl && CURL=ok
AR=missing
AR_DETAIL=""
if have_cmd agent-reach; then
  # Agent Reach >=1.6 prints JSON by default and rejects --json; keep old flag as fallback.
  if OUT="$(agent-reach doctor 2>/dev/null)" || OUT="$(agent-reach doctor --json 2>/dev/null)"; then
    AR=ok
    AR_DETAIL="doctor_json_ok"
  else
    AR=warn
    AR_DETAIL="binary_present_doctor_failed"
  fi
fi
GH=missing
GH_DETAIL=""
if have_cmd gh; then
  if gh auth status >/dev/null 2>&1; then
    GH=ok
    GH_DETAIL="authenticated"
  else
    GH=warn
    GH_DETAIL="installed_not_logged_in"
  fi
fi
FC=missing; have_cmd firecrawl && FC=ok
MPL=missing; [[ "$PY" == ok ]] && probe_python_mod matplotlib && probe_python_mod numpy && MPL=ok

# --- optional code retrieval (local, no credentials; probes CODE_ROOT indexes) ---
# Every probe is read-only. Index freshness gates whether hits may be cited as
# L1 evidence; see references/code-retrieval.md.
RG=missing; have_cmd rg && RG=ok
ZG=missing; ZG_INDEX=unavailable; ZG_DETAIL=""
if have_cmd zg; then
  ZG=ok
  if have_cmd timeout; then
    ZG_S="$(timeout 10 zg status "$CODE_ROOT" --check-ready 2>/dev/null)" && ZG_RC=0 || ZG_RC=$?
  else
    ZG_S="$(zg status "$CODE_ROOT" --check-ready 2>/dev/null)" && ZG_RC=0 || ZG_RC=$?
  fi
  if [[ "$ZG_RC" -eq 0 ]]; then
    ZG_INDEX=ready
    ZG_DETAIL="check_ready_ok"
  elif [[ "$ZG_RC" -eq 124 ]]; then
    ZG_INDEX=unknown
    ZG_DETAIL="status_timeout"
  else
    ZG_INDEX=needs_update
    # Best-effort detail line; never a hard gate on parsing this.
    while IFS= read -r line; do
      [[ "$line" == *"Workspace index"* ]] && { ZG_DETAIL="$(printf '%s' "$line" | tr -d '\r' | xargs 2>/dev/null || printf '%s' "$line")"; break; }
    done <<< "$ZG_S"
    [[ -n "$ZG_DETAIL" ]] || ZG_DETAIL="check_ready_failed"
  fi
  # Detail is tool-controlled text interpolated into a Python string literal below;
  # drop characters that could break JSON quoting.
  ZG_DETAIL="${ZG_DETAIL//\\/}"
  ZG_DETAIL="${ZG_DETAIL//\"/}"
fi

CG=missing; CG_INDEX=unavailable; CG_DETAIL=""
if have_cmd codegraph; then
  CG=ok
  if have_cmd timeout; then
    CG_S="$(timeout 10 codegraph status "$CODE_ROOT" --json 2>/dev/null)" && CG_RC=0 || CG_RC=$?
  else
    CG_S="$(codegraph status "$CODE_ROOT" --json 2>/dev/null)" && CG_RC=0 || CG_RC=$?
  fi
  if [[ "$CG_RC" -eq 0 && -n "$CG_S" ]]; then
    CG_PARSED="$(printf '%s' "$CG_S" | python3 -c '
import json, sys
try:
    d = json.load(sys.stdin)
except Exception as e:
    print("parse_error"); raise SystemExit(0)
if not d.get("initialized"):
    print("missing"); raise SystemExit(0)
p = d.get("pendingChanges") or {}
n = sum(int(p.get(k, 0) or 0) for k in ("added", "modified", "removed"))
print("stale" if n > 0 else "ready")
' 2>/dev/null)" || CG_PARSED="parse_error"
    case "$CG_PARSED" in
      ready)  CG_INDEX=ready;   CG_DETAIL="no_pending_changes" ;;
      stale)  CG_INDEX=stale;   CG_DETAIL="pending_changes" ;;
      missing) CG_INDEX=missing; CG_DETAIL="not_initialized" ;;
      *)      CG_INDEX=unknown; CG_DETAIL="status_unparseable" ;;
    esac
  elif [[ "$CG_RC" -eq 124 ]]; then
    CG_INDEX=unknown; CG_DETAIL="status_timeout"
  else
    CG_INDEX=unknown; CG_DETAIL="status_failed"
  fi
fi

BRAVE="$(key_status BRAVE_API_KEY)"
EXA="$(key_status EXA_API_KEY)"
TAVILY="$(key_status TAVILY_API_KEY)"
FCKEY="$(key_status FIRECRAWL_API_KEY)"

REQUIRED_OK=1
[[ "$PY" == ok && "$CURL" == ok ]] || REQUIRED_OK=0

TS="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"

profile_json() {
  python3 - <<PY
import json
print(json.dumps({
  "skill": "damn",
  "probed_at": "$TS",
  "root": "$ROOT",
  "required_local": {
    "python3": "$PY",
    "curl": "$CURL",
  },
  "required_host": {
    "agent_runtime": "host_assumed",
    "web_search_or_fetch": "host_assumed",
  },
  "optional_enhance": {
    "agent_reach": {"status": "$AR", "detail": "$AR_DETAIL"},
    "gh": {"status": "$GH", "detail": "$GH_DETAIL"},
    "firecrawl_cli": "$FC",
    "keys": {
      "BRAVE_API_KEY": "$BRAVE",
      "EXA_API_KEY": "$EXA",
      "TAVILY_API_KEY": "$TAVILY",
      "FIRECRAWL_API_KEY": "$FCKEY",
    },
  },
  "optional_export": {
    "matplotlib_numpy": "$MPL",
  },
  "code_retrieval": {
    "code_root": "$CODE_ROOT",
    "rg": "$RG",
    "zg": {"status": "$ZG", "index": "$ZG_INDEX", "detail": "$ZG_DETAIL"},
    "codegraph": {"status": "$CG", "index": "$CG_INDEX", "detail": "$CG_DETAIL"},
  },
  "required_local_ok": bool($REQUIRED_OK),
  "policy": "probe_default_no_auto_install_no_secret_echo_no_index_write",
}, ensure_ascii=False, indent=2))
PY
}

SUMMARY="$(profile_json)"

if [[ -n "$WRITE_PROFILE" ]]; then
  mkdir -p "$(dirname "$WRITE_PROFILE")"
  printf '%s\n' "$SUMMARY" >"$WRITE_PROFILE"
  log "wrote profile: $WRITE_PROFILE"
fi

if [[ "$JSON" -eq 1 ]]; then
  printf '%s\n' "$SUMMARY"
else
  log "damn doctor @ $TS"
  log "required_local:  python3=$PY  curl=$CURL  → ok=$REQUIRED_OK"
  log "required_host:   agent_runtime=host_assumed  web=host_assumed"
  log "optional:        agent-reach=$AR ($AR_DETAIL)  gh=$GH ($GH_DETAIL)  firecrawl=$FC  charts=$MPL"
  log "code retrieval:  rg=$RG  zg=$ZG(index=$ZG_INDEX)  codegraph=$CG(index=$CG_INDEX)  root=$CODE_ROOT"
  log "keys (presence): BRAVE=$BRAVE EXA=$EXA TAVILY=$TAVILY FIRECRAWL=$FCKEY"
  log "matrix: $ROOT/references/toolchain-matrix.md"
  log "code routing: $ROOT/references/code-retrieval.md"
fi

if [[ "$SUGGEST" -eq 1 ]]; then
  log ""
  log "suggestions (manual; damn will not run these unless you pass --install):"
  [[ "$PY" != ok ]] && log "  - install Python 3 (required_local)"
  [[ "$CURL" != ok ]] && log "  - install curl (required_local)"
  [[ "$AR" == missing ]] && log "  - install Agent Reach CLI, then: agent-reach doctor"
  [[ "$AR" == warn ]] && log "  - fix Agent Reach backends/login: agent-reach doctor"
  [[ "$GH" == missing ]] && log "  - brew install gh && gh auth login"
  [[ "$GH" == warn ]] && log "  - gh auth login"
  [[ "$FC" == missing ]] && log "  - install Firecrawl CLI if you want crawl/search adapters"
  [[ "$BRAVE" != set ]] && log "  - export BRAVE_API_KEY=…  (optional search adapter)"
  [[ "$EXA" != set ]] && log "  - export EXA_API_KEY=…  (optional)"
  [[ "$TAVILY" != set ]] && log "  - export TAVILY_API_KEY=…  (optional)"
  [[ "$FCKEY" != set && "$FC" == ok ]] && log "  - export FIRECRAWL_API_KEY=… or complete CLI login"
  [[ "$MPL" != ok ]] && log "  - bash scripts/doctor.sh --install charts"
  [[ "$RG" == missing ]] && log "  - install ripgrep (rg), e.g. 'cargo install ripgrep' / 'brew install ripgrep'; falls back to grep"
  if [[ "$ZG" == missing ]]; then
    log "  - semantic search: install 'npm i -g @zvec/zvec-grep' (~549MB) OR use host semantic MCP; damn does not auto-install"
  elif [[ "$ZG_INDEX" != ready ]]; then
    log "  - zg index for $CODE_ROOT is '$ZG_INDEX'; init/refresh with 'zg index' (user-run; damn never builds indexes)"
  fi
  if [[ "$CG" == missing ]]; then
    log "  - call graph: install 'npm i -g @colbymchenry/codegraph' (~283MB) OR use host code-graph MCP; damn does not auto-install"
  elif [[ "$CG_INDEX" != ready ]]; then
    log "  - codegraph index for $CODE_ROOT is '$CG_INDEX'; init with 'codegraph init' / sync with 'codegraph sync' (user-run)"
  fi
  log "  - code retrieval MCP in host (semantic/code-graph): preferred over local install; configure in Cursor Settings → MCP"
  log "  - host MCP (GitHub/Firecrawl/…): Cursor Settings → MCP → authenticate"
fi

if [[ "$REQUIRED_OK" -ne 1 ]]; then
  [[ "$JSON" -eq 1 ]] || log "FAIL: required_local incomplete"
  exit 1
fi
[[ "$JSON" -eq 1 ]] || log "PASS: required_local ok (optionals may still be missing)"
exit 0
