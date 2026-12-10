# PROJECT.md

Project-specific paths, checks, contracts, and boundaries for `AGENTS.md` and `riff`.

## Workflow

- Primary branch: `main`
- Commit conventions: one logical intent per commit; verify before committing.

## Checks & Commands

- Typecheck / lint: `<command>`
- Unit tests: `<command>`
- Integration / E2E tests: `<command>`
- Build: `<command>`

## Contracts & Boundaries

- Protected paths (never weakened to pass checks): `.rsi/**`, `AGENTS.md`, `PROJECT.md`, `tests/**`
- Hard redlines (require explicit human approval): production release, destructive migrations, ACL/auth changes.
- Secrets: read only from environment variables or local `.env` (gitignored).

## Environment

- Local dev runtime: `<versions / services>`
- Optional research adapters (`damn`): set `EXA_API_KEY`, `TAVILY_API_KEY`, `BRAVE_API_KEY`, or `FIRECRAWL_API_KEY` in your shell environment as needed.

## Routes

- Core source: `src/`
- Tests: `tests/`
- Specs / decisions: `docs/`
