import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { SharedBlackboard, resolveBlackboardPath } from './blackboard.mts'

export type AuditMode = 'all' | 'prompt' | 'harness'

export type AuditCategory =
  | 'boosters'
  | 'verification_ritual'
  | 'reasoning_scaffold'
  | 'mandatory_delegation'
  | 'redundant_intermediate_review'
  | 'cache_busting_prefix'
  | 'undersized_budget_or_hidden_clock'
  | 'open_harness_issues'

export type AuditSeverity = 'high' | 'medium' | 'low'

export type AuditFinding = {
  id: string
  category: AuditCategory
  severity: AuditSeverity
  surface: 'prompt' | 'harness' | 'blackboard'
  file: string
  line: number
  excerpt: string
  recommendation: string
}

export type AuditReport = {
  root: string
  mode: AuditMode
  scannedFiles: number
  score: number
  countsBySeverity: { high: number; medium: number; low: number }
  countsByCategory: Record<string, number>
  findings: AuditFinding[]
}

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '__pycache__', '.venv'])
const TEXT_EXTS = new Set(['.md', '.txt', '.toml', '.json', '.mts', '.ts', '.js', '.mjs', '.py'])

function collectTargets(root: string, mode: AuditMode, maxFiles: number): Array<{ path: string; surface: 'prompt' | 'harness' }> {
  const results: Array<{ path: string; surface: 'prompt' | 'harness' }> = []
  const seen = new Set<string>()

  const pushFile = (absPath: string, surface: 'prompt' | 'harness') => {
    if (results.length >= maxFiles || seen.has(absPath)) return
    try {
      const st = statSync(absPath)
      if (!st.isFile() || st.size > 512 * 1024) return
      seen.add(absPath)
      results.push({ path: absPath, surface })
    } catch {
      // skip unreadable files
    }
  }

  const walk = (dir: string, surface: 'prompt' | 'harness', skipTests: boolean, depth = 0) => {
    if (depth > 5 || results.length >= maxFiles || !existsSync(dir)) return
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>
    try {
      entries = readdirSync(dir, { withFileTypes: true, encoding: 'utf8' })
    } catch {
      return
    }
    for (const ent of entries) {
      if (results.length >= maxFiles) break
      if (SKIP_DIRS.has(ent.name)) continue
      const full = join(dir, ent.name)
      if (ent.isDirectory()) {
        walk(full, surface, skipTests, depth + 1)
      } else if (ent.isFile()) {
        if (skipTests && (ent.name.startsWith('test_') || ent.name.includes('.test.') || ent.name === 'audit.mts')) {
          continue
        }
        const dotIdx = ent.name.lastIndexOf('.')
        const ext = dotIdx >= 0 ? ent.name.slice(dotIdx) : ''
        if (TEXT_EXTS.has(ext)) {
          pushFile(full, surface)
        }
      }
    }
  }

  if (mode === 'all' || mode === 'prompt') {
    for (const topDoc of ['AGENTS.md', 'CLAUDE.md', 'PROJECT.md', 'GEMINI.md']) {
      pushFile(join(root, topDoc), 'prompt')
    }
    walk(join(root, '.agents', 'skills'), 'prompt', false)
    walk(join(root, '.agents', 'agents'), 'prompt', false)
    walk(join(root, '.claude'), 'prompt', false)
    walk(join(root, '.codex', 'agents'), 'prompt', false)
  }

  if (mode === 'all' || mode === 'harness') {
    walk(join(root, 'runtime'), 'harness', true)
    walk(join(root, 'scripts', 'RSI'), 'harness', true)
    walk(join(root, '.rsi'), 'harness', true)
  }

  return results
}

// Chinese patterns are kept so prompts written in Chinese are scanned too.
const BOOSTER_TOKEN_RE = /\b(?:IMPORTANT|CRITICAL|MUST|NEVER|ALWAYS|STRICTLY)\b|务必|严禁|必须|绝对不要/g
const RATIONALE_HINT_RE = /\b(?:because|reason|boundary|safety|prevent|risk|avoid)\b|原因|触发|边界|安全|防止|避免|风险|禁止原因/i
const VERIFICATION_RITUAL_RE =
  /\b(?:double[- ]check your work|re-?verify after every|always look up .* again|verify your work twice)\b|每次.*(?:重新确认|复核一遍)/i
const REASONING_SCAFFOLD_RE =
  /<brainstorm>|<thinking>|think out loud|dedicated think tool|chain[- ]of[- ]thought tags/i
const MANDATORY_DELEGATION_RE =
  /\b(?:always delegate|must delegate to (?:a |an )?\w* ?specialist|mandatory delegation|always spawn (?:a )?sub-?agent)\b|强制委派|必须拆成.*子代理/i
const INTERMEDIATE_REVIEW_RE =
  /\b(?:review every tool call|evaluate after every (?:step|stage|action)|audit every intermediate)\b|每一步.*审查/i
const PREFIX_ASSIGN_RE = /\b(?:systemPrompt|staticPrefix|promptPrefix)\s*[:=]\s*(?:[`'"[]|$)/i
const DYNAMIC_TOKEN_RE = /(?:Date\.now\(\)|new Date\(\)\.toISOString\(\)|randomUUID\(\))/
const COMMENT_LINE_RE = /^\s*(?:\/\/|\*|\/\*|#)/
const NEGATIVE_RATIONALE_RE = /\b(?:avoids?\s+mandatory|without\s+per-step|never\s+(?:force|mandate)|prohibit|ban|forbid)\b/i
const UNDERSIZED_TOKEN_BUDGET_RE = /\b(?:maxTokens|max_tokens|tokenBudget)\s*[:=]\s*(\d+)\b/g
const UNDERSIZED_TURN_BUDGET_RE = /\b(?:maxTurns|max_turns|maxSteps|max_steps)\s*[:=]\s*(\d+)\b/g

export function auditRepository(opts: { root: string; mode?: AuditMode; blackboardDb?: string; maxFiles?: number }): AuditReport {
  const root = resolve(opts.root || '.')
  const mode: AuditMode = opts.mode ?? 'all'
  const targets = collectTargets(root, mode, opts.maxFiles ?? 250)
  const findings: AuditFinding[] = []
  let seq = 0

  const addFinding = (item: Omit<AuditFinding, 'id'>) => {
    seq += 1
    findings.push({ id: `AUD-${String(seq).padStart(3, '0')}`, ...item })
  }

  for (const target of targets) {
    let raw: string
    try {
      raw = readFileSync(target.path, 'utf8')
    } catch {
      continue
    }
    const rel = relative(root, target.path) || basename(target.path)
    const lines = raw.split(/\r?\n/)

    if (target.surface === 'prompt') {
      let totalBoosters = 0
      let explainedBoosters = 0
      let firstStackedLine = 0
      let firstStackedExcerpt = ''

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        const matches = line.match(BOOSTER_TOKEN_RE)
        if (matches && matches.length > 0) {
          totalBoosters += matches.length
          if (RATIONALE_HINT_RE.test(line)) explainedBoosters += matches.length
          if (matches.length >= 2 && !RATIONALE_HINT_RE.test(line) && firstStackedLine === 0) {
            firstStackedLine = i + 1
            firstStackedExcerpt = line.trim().slice(0, 120)
          }
        }
        if (VERIFICATION_RITUAL_RE.test(line)) {
          addFinding({
            category: 'verification_ritual',
            severity: 'medium',
            surface: 'prompt',
            file: rel,
            line: i + 1,
            excerpt: line.trim().slice(0, 120),
            recommendation: 'Replace prescriptive verification rituals with clear completion criteria checked once at the end.',
          })
        }
        if (REASONING_SCAFFOLD_RE.test(line)) {
          addFinding({
            category: 'reasoning_scaffold',
            severity: 'medium',
            surface: 'prompt',
            file: rel,
            line: i + 1,
            excerpt: line.trim().slice(0, 120),
            recommendation: 'Remove manual brainstorm/think tags or tools when the model supports native thinking.',
          })
        }
        if (MANDATORY_DELEGATION_RE.test(line)) {
          addFinding({
            category: 'mandatory_delegation',
            severity: 'medium',
            surface: 'prompt',
            file: rel,
            line: i + 1,
            excerpt: line.trim().slice(0, 120),
            recommendation: 'Make sub-agent delegation optional and context-driven instead of mandatory.',
          })
        }
        if (INTERMEDIATE_REVIEW_RE.test(line)) {
          addFinding({
            category: 'redundant_intermediate_review',
            severity: 'high',
            surface: 'prompt',
            file: rel,
            line: i + 1,
            excerpt: line.trim().slice(0, 120),
            recommendation: 'Move evaluator checks from every intermediate step to a single completion check on the finished output.',
          })
        }
      }

      if (firstStackedLine > 0 || (totalBoosters >= 6 && explainedBoosters < Math.ceil(totalBoosters / 2))) {
        addFinding({
          category: 'boosters',
          severity: 'low',
          surface: 'prompt',
          file: rel,
          line: firstStackedLine || 1,
          excerpt: firstStackedExcerpt || `${totalBoosters} directive boosters found without explicit rationale`,
          recommendation: 'Trim stacked ALL-CAPS boosters; use model effort parameters and explain when/why kept rules apply.',
        })
      }
    } else {
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        const isComment = COMMENT_LINE_RE.test(line)
        const isNegativeRationale = NEGATIVE_RATIONALE_RE.test(line)

        if (!isComment && PREFIX_ASSIGN_RE.test(line)) {
          let windowText = line
          if (!DYNAMIC_TOKEN_RE.test(windowText) && !line.trimEnd().endsWith(';')) {
            const next1 = lines[i + 1] ?? ''
            const next2 = lines[i + 2] ?? ''
            windowText = [line, next1, !next1.trimEnd().endsWith(';') ? next2 : ''].filter(Boolean).join(' ')
          }
          const mDyn = DYNAMIC_TOKEN_RE.exec(windowText)
          if (mDyn) {
            addFinding({
              category: 'cache_busting_prefix',
              severity: 'high',
              surface: 'harness',
              file: rel,
              line: i + 1,
              excerpt: windowText.replace(/\s+/g, ' ').trim().slice(0, 120),
              recommendation: 'Keep static prompt prefix immutable at the front and move timestamps/UUIDs to the dynamic suffix.',
            })
          }
        }

        UNDERSIZED_TOKEN_BUDGET_RE.lastIndex = 0
        let mt: RegExpExecArray | null
        while ((mt = UNDERSIZED_TOKEN_BUDGET_RE.exec(line)) !== null) {
          const val = Number(mt[1])
          if (val > 0 && val < 4096) {
            addFinding({
              category: 'undersized_budget_or_hidden_clock',
              severity: 'medium',
              surface: 'harness',
              file: rel,
              line: i + 1,
              excerpt: line.trim().slice(0, 120),
              recommendation: `Avoid undersized fixed token budget (${val}); size for thinking/output variance and surface explicit resource signals.`,
            })
          }
        }
        UNDERSIZED_TURN_BUDGET_RE.lastIndex = 0
        while ((mt = UNDERSIZED_TURN_BUDGET_RE.exec(line)) !== null) {
          const val = Number(mt[1])
          if (val > 0 && val <= 3) {
            addFinding({
              category: 'undersized_budget_or_hidden_clock',
              severity: 'low',
              surface: 'harness',
              file: rel,
              line: i + 1,
              excerpt: line.trim().slice(0, 120),
              recommendation: `Very low turn/step cap (${val}) can cause premature handoff stops without real completion.`,
            })
          }
        }
        if (!isComment && !isNegativeRationale && MANDATORY_DELEGATION_RE.test(line)) {
          addFinding({
            category: 'mandatory_delegation',
            severity: 'medium',
            surface: 'harness',
            file: rel,
            line: i + 1,
            excerpt: line.trim().slice(0, 120),
            recommendation: 'Avoid hardcoding mandatory specialist delegation in harness code; gate by evaluateDelegationNeed().',
          })
        }
        if (!isComment && !isNegativeRationale && INTERMEDIATE_REVIEW_RE.test(line)) {
          addFinding({
            category: 'redundant_intermediate_review',
            severity: 'high',
            surface: 'harness',
            file: rel,
            line: i + 1,
            excerpt: line.trim().slice(0, 120),
            recommendation: 'Avoid invoking a reviewer model on every tool call; verify once on the completed candidate.',
          })
        }
      }
    }
  }

  if (mode === 'all' || mode === 'harness') {
    const bbPath = resolveBlackboardPath(root, opts.blackboardDb)
    if (existsSync(bbPath)) {
      const bb = new SharedBlackboard(bbPath)
      try {
        for (const issue of bb.listIssues({ status: 'open', limit: 25 })) {
          addFinding({
            category: 'open_harness_issues',
            severity: issue.category === 'credential' || issue.category === 'tool_failure' ? 'high' : 'medium',
            surface: 'blackboard',
            file: relative(root, bbPath) || bbPath,
            line: 1,
            excerpt: `[${issue.category}] ${issue.summary}`,
            recommendation: issue.detail || `Inspect and resolve harness issue ${issue.id} reported by ${issue.reporter}.`,
          })
        }
      } finally {
        bb.close()
      }
    }
  }

  const countsBySeverity = { high: 0, medium: 0, low: 0 }
  const countsByCategory: Record<string, number> = {}
  for (const f of findings) {
    countsBySeverity[f.severity] += 1
    countsByCategory[f.category] = (countsByCategory[f.category] ?? 0) + 1
  }
  const penalty = countsBySeverity.high * 12 + countsBySeverity.medium * 6 + countsBySeverity.low * 2
  const score = Math.max(0, 100 - penalty)

  return {
    root,
    mode,
    scannedFiles: targets.length,
    score,
    countsBySeverity,
    countsByCategory,
    findings,
  }
}

function isDirectCliRun(): boolean {
  if (!process.argv[1]) return false
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
  } catch {
    return false
  }
}

function runCli(): void {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      root: { type: 'string' },
      repo: { type: 'string' },
      mode: { type: 'string' },
      db: { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })

  if (values.help) {
    process.stdout.write(
      [
        'Usage: rsi audit [--root REPO] [--mode all|prompt|harness] [--db PATH] [--json]',
        'Inspects prompts, skills, harness code, and open blackboard friction for un-hobbling anti-patterns.',
      ].join('\n') + '\n',
    )
    return
  }

  const rawMode = values.mode
  const mode: AuditMode = rawMode === 'prompt' || rawMode === 'harness' ? rawMode : 'all'
  const report = auditRepository({
    root: values.root ?? values.repo ?? '.',
    mode,
    blackboardDb: values.db,
  })

  if (values.json) {
    process.stdout.write(`${JSON.stringify({ ok: true, ...report })}\n`)
    return
  }

  const lines = [
    `RSI Audit (${report.mode}) · ${report.root}`,
    `Score: ${report.score}/100 · Scanned: ${report.scannedFiles} files · Findings: ${report.findings.length} (high=${report.countsBySeverity.high}, medium=${report.countsBySeverity.medium}, low=${report.countsBySeverity.low})`,
  ]
  for (const f of report.findings) {
    lines.push(`- [${f.severity.toUpperCase()}] ${f.category} (${f.file}:${f.line}) :: ${f.excerpt}`)
    lines.push(`  -> ${f.recommendation}`)
  }
  if (report.findings.length === 0) {
    lines.push('- Clean: no un-hobbling anti-patterns detected.')
  }
  process.stdout.write(`${lines.join('\n')}\n`)
}

if (isDirectCliRun()) {
  runCli()
}
