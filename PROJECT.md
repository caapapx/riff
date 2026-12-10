# PROJECT.md — riff

Repository facts, checks, commands, and boundaries for `riff`.

## Workflow

- Default branch: `master` (`https://github.com/caapapx/riff.git`).
- Zero runtime npm dependencies: `package.json` keeps only `typescript` and `@types/node` in `devDependencies`.
- Keep `./rsi` and `.rsi/lock.json` backward compatible across installed target repos.
- Every non-test runtime/skill file included in a release must be registered in `integration/release-files.json`.

## Checks & Commands

- Typecheck: `npm run typecheck`
- Runtime TS tests: `node --test runtime/test_*.mts`
- Runtime Python tests: `python3 -B -m unittest discover -s runtime -p 'test_*.py'`
- Distribution & contract tests: `python3 -B -m unittest discover -s scripts/RSI -p 'test_*.py'`
- Audit anti-patterns: `node runtime/audit.mts --json`
- Regenerate visual assets after editing `runtime/riff-mark.mts` or `runtime/riff-arch.mts`:
  - `node runtime/riff-mark.mts svg > assets/logo.svg`
  - `node runtime/riff-arch.mts > assets/architecture.svg`

## Boundaries

- Public repository: never commit internal hostnames, private IPs, credentials, or personal paths.
- External research adapters in `.agents/skills/damn` read optional keys strictly from user environment variables (`BRAVE_API_KEY`, `EXA_API_KEY`, `TAVILY_API_KEY`, `FIRECRAWL_API_KEY`).
- `.agents/skills/agentic-ui` ships only the portable core and visual methods (`library/methods/`); project-specific packs belong in target repositories.

## Routes

- CLI entry: `rsi`
- Release installer & lock manifest: `scripts/RSI/rsi_bundle.py`, `integration/release-files.json`
- Outer loop & governance runtime: `runtime/*.mts`, `runtime/*.py`
- Bundled skills: `.agents/skills/{rsi*,damn,eval-ultra,agentic-ui}/`
- Target project rule templates: `AGENTS.md`, `templates/PROJECT.md`
