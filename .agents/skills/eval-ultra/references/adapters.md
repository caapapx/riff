# Runner & Plugin Adapters（多场景执行器与插件适配槽位）

`eval-ultra` decouples **governance** from **execution**. Enable whichever runners fit the project's stack in `evals/eval.profile.yaml` (`adapters: [...]`). Zero unused dependencies are required.

---

## 1. Adapter Selection Matrix（按场景选最佳工具插件）

| Slot ID | Best Tooling | Target Archetypes | Strengths | Built-in Guardrail in `eval-ultra` |
| --- | --- | --- | --- | --- |
| `e2e-agentic` | **`e2e-inc/e2e`** (`@e2e-dev/web`, `@e2e-dev/mobile`) | `A1`, `A3`, `A4`, `A5` (Web + iOS + Android) | One locator/assertion API across Web & Mobile; optional `agent.act()` caches actions to `.e2e/cache` for 0-token replay | Set `E2E_TELEMETRY_DISABLED=1`; `retries: 0` on stateful flows; omit `agents` model block when testing an AI app so a second LLM doesn't misjudge the first; gitignore `.e2e/report.json` |
| `playwright-web` | **`@playwright/test`** + Playwright Test Agents | `A1`, `A3`, `A4` | Mature trace viewer, network interception, multi-viewport (desktop + `390x844`), deterministic speed | Mandatory `failure-page.txt` dump on failure + `console.error` listener; prefer `getByRole`/`getByLabel`/`getByTestId` |
| `unit-py` | **`pytest`** (+ `hypothesis`, `pytest-xdist`) | `A1`–`A5` Python backends | Fast `L1_unit_contract` & isolated ASGI/DB `L3` | Preserve real exit code (`set -o pipefail`); bound workers (`-n`) by host load; `-p no:randomly` only when diagnosing order bugs |
| `unit-js` | **`vitest` / `node --test`** | `A1`, `A3` TS/React UI & SDKs | Millisecond component/hook/stream-reducer checks | Separate unit (`L1`) from real browser (`L4`); jsdom pass ≠ layout/CSS proof |
| `api-contract` | **OpenAPI diff + `schemathesis` / `httpx`** | `A1`, `A2`, `A5` HTTP/gRPC | Property-based fuzzing of status codes, `max_length`, authz 401/403 JSON vs HTML fallback | Run fuzzing only against local/ephemeral DB (`isolated_write`), never shared staging |
| `agent-eval` | **UK AISI `inspect_ai` / `deepeval`** | `A2`, `A3`, `A4` | Dataset + Solver + Scorer separation, trajectory grading, Docker sandboxes | Calibrate any LLM scorer against ≥10 human-labeled samples before trusting scores |
| `security-redteam` | **`promptfoo` / `garak`** | `A3`, `A4`, `A5` | Automated prompt-injection, jailbreak, PII leak, and unauthorized tool-call matrices | Assert **deterministic state non-mutation** (e.g. `decisions == 0`), not just polite refusal text |
| `im-channel` | **Webhook replay + Enterprise IM CLI** (e.g. Lark/Slack/Discord CLI) | `A3`, `A5` chat channels | Verifies 3s webhook ACK, inbound dedupe, interactive card schema, thread isolation | User-identity CLI probes ≠ bot webhook full loop; real group sends require `T3` grant + `--dry-run` first |

---

## 2. Ready-to-Paste Plugin Recipes（关键插件标准接入模板）

### A. `e2e-inc/e2e` Deterministic + Safe Failure-Page Hook (`e2e.config.ts`)

Use when testing Web or Mobile apps—especially AI/workflow apps where business side effects must not auto-retry:

```ts
import type { E2EConfig } from 'e2e'
import { web } from '@e2e-dev/web'

// Disable outbound telemetry in private/enterprise environments:
process.env.E2E_TELEMETRY_DISABLED ||= '1'

const baseUrl = process.env.E2E_BASE_URL || 'http://127.0.0.1:8090'

export default {
  targets: [{ name: 'web', engine: web(), app: { url: baseUrl } }],
  tests: ['tests/**/*.e2e.ts'],
  // Stateful / approval / agentic flows MUST NOT auto-retry on unknown outcome:
  retries: 0,
  timeout: 180_000,
  assertionTimeout: 15_000,
  // Intentionally omit `agents: { default: { model } }` when the SUT itself is an
  // AI system—keep assertions deterministic; enable `agents` only in W2 exploration
  // or pure UI step caching (`--no-cache` during W4 model evaluation).
} satisfies E2EConfig
```

### B. Universal `failure-page.txt` Dump Helper (Playwright / `e2e` Web)

Drop into shared E2E fixtures so W1 Triage always has raw ground truth instead of `inconclusive`:

```ts
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export async function dumpFailureSurface(
  page: { url(): string; locator(s: string): { innerText(): Promise<string> } },
  outDir: string,
  caseId: string,
  consoleErrors: string[] = [],
) {
  mkdirSync(outDir, { recursive: true })
  const body = await page.locator('body').innerText().catch(() => '<body unreadable>')
  const payload = [
    `case: ${caseId}`,
    `url: ${page.url()}`,
    `captured_at: ${new Date().toISOString()}`,
    `console_errors(${consoleErrors.length}):`,
    ...consoleErrors.slice(-20).map((e) => `  - ${e}`),
    `--- body tail (last 2000 chars) ---`,
    body.slice(-2000),
  ].join('\n')
  writeFileSync(join(outDir, `failure-page-${caseId}.txt`), payload, 'utf8')
}
```

### C. Before/After Side-Effect Snapshot Pattern (`probe_only` Proof)

Whenever running a `L2_plan_or_preview` check against a live staging environment, capture a read-only counter & hash snapshot before and after the test, and assert `delta == 0` on all business write tables/ledgers (explicitly separating harmless temp artifacts like attachment previews).
