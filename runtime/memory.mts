import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

export type LessonStatus = 'candidate' | 'promoted' | 'deprecated'

export type LessonRecord = {
  id: string
  repo: string
  fingerprint: string
  filePatterns: string[]
  errorSignature: string
  ruleText: string
  sourceSha: string
  hitCount: number
  recallCount: number
  lastVerifiedAt: string
  status: LessonStatus
  createdAt: string
  updatedAt: string
}

export type RetainLessonInput = {
  id?: string
  repo?: string
  fingerprint?: string
  filePatterns?: readonly string[]
  errorSignature?: string
  ruleText: string
  sourceSha?: string
  hitCount?: number
  recallCount?: number
  lastVerifiedAt?: string
  status?: LessonStatus
  incrementOnDuplicate?: boolean
}

export type RetainLessonResult = LessonRecord & {
  deduplicated: boolean
}

export type CompoundMemoryStoreOptions = {
  forceDisableFts5?: boolean
}

export type IngestBlackboardOptions = {
  bbDbPath?: string
}

export type IngestBlackboardResult = {
  dbPath: string
  found: boolean
  issuesRead: number
  entriesRead: number
  ingested: number
  deduplicated: number
  skipped: number
  lessonIds: string[]
}

export type RecallOptions = {
  repo?: string
  paths?: readonly string[]
  filePaths?: readonly string[]
  errorSignature?: string
  maxChars?: number
  maxItems?: number
  includeDeprecated?: boolean
  minScore?: number
}

export type RecalledLesson = LessonRecord & {
  score: number
  snippet: string
}

export type RecallResult = {
  query: string
  mode: 'fts5' | 'fallback_bm25'
  items: RecalledLesson[]
  totalChars: number
  truncated: boolean
  text: string
}

export type CompileOptions = {
  repo?: string
  minHits?: number
  maxChars?: number
  maxPatches?: number
  includePromoted?: boolean
}

export type CompiledSkillPatch = {
  id: string
  repo: string
  groupKey: string
  lessonIds: string[]
  fingerprints: string[]
  totalHits: number
  filePatterns: string[]
  charCount: number
  patchText: string
  ratchetCandidate: {
    kind: 'skill_patch'
    content: string
    bytes: number
    sourceLessonIds: string[]
    targetRepo: string
  }
}

export type CompileResult = {
  minHits: number
  maxChars: number
  patchCount: number
  patches: CompiledSkillPatch[]
}

export type PruneOptions = {
  ttlDays?: number
  nowIso?: string
  repo?: string
  checkDiskPaths?: boolean
  dryRun?: boolean
}

export type PrunedEntryInfo = {
  id: string
  fingerprint: string
  repo: string
  reason: 'ttl_expired' | 'deleted_repo_path' | 'both'
}

export type PruneResult = {
  ttlDays: number
  cutoffIso: string
  dryRun: boolean
  prunedCount: number
  ttlPrunedCount: number
  deletedPathPrunedCount: number
  pruned: PrunedEntryInfo[]
}

export type MemoryStats = {
  dbPath: string
  ftsAvailable: boolean
  totalLessons: number
  byStatus: {
    candidate: number
    promoted: number
    deprecated: number
  }
  byRepo: Record<string, number>
  totalHits: number
  totalRecalls: number
  procedural?: {
    totalPatches: number
    mountedPatches: number
    candidatePatches: number
    disabledPatches: number
    rolledBackPatches: number
  }
  semanticTaste?: {
    totalPreferences: number
    activePreferences: number
    retiredPreferences: number
  }
}

export const SKILL_PATCH_STATUSES = ['candidate', 'mounted', 'disabled', 'rolled_back'] as const
export type SkillPatchStatus = (typeof SKILL_PATCH_STATUSES)[number]

export type ContrastiveTrajectorySample = {
  id?: string
  repo?: string
  score: number
  errorSignature?: string
  ruleText?: string
  summary?: string
  filePatterns?: readonly string[]
  sourceSha?: string
  groupKey?: string
}

export type ExtractProceduralOptions = {
  minGroupSize?: number
  minMeanScoreGap?: number
  highThreshold?: number
  lowThreshold?: number
  repo?: string
  maxChars?: number
}

export type SkillPatchRecord = {
  id: string
  repo: string
  groupKey: string
  title: string
  patchText: string
  filePatterns: string[]
  sourceLessonIds: string[]
  highMean: number
  lowMean: number
  scoreGap: number
  abVerified: boolean
  abDelta: number
  abSummary: Record<string, unknown>
  status: SkillPatchStatus
  mountedAt: string | null
  rolledBackAt: string | null
  rollbackReason: string | null
  createdAt: string
  updatedAt: string
}

export type ExtractProceduralResult = {
  eligible: boolean
  reason: 'extracted' | 'insufficient_samples' | 'insufficient_score_gap'
  highCount: number
  lowCount: number
  highMean: number
  lowMean: number
  gap: number
  retained: RetainLessonResult[]
  patches: SkillPatchRecord[]
}

export type PairedAbCase = {
  caseId?: string
  baselineScore: number
  treatmentScore: number
  regression?: boolean
  note?: string
}

export type VerifyPatchAbResult = {
  patch: SkillPatchRecord
  passed: boolean
  reason: string
  cases: number
  regressions: number
  meanDelta: number
  minDelta: number
}

export type RecallMountedPatchesOptions = {
  repo?: string
  paths?: readonly string[]
  query?: string
  maxChars?: number
  maxItems?: number
}

export type RecalledSkillPatch = SkillPatchRecord & {
  score: number
}

export type RecallMountedPatchesResult = {
  mode: 'fts5' | 'fallback_index'
  items: RecalledSkillPatch[]
  totalChars: number
  truncated: boolean
  text: string
}

export const TASTE_DOMAINS = ['ui', 'architecture', 'code_style', 'copy', 'workflow', 'general'] as const
export type TasteDomain = (typeof TASTE_DOMAINS)[number]

export type TastePreferenceStatus = 'active' | 'retired'

export type TastePreferenceRecord = {
  id: string
  repo: string
  domain: TasteDomain
  preferredPattern: string
  antiPattern: string
  rationale: string
  sourceCardId: string
  evidenceCount: number
  confidence: number
  status: TastePreferenceStatus
  createdAt: string
  updatedAt: string
}

export type TasteSelectionInput = {
  repo?: string
  domain?: TasteDomain
  chosenLabel: string
  rejectedLabels?: readonly string[]
  chosenSummary?: string
  rejectedSummaries?: readonly string[]
  annotation?: string
  cardId?: string
}

export type RecordTasteSelectionResult = {
  records: TastePreferenceRecord[]
  anchors: string[]
  antiExamples: string[]
}

export type RecallTasteOptions = {
  repo?: string
  domain?: TasteDomain
  query?: string
  maxItems?: number
  maxChars?: number
}

export type RecallTasteResult = {
  items: TastePreferenceRecord[]
  anchors: string[]
  antiExamples: string[]
  totalChars: number
  truncated: boolean
  text: string
}

type SkillPatchRow = {
  id: string
  repo: string
  group_key: string
  title: string
  patch_text: string
  file_patterns_json: string
  source_lesson_ids_json: string
  high_mean: number
  low_mean: number
  score_gap: number
  ab_verified: number
  ab_delta: number
  ab_summary_json: string
  status: string
  mounted_at: string | null
  rolled_back_at: string | null
  rollback_reason: string | null
  created_at: string
  updated_at: string
}

type TastePreferenceRow = {
  id: string
  repo: string
  domain: string
  preferred_pattern: string
  anti_pattern: string
  rationale: string
  source_card_id: string
  evidence_count: number
  confidence: number
  status: string
  created_at: string
  updated_at: string
}

type LessonRow = {
  id: string
  repo: string
  fingerprint: string
  file_patterns_json: string
  error_signature: string
  rule_text: string
  source_sha: string
  hit_count: number
  recall_count: number
  last_verified_at: string
  status: string
  created_at: string
  updated_at: string
}

const DEFAULT_MAX_PATCH_CHARS = 1600
const DEFAULT_RECALL_MAX_CHARS = 2400
const DEFAULT_RECALL_MAX_ITEMS = 10
const DEFAULT_TTL_DAYS = 30
const MS_PER_DAY = 86_400_000

function expandHomePath(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === '~') return homedir()
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(homedir(), trimmed.slice(2))
  }
  return trimmed
}

export function resolveMemoryDbPath(explicitDb?: string, env: NodeJS.ProcessEnv = process.env): string {
  if (explicitDb && explicitDb.trim()) {
    const expanded = expandHomePath(explicitDb)
    return expanded === ':memory:' ? expanded : resolve(expanded)
  }
  const fromEnv = env.RSI_MEMORY_DB?.trim()
  if (fromEnv) {
    const expanded = expandHomePath(fromEnv)
    return expanded === ':memory:' ? expanded : resolve(expanded)
  }
  return join(homedir(), '.local', 'share', 'rsi', 'memory', 'compound-memory.sqlite3')
}

export function resolveRepoBlackboardPath(repoRoot: string, explicitDb?: string): string {
  if (explicitDb && explicitDb.trim()) {
    const raw = expandHomePath(explicitDb)
    return isAbsolute(raw) ? raw : resolve(repoRoot, raw)
  }
  const direct = join(repoRoot, '.git', 'rsi-blackboard.sqlite3')
  if (existsSync(direct)) return direct
  const safeRoot = existsSync(repoRoot) ? repoRoot : process.cwd()
  try {
    const rawCommon = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd: safeRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    if (rawCommon) {
      const commonDir = isAbsolute(rawCommon) ? rawCommon : resolve(safeRoot, rawCommon)
      return join(commonDir, 'rsi-blackboard.sqlite3')
    }
  } catch {
    // Non-git temp dirs fall back to <repoRoot>/.git/rsi-blackboard.sqlite3
  }
  return direct
}

function normalizeStringList(items: readonly string[] | undefined): string[] {
  if (!Array.isArray(items)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of items) {
    const cleaned = String(raw ?? '').trim().replace(/\\/g, '/')
    if (!cleaned || seen.has(cleaned)) continue
    seen.add(cleaned)
    out.push(cleaned)
  }
  return out
}

function parseJsonStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? normalizeStringList(parsed.map(x => String(x))) : []
  } catch {
    return []
  }
}

function normalizeStatus(raw: unknown): LessonStatus {
  if (raw === 'promoted' || raw === 'deprecated' || raw === 'candidate') return raw
  return 'candidate'
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function computeLessonFingerprint(input: {
  repo: string
  errorSignature: string
  ruleText: string
  filePatterns: readonly string[]
}): string {
  const canonical = JSON.stringify({
    repo: input.repo.trim(),
    errorSignature: input.errorSignature.trim().toLowerCase(),
    ruleText: input.ruleText.trim().replace(/\s+/g, ' '),
    filePatterns: [...input.filePatterns].map(p => p.toLowerCase()).sort(),
  })
  return `fp-${sha256Hex(canonical).slice(0, 24)}`
}

function rowToLesson(row: LessonRow): LessonRecord {
  return {
    id: row.id,
    repo: row.repo,
    fingerprint: row.fingerprint,
    filePatterns: parseJsonStringArray(row.file_patterns_json),
    errorSignature: row.error_signature,
    ruleText: row.rule_text,
    sourceSha: row.source_sha,
    hitCount: Number(row.hit_count),
    recallCount: Number(row.recall_count),
    lastVerifiedAt: row.last_verified_at,
    status: normalizeStatus(row.status),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function normalizePatchStatus(raw: unknown): SkillPatchStatus {
  if (raw === 'mounted' || raw === 'disabled' || raw === 'rolled_back' || raw === 'candidate') {
    return raw
  }
  return 'candidate'
}

function normalizeTasteDomain(raw: unknown): TasteDomain {
  if (
    raw === 'ui' ||
    raw === 'architecture' ||
    raw === 'code_style' ||
    raw === 'copy' ||
    raw === 'workflow' ||
    raw === 'general'
  ) {
    return raw
  }
  return 'general'
}

function normalizeTasteStatus(raw: unknown): TastePreferenceStatus {
  return raw === 'retired' ? 'retired' : 'active'
}

function parseJsonRecord(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return {}
  } catch {
    return {}
  }
}

function rowToSkillPatch(row: SkillPatchRow): SkillPatchRecord {
  return {
    id: row.id,
    repo: row.repo,
    groupKey: row.group_key,
    title: row.title,
    patchText: row.patch_text,
    filePatterns: parseJsonStringArray(row.file_patterns_json),
    sourceLessonIds: parseJsonStringArray(row.source_lesson_ids_json),
    highMean: Number(row.high_mean),
    lowMean: Number(row.low_mean),
    scoreGap: Number(row.score_gap),
    abVerified: Number(row.ab_verified) === 1,
    abDelta: Number(row.ab_delta),
    abSummary: parseJsonRecord(row.ab_summary_json),
    status: normalizePatchStatus(row.status),
    mountedAt: row.mounted_at ?? null,
    rolledBackAt: row.rolled_back_at ?? null,
    rollbackReason: row.rollback_reason ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function rowToTastePreference(row: TastePreferenceRow): TastePreferenceRecord {
  return {
    id: row.id,
    repo: row.repo,
    domain: normalizeTasteDomain(row.domain),
    preferredPattern: row.preferred_pattern,
    antiPattern: row.anti_pattern,
    rationale: row.rationale,
    sourceCardId: row.source_card_id,
    evidenceCount: Number(row.evidence_count),
    confidence: Number(row.confidence),
    status: normalizeTasteStatus(row.status),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

const HAN_RUN_RE = /\p{Script=Han}+/gu
const HAN_CHAR_RE = /\p{Script=Han}/u
const TOKEN_RE = /[\p{Script=Han}a-z0-9_]+/gu
const FTS_SCHEMA_VERSION = '2'

export function cjkBigramize(text: string): string {
  const raw = String(text ?? '')
  if (!raw.trim()) return ''
  return raw
    .replace(HAN_RUN_RE, run => {
      if (run.length === 1) return ` ${run} `
      const bigrams: string[] = []
      for (let i = 0; i < run.length - 1; i += 1) {
        bigrams.push(run.slice(i, i + 2))
      }
      return ` ${bigrams.join(' ')} `
    })
    .replace(/\s+/g, ' ')
    .trim()
}

function tokenize(text: string): string[] {
  const expanded = cjkBigramize(text)
  const matches = expanded.toLowerCase().match(TOKEN_RE)
  if (!matches) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const tok of matches) {
    if (tok.length < 2 && !/^\d+$/.test(tok) && !HAN_CHAR_RE.test(tok)) continue
    if (!seen.has(tok)) {
      seen.add(tok)
      out.push(tok)
    }
  }
  return out
}

function tokenizeAllWithDuplicates(text: string): string[] {
  const expanded = cjkBigramize(text)
  return expanded.toLowerCase().match(TOKEN_RE) ?? []
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.trim().replace(/\\/g, '/').replace(/^\.\//, '')
  let regexStr = '^'
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regexStr += '(?:.*/)?'
          i += 2
        } else {
          regexStr += '.*'
          i += 1
        }
      } else {
        regexStr += '[^/]*'
      }
    } else if (ch === '?') {
      regexStr += '[^/]'
    } else {
      regexStr += escapeRegExp(ch)
    }
  }
  regexStr += '$'
  return new RegExp(regexStr, 'i')
}

function pathMatchesPattern(candidatePath: string, pattern: string): boolean {
  const normPath = candidatePath.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
  const normPat = pattern.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
  if (!normPath || !normPat) return false
  if (normPath.toLowerCase() === normPat.toLowerCase()) return true
  if (normPath.toLowerCase().endsWith(`/${normPat.toLowerCase()}`)) return true
  if (normPat.includes('*') || normPat.includes('?')) {
    const re = globToRegExp(normPat)
    if (re.test(normPath) || re.test(basename(normPath))) return true
  }
  if (!normPat.includes('/') && basename(normPath).toLowerCase() === normPat.toLowerCase()) return true
  return false
}

function isConcretePath(pattern: string): boolean {
  return !/[*?[\]{}]/.test(pattern)
}

function extractFilePathsFromText(text: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const re = /(?:^|[\s`"'(])([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+\.[A-Za-z0-9]+)(?=$|[\s`"',:)])/g
  for (const m of text.matchAll(re)) {
    const candidate = m[1]?.trim()
    if (!candidate || candidate.startsWith('http://') || candidate.startsWith('https://')) continue
    if (!seen.has(candidate)) {
      seen.add(candidate)
      out.push(candidate)
    }
  }
  return out
}

function buildFtsQuery(tokens: readonly string[]): string {
  if (tokens.length === 0) return ''
  return tokens.map(t => `"${t.replace(/"/g, '')}"*`).join(' OR ')
}

function formatRecallSnippet(lesson: LessonRecord): string {
  const sig = lesson.errorSignature ? `[${lesson.errorSignature}] ` : ''
  const files = lesson.filePatterns.length > 0 ? ` (${lesson.filePatterns.slice(0, 3).join(', ')})` : ''
  return `- (${lesson.status}, hits=${lesson.hitCount}) ${sig}${lesson.ruleText}${files}`
}

function computeBm25LikeScore(
  queryTokens: readonly string[],
  docTokens: readonly string[],
  avgDocLen: number,
  docFreqs: ReadonlyMap<string, number>,
  totalDocs: number,
): number {
  if (queryTokens.length === 0 || docTokens.length === 0 || totalDocs === 0) return 0
  const k1 = 1.2
  const b = 0.75
  const tf = new Map<string, number>()
  for (const tok of docTokens) {
    tf.set(tok, (tf.get(tok) ?? 0) + 1)
  }
  const safeAvgLen = Math.max(1, avgDocLen)
  let score = 0
  for (const qt of queryTokens) {
    const freq = tf.get(qt) ?? 0
    if (freq === 0) continue
    const df = docFreqs.get(qt) ?? 0
    const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5))
    const denom = freq + k1 * (1 - b + (b * docTokens.length) / safeAvgLen)
    score += idf * ((freq * (k1 + 1)) / denom)
  }
  return score
}

function truncateToMaxChars(text: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  if (text.length <= maxChars) return text
  if (maxChars <= 3) return text.slice(0, maxChars)
  return `${text.slice(0, maxChars - 3).trimEnd()}...`
}

function deriveGroupKey(lesson: LessonRecord): string {
  if (lesson.errorSignature.trim()) {
    const head = lesson.errorSignature.trim().split(/[:\n]/)[0]?.trim()
    if (head) return head.toLowerCase().slice(0, 64)
  }
  if (lesson.filePatterns.length > 0) {
    const first = lesson.filePatterns[0]
    const dir = dirname(first)
    return dir && dir !== '.' ? dir.toLowerCase() : first.toLowerCase()
  }
  const toks = tokenize(lesson.ruleText).slice(0, 3)
  return toks.length > 0 ? toks.join('-') : 'general'
}

function renderPatchBody(
  repo: string,
  groupKey: string,
  lessons: readonly LessonRecord[],
  maxChars: number,
): { text: string; included: LessonRecord[] } {
  const safeMax = Math.max(120, Math.min(DEFAULT_MAX_PATCH_CHARS, maxChars))
  const headerLines = [
    `## Candidate Skill Patch: ${groupKey}`,
    `repo: ${repo || 'global'}`,
    '',
    '### Guardrails',
  ]
  const header = headerLines.join('\n')
  const included: LessonRecord[] = []
  const bullets: string[] = []

  const buildFooter = (selected: readonly LessonRecord[]): string => {
    const patterns = normalizeStringList(selected.flatMap(l => l.filePatterns)).slice(0, 6)
    const ids = selected.map(l => l.id)
    const totalHits = selected.reduce((sum, l) => sum + l.hitCount, 0)
    const lines = ['', `hits: ${totalHits} | lessons: ${ids.join(',')}`]
    if (patterns.length > 0) lines.push(`paths: ${patterns.join(', ')}`)
    return lines.join('\n')
  }

  for (const lesson of lessons) {
    const sigPrefix = lesson.errorSignature ? `[${lesson.errorSignature}] ` : ''
    const rawRule = lesson.ruleText.replace(/\s+/g, ' ').trim()
    const bullet = `- ${sigPrefix}${rawRule}`
    const candidateSelected = [...included, lesson]
    const candidateText = [header, ...bullets, bullet, buildFooter(candidateSelected)].join('\n')
    if (candidateText.length <= safeMax) {
      included.push(lesson)
      bullets.push(bullet)
      continue
    }
    if (included.length === 0) {
      const footer = buildFooter([lesson])
      const overhead = header.length + footer.length + 4
      const avail = Math.max(24, safeMax - overhead)
      const trimmedBullet = truncateToMaxChars(bullet, avail)
      const singleText = truncateToMaxChars([header, trimmedBullet, footer].join('\n'), safeMax)
      included.push(lesson)
      return { text: singleText, included }
    }
    break
  }

  const finalText = truncateToMaxChars([header, ...bullets, buildFooter(included)].join('\n'), safeMax)
  return { text: finalText, included }
}

function extractBlackboardEntryFields(row: {
  id: string
  topic: string
  kind: string
  author: string
  candidate_sha: string
  payload_json: string
  created_at_iso: string
}): { ruleText: string; errorSignature: string; filePatterns: string[]; status: LessonStatus } {
  let payload: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(row.payload_json)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      payload = parsed as Record<string, unknown>
    }
  } catch {
    payload = { raw: row.payload_json }
  }

  const pickStr = (...keys: string[]): string => {
    for (const k of keys) {
      const v = payload[k]
      if (typeof v === 'string' && v.trim()) return v.trim()
    }
    return ''
  }

  const mainText = pickStr('ruleText', 'rule', 'invariant', 'decision', 'finding', 'summary', 'message', 'reason', 'title')
  const detailText = pickStr('detail', 'details', 'description', 'rationale', 'note')
  let ruleText = mainText
  if (detailText && detailText !== mainText) {
    ruleText = mainText ? `${mainText}\n${detailText}` : detailText
  }
  if (!ruleText) {
    ruleText = `[${row.kind}:${row.topic}] ${JSON.stringify(payload)}`
  }

  const errorSignature = pickStr('errorSignature', 'error_signature', 'error', 'category') || `${row.kind}:${row.topic}`
  const rawPatterns: string[] = []
  for (const key of ['filePatterns', 'file_patterns', 'files', 'paths']) {
    const v = payload[key]
    if (Array.isArray(v)) {
      for (const item of v) {
        if (typeof item === 'string' && item.trim()) rawPatterns.push(item.trim())
      }
    } else if (typeof v === 'string' && v.trim()) {
      rawPatterns.push(v.trim())
    }
  }
  const ref = pickStr('evidenceRef', 'evidence_ref', 'file', 'path')
  if (ref && !ref.startsWith('http://') && !ref.startsWith('https://')) rawPatterns.push(ref)
  for (const extracted of extractFilePathsFromText(ruleText)) rawPatterns.push(extracted)

  const status = payload.status === 'promoted' ? 'promoted' : 'candidate'
  return {
    ruleText,
    errorSignature,
    filePatterns: normalizeStringList(rawPatterns),
    status,
  }
}

export class CompoundMemoryStore {
  readonly dbPath: string
  readonly ftsAvailable: boolean
  #db: DatabaseSync

  constructor(dbPath: string = resolveMemoryDbPath(), options: CompoundMemoryStoreOptions = {}) {
    this.dbPath = dbPath
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true })
    }
    this.#db = new DatabaseSync(dbPath)
    if (dbPath !== ':memory:') {
      this.#db.exec('PRAGMA journal_mode = WAL;')
    }
    this.#db.exec('PRAGMA busy_timeout = 5000;')
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS lessons (
        id TEXT PRIMARY KEY,
        repo TEXT NOT NULL,
        fingerprint TEXT NOT NULL UNIQUE,
        file_patterns_json TEXT NOT NULL,
        error_signature TEXT NOT NULL,
        rule_text TEXT NOT NULL,
        source_sha TEXT NOT NULL,
        hit_count INTEGER NOT NULL DEFAULT 1,
        recall_count INTEGER NOT NULL DEFAULT 0,
        last_verified_at TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_lessons_status_repo ON lessons(status, repo);
      CREATE INDEX IF NOT EXISTS idx_lessons_hits ON lessons(hit_count DESC, last_verified_at DESC);

      CREATE TABLE IF NOT EXISTS ingested_sources (
        source_key TEXT PRIMARY KEY,
        content_hash TEXT NOT NULL,
        lesson_id TEXT NOT NULL,
        ingested_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS skill_patches (
        id TEXT PRIMARY KEY,
        repo TEXT NOT NULL,
        group_key TEXT NOT NULL,
        title TEXT NOT NULL,
        patch_text TEXT NOT NULL,
        file_patterns_json TEXT NOT NULL,
        source_lesson_ids_json TEXT NOT NULL,
        high_mean REAL NOT NULL DEFAULT 0,
        low_mean REAL NOT NULL DEFAULT 0,
        score_gap REAL NOT NULL DEFAULT 0,
        ab_verified INTEGER NOT NULL DEFAULT 0,
        ab_delta REAL NOT NULL DEFAULT 0,
        ab_summary_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'candidate',
        mounted_at TEXT,
        rolled_back_at TEXT,
        rollback_reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_skill_patches_status_repo ON skill_patches(status, repo);

      CREATE TABLE IF NOT EXISTS skill_patch_terms (
        patch_id TEXT NOT NULL,
        term TEXT NOT NULL,
        PRIMARY KEY (patch_id, term)
      );
      CREATE INDEX IF NOT EXISTS idx_skill_patch_terms_term ON skill_patch_terms(term);

      CREATE TABLE IF NOT EXISTS taste_preferences (
        id TEXT PRIMARY KEY,
        repo TEXT NOT NULL,
        domain TEXT NOT NULL,
        preferred_pattern TEXT NOT NULL,
        anti_pattern TEXT NOT NULL,
        rationale TEXT NOT NULL,
        source_card_id TEXT NOT NULL,
        evidence_count INTEGER NOT NULL DEFAULT 1,
        confidence REAL NOT NULL DEFAULT 0.6,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_taste_status_repo_domain ON taste_preferences(status, repo, domain);
    `)

    this.ftsAvailable = options.forceDisableFts5 ? false : this.#probeAndInitFts5()
    if (this.ftsAvailable) {
      this.#migrateOrBackfillFts5()
    }
    this.#backfillPatchTerms()
  }

  #probeAndInitFts5(): boolean {
    try {
      this.#db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS lessons_fts USING fts5(
          id UNINDEXED,
          repo,
          fingerprint,
          file_patterns,
          error_signature,
          rule_text,
          tokenize='unicode61'
        );
        CREATE VIRTUAL TABLE IF NOT EXISTS skill_patches_fts USING fts5(
          id UNINDEXED,
          repo,
          group_key,
          title,
          file_patterns,
          patch_text,
          tokenize='unicode61'
        );
      `)
      return true
    } catch {
      return false
    }
  }

  #migrateOrBackfillFts5(): void {
    const verRow = this.#db
      .prepare("SELECT value FROM meta WHERE key = 'fts_version'")
      .get() as { value: string } | undefined

    if (verRow?.value !== FTS_SCHEMA_VERSION) {
      this.#db.exec('BEGIN IMMEDIATE')
      try {
        this.#db.exec('DELETE FROM lessons_fts')
        this.#backfillFts5()
        this.#db
          .prepare(
            `INSERT INTO meta (key, value) VALUES ('fts_version', ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          )
          .run(FTS_SCHEMA_VERSION)
        this.#db.exec('COMMIT')
      } catch (err) {
        this.#db.exec('ROLLBACK')
        throw err
      }
      return
    }
    this.#backfillFts5()
  }

  #backfillFts5(): void {
    const missing = this.#db
      .prepare(
        `SELECT l.id, l.repo, l.fingerprint, l.file_patterns_json, l.error_signature, l.rule_text
         FROM lessons l
         WHERE NOT EXISTS (SELECT 1 FROM lessons_fts f WHERE f.id = l.id)`,
      )
      .all() as Array<{
      id: string
      repo: string
      fingerprint: string
      file_patterns_json: string
      error_signature: string
      rule_text: string
    }>
    if (missing.length === 0) return
    const insertFts = this.#db.prepare(
      `INSERT INTO lessons_fts (id, repo, fingerprint, file_patterns, error_signature, rule_text)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    for (const row of missing) {
      const patterns = parseJsonStringArray(row.file_patterns_json).join(' ')
      insertFts.run(
        row.id,
        cjkBigramize(row.repo),
        row.fingerprint,
        cjkBigramize(patterns),
        cjkBigramize(row.error_signature),
        cjkBigramize(row.rule_text),
      )
    }
  }

  #syncFtsRow(lesson: LessonRecord): void {
    if (!this.ftsAvailable) return
    this.#db.prepare('DELETE FROM lessons_fts WHERE id = ?').run(lesson.id)
    this.#db
      .prepare(
        `INSERT INTO lessons_fts (id, repo, fingerprint, file_patterns, error_signature, rule_text)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        lesson.id,
        cjkBigramize(lesson.repo),
        lesson.fingerprint,
        cjkBigramize(lesson.filePatterns.join(' ')),
        cjkBigramize(lesson.errorSignature),
        cjkBigramize(lesson.ruleText),
      )
  }

  retain(lesson: RetainLessonInput): RetainLessonResult {
    const ruleText = String(lesson.ruleText ?? '').trim()
    if (!ruleText) {
      throw new Error('retain requires non-empty ruleText')
    }
    const repo = String(lesson.repo ?? '').trim()
    const filePatterns = normalizeStringList(lesson.filePatterns)
    const errorSignature = String(lesson.errorSignature ?? '').trim()
    const sourceSha = String(lesson.sourceSha ?? '').trim()
    const nowIso = new Date().toISOString()
    const verifiedAt = lesson.lastVerifiedAt?.trim() || nowIso
    const fingerprint =
      lesson.fingerprint?.trim() ||
      computeLessonFingerprint({ repo, errorSignature, ruleText, filePatterns })

    const existing = this.#db
      .prepare('SELECT * FROM lessons WHERE fingerprint = ?')
      .get(fingerprint) as LessonRow | undefined

    if (existing) {
      const prev = rowToLesson(existing)
      const mergedPatterns = normalizeStringList([...prev.filePatterns, ...filePatterns])
      const shouldIncrement = lesson.incrementOnDuplicate !== false
      const nextHitCount = shouldIncrement
        ? prev.hitCount + Math.max(1, Math.floor(lesson.hitCount ?? 1))
        : prev.hitCount
      const nextStatus: LessonStatus = lesson.status
        ? normalizeStatus(lesson.status)
        : prev.status === 'deprecated'
          ? 'candidate'
          : prev.status
      const nextErrorSig = errorSignature || prev.errorSignature
      const nextSourceSha = sourceSha || prev.sourceSha
      const nextVerifiedAt = lesson.lastVerifiedAt?.trim() || nowIso

      this.#db
        .prepare(
          `UPDATE lessons
           SET file_patterns_json = ?,
               error_signature = ?,
               rule_text = ?,
               source_sha = ?,
               hit_count = ?,
               last_verified_at = ?,
               status = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          JSON.stringify(mergedPatterns),
          nextErrorSig,
          ruleText,
          nextSourceSha,
          nextHitCount,
          nextVerifiedAt,
          nextStatus,
          nowIso,
          prev.id,
        )

      const updatedRow = this.#db.prepare('SELECT * FROM lessons WHERE id = ?').get(prev.id) as LessonRow
      const updated = rowToLesson(updatedRow)
      this.#syncFtsRow(updated)
      return { ...updated, deduplicated: true }
    }

    const id = lesson.id?.trim() || `mem-${randomUUID().slice(0, 12)}`
    const initialHits = Math.max(1, Math.floor(lesson.hitCount ?? 1))
    const initialRecalls = Math.max(0, Math.floor(lesson.recallCount ?? 0))
    const status: LessonStatus = normalizeStatus(lesson.status ?? 'candidate')

    this.#db
      .prepare(
        `INSERT INTO lessons (
           id, repo, fingerprint, file_patterns_json, error_signature, rule_text,
           source_sha, hit_count, recall_count, last_verified_at, status, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        repo,
        fingerprint,
        JSON.stringify(filePatterns),
        errorSignature,
        ruleText,
        sourceSha,
        initialHits,
        initialRecalls,
        verifiedAt,
        status,
        nowIso,
        nowIso,
      )

    const insertedRow = this.#db.prepare('SELECT * FROM lessons WHERE id = ?').get(id) as LessonRow
    const inserted = rowToLesson(insertedRow)
    this.#syncFtsRow(inserted)
    return { ...inserted, deduplicated: false }
  }

  ingestBlackboard(repoRoot: string, options: IngestBlackboardOptions = {}): IngestBlackboardResult {
    const resolvedRoot = repoRoot.trim() ? resolve(repoRoot.trim()) : process.cwd()
    const bbPath = resolveRepoBlackboardPath(resolvedRoot, options.bbDbPath)
    if (!existsSync(bbPath)) {
      return {
        dbPath: bbPath,
        found: false,
        issuesRead: 0,
        entriesRead: 0,
        ingested: 0,
        deduplicated: 0,
        skipped: 0,
        lessonIds: [],
      }
    }

    const bbDb = new DatabaseSync(bbPath, { readOnly: true })
    let ingested = 0
    let deduplicated = 0
    let skipped = 0
    const lessonIds: string[] = []
    let issuesRead = 0
    let entriesRead = 0

    try {
      const hasIssuesTable = Boolean(
        bbDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='harness_issues'").get(),
      )
      const hasEntriesTable = Boolean(
        bbDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='entries'").get(),
      )

      const selectSource = this.#db.prepare('SELECT content_hash, lesson_id FROM ingested_sources WHERE source_key = ?')
      const upsertSource = this.#db.prepare(
        `INSERT INTO ingested_sources (source_key, content_hash, lesson_id, ingested_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(source_key) DO UPDATE SET
           content_hash = excluded.content_hash,
           lesson_id = excluded.lesson_id,
           ingested_at = excluded.ingested_at`,
      )

      if (hasIssuesTable) {
        const issueRows = bbDb
          .prepare(
            `SELECT id, category, reporter, summary, detail, evidence_ref, status, created_at_iso, resolved_at_iso
             FROM harness_issues
             ORDER BY created_at_iso ASC, rowid ASC`,
          )
          .all() as Array<{
          id: string
          category: string
          reporter: string
          summary: string
          detail: string
          evidence_ref: string
          status: string
          created_at_iso: string
          resolved_at_iso: string | null
        }>
        issuesRead = issueRows.length

        for (const row of issueRows) {
          const summary = String(row.summary ?? '').trim()
          const detail = String(row.detail ?? '').trim()
          const ruleText = detail && detail !== summary ? `${summary}\n${detail}` : summary
          if (!ruleText) {
            skipped += 1
            continue
          }
          const errorSignature = `[${row.category}] ${summary}`.trim()
          const rawPatterns: string[] = []
          const ref = String(row.evidence_ref ?? '').trim()
          if (ref && !ref.startsWith('http://') && !ref.startsWith('https://')) {
            rawPatterns.push(ref)
          }
          for (const extracted of extractFilePathsFromText(`${summary}\n${detail}`)) {
            rawPatterns.push(extracted)
          }
          const filePatterns = normalizeStringList(rawPatterns)
          const sourceKey = `blackboard_issue:${resolvedRoot}:${row.id}`
          const contentHash = sha256Hex(JSON.stringify({ category: row.category, summary, detail, ref, status: row.status }))
          const seen = selectSource.get(sourceKey) as { content_hash: string; lesson_id: string } | undefined
          if (seen && seen.content_hash === contentHash) {
            skipped += 1
            continue
          }

          const saved = this.retain({
            repo: resolvedRoot,
            errorSignature,
            ruleText,
            filePatterns,
            lastVerifiedAt: row.resolved_at_iso || row.created_at_iso || new Date().toISOString(),
            status: 'candidate',
            incrementOnDuplicate: !seen,
          })
          upsertSource.run(sourceKey, contentHash, saved.id, new Date().toISOString())
          lessonIds.push(saved.id)
          if (saved.deduplicated) deduplicated += 1
          else ingested += 1
        }
      }

      if (hasEntriesTable) {
        const entryRows = bbDb
          .prepare(
            `SELECT id, topic, kind, author, candidate_sha, payload_json, created_at_iso
             FROM entries
             WHERE kind IN ('invariant', 'decision', 'finding')
             ORDER BY created_at_iso ASC, rowid ASC`,
          )
          .all() as Array<{
          id: string
          topic: string
          kind: string
          author: string
          candidate_sha: string
          payload_json: string
          created_at_iso: string
        }>
        entriesRead = entryRows.length

        for (const row of entryRows) {
          const sourceKey = `blackboard_entry:${resolvedRoot}:${row.id}`
          const contentHash = sha256Hex(
            JSON.stringify({
              topic: row.topic,
              kind: row.kind,
              sha: row.candidate_sha,
              payload: row.payload_json,
            }),
          )
          const seen = selectSource.get(sourceKey) as { content_hash: string; lesson_id: string } | undefined
          if (seen && seen.content_hash === contentHash) {
            skipped += 1
            continue
          }

          const extracted = extractBlackboardEntryFields(row)
          const saved = this.retain({
            repo: resolvedRoot,
            errorSignature: extracted.errorSignature,
            ruleText: extracted.ruleText,
            filePatterns: extracted.filePatterns,
            sourceSha: row.candidate_sha ?? '',
            lastVerifiedAt: row.created_at_iso || new Date().toISOString(),
            status: extracted.status,
            incrementOnDuplicate: !seen,
          })
          upsertSource.run(sourceKey, contentHash, saved.id, new Date().toISOString())
          lessonIds.push(saved.id)
          if (saved.deduplicated) deduplicated += 1
          else ingested += 1
        }
      }
    } finally {
      bbDb.close()
    }

    return {
      dbPath: bbPath,
      found: true,
      issuesRead,
      entriesRead,
      ingested,
      deduplicated,
      skipped,
      lessonIds,
    }
  }

  recall(query: string, options: RecallOptions = {}): RecallResult {
    const cleanQuery = String(query ?? '').trim()
    const maxItems = Math.max(1, Math.min(200, Math.floor(options.maxItems ?? DEFAULT_RECALL_MAX_ITEMS)))
    const maxChars = Math.max(0, Math.floor(options.maxChars ?? DEFAULT_RECALL_MAX_CHARS))
    const includeDeprecated = Boolean(options.includeDeprecated)
    const queryPathTokens = cleanQuery
      .split(/\s+/)
      .map(tok => tok.replace(/^["'`(]+|["'`),:]+$/g, ''))
      .filter(tok => tok.includes('/') || /\.[a-z0-9]{1,8}$/i.test(tok))
    const targetPaths = normalizeStringList([...(options.paths ?? []), ...(options.filePaths ?? []), ...queryPathTokens])
    const errorSigQuery = String(options.errorSignature ?? '').trim()
    const repoFilter = options.repo?.trim() || ''

    const queryTokens = tokenize(cleanQuery)
    const errorTokens = tokenize(errorSigQuery)

    const clauses: string[] = []
    const params: Array<string> = []
    if (!includeDeprecated) {
      clauses.push("status != 'deprecated'")
    }
    if (repoFilter) {
      clauses.push('repo = ?')
      params.push(repoFilter)
    }
    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const allEligibleRows = this.#db
      .prepare(`SELECT * FROM lessons ${whereClause}`)
      .all(...params) as LessonRow[]
    const allEligible = allEligibleRows.map(rowToLesson)

    if (allEligible.length === 0 || maxChars <= 0) {
      return {
        query: cleanQuery,
        mode: this.ftsAvailable ? 'fts5' : 'fallback_bm25',
        items: [],
        totalChars: 0,
        truncated: false,
        text: '',
      }
    }

    const ftsScores = new Map<string, number>()
    let usedMode: 'fts5' | 'fallback_bm25' = this.ftsAvailable ? 'fts5' : 'fallback_bm25'

    if (this.ftsAvailable && queryTokens.length > 0) {
      const ftsQuery = buildFtsQuery(queryTokens)
      try {
        const ftsRows = this.#db
          .prepare(
            `SELECT id, bm25(lessons_fts, 0.0, 0.5, 0.5, 1.5, 2.0, 1.0) AS rank
             FROM lessons_fts
             WHERE lessons_fts MATCH ?`,
          )
          .all(ftsQuery) as Array<{ id: string; rank: number }>
        for (const r of ftsRows) {
          const relevance = Math.max(0.01, -Number(r.rank) + 1)
          ftsScores.set(r.id, relevance)
        }
      } catch {
        usedMode = 'fallback_bm25'
      }
    }

    const fallbackScores = new Map<string, number>()
    if (usedMode === 'fallback_bm25' && queryTokens.length > 0) {
      // Pre-filter via SQL LIKE on tokenized terms, then score with JS BM25
      const likeMatches = new Set<string>()
      const likeConditions = queryTokens.map(
        () => '(LOWER(rule_text) LIKE ? OR LOWER(error_signature) LIKE ? OR LOWER(file_patterns_json) LIKE ? OR LOWER(repo) LIKE ?)',
      )
      const likeParams: string[] = [...params]
      for (const tok of queryTokens) {
        const pat = `%${tok}%`
        likeParams.push(pat, pat, pat, pat)
      }
      const likeWhere =
        clauses.length > 0
          ? `WHERE ${clauses.join(' AND ')} AND (${likeConditions.join(' OR ')})`
          : `WHERE (${likeConditions.join(' OR ')})`
      const matchedRows = this.#db
        .prepare(`SELECT id FROM lessons ${likeWhere}`)
        .all(...likeParams) as Array<{ id: string }>
      for (const m of matchedRows) likeMatches.add(m.id)

      const docTokensById = new Map<string, string[]>()
      const docFreqs = new Map<string, number>()
      let totalDocLen = 0

      for (const lesson of allEligible) {
        const docText = `${lesson.repo} ${lesson.errorSignature} ${lesson.filePatterns.join(' ')} ${lesson.ruleText}`
        const toks = tokenizeAllWithDuplicates(docText)
        docTokensById.set(lesson.id, toks)
        totalDocLen += toks.length
        const unique = new Set(toks)
        for (const t of unique) {
          docFreqs.set(t, (docFreqs.get(t) ?? 0) + 1)
        }
      }

      const avgDocLen = totalDocLen / Math.max(1, allEligible.length)
      for (const lesson of allEligible) {
        if (!likeMatches.has(lesson.id)) continue
        const docToks = docTokensById.get(lesson.id) ?? []
        const bm25 = computeBm25LikeScore(queryTokens, docToks, avgDocLen, docFreqs, allEligible.length)
        fallbackScores.set(lesson.id, Math.max(0.01, bm25))
      }
    }

    const scored: Array<{ lesson: LessonRecord; score: number }> = []
    const hasSearchCriteria = queryTokens.length > 0 || targetPaths.length > 0 || errorSigQuery.length > 0

    for (const lesson of allEligible) {
      const baseTextScore = usedMode === 'fts5' ? (ftsScores.get(lesson.id) ?? 0) : (fallbackScores.get(lesson.id) ?? 0)
      let coverageScore = 0
      if (baseTextScore > 0 && queryTokens.length > 0) {
        const docTokenSet = new Set(
          tokenize(`${lesson.repo} ${lesson.errorSignature} ${lesson.filePatterns.join(' ')} ${lesson.ruleText}`),
        )
        let matched = 0
        for (const qt of queryTokens) {
          if (docTokenSet.has(qt)) matched += 1
        }
        coverageScore = (matched / queryTokens.length) * 2.0
      }

      let pathScore = 0
      if (targetPaths.length > 0 && lesson.filePatterns.length > 0) {
        let matchedCount = 0
        for (const tp of targetPaths) {
          if (lesson.filePatterns.some(pat => pathMatchesPattern(tp, pat))) {
            matchedCount += 1
          }
        }
        if (matchedCount > 0) {
          pathScore = 4.0 + matchedCount * 1.5
        }
      }

      let errorScore = 0
      if (errorSigQuery && lesson.errorSignature) {
        const normSig = lesson.errorSignature.toLowerCase()
        const normErr = errorSigQuery.toLowerCase()
        if (normSig === normErr) {
          errorScore = 6.0
        } else if (normSig.includes(normErr) || normErr.includes(normSig)) {
          errorScore = 4.0
        } else if (errorTokens.length > 0) {
          const sigToks = new Set(tokenize(lesson.errorSignature))
          const overlap = errorTokens.filter(t => sigToks.has(t)).length
          if (overlap > 0) errorScore = overlap * 1.5
        }
      }

      const signal = baseTextScore + coverageScore + pathScore + errorScore
      if (hasSearchCriteria && signal <= 0) continue

      const statusBoost = lesson.status === 'promoted' ? 0.5 : 0
      const hitBoost = Math.min(2.0, Math.log2(1 + lesson.hitCount) * 0.35)
      const totalScore = Number((signal + statusBoost + hitBoost).toFixed(6))
      if (options.minScore !== undefined && totalScore < options.minScore) continue

      scored.push({ lesson, score: totalScore })
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      if (b.lesson.hitCount !== a.lesson.hitCount) return b.lesson.hitCount - a.lesson.hitCount
      if (b.lesson.lastVerifiedAt !== a.lesson.lastVerifiedAt) {
        return b.lesson.lastVerifiedAt.localeCompare(a.lesson.lastVerifiedAt)
      }
      return a.lesson.id.localeCompare(b.lesson.id)
    })

    const selected: Array<{ lesson: LessonRecord; score: number; snippet: string }> = []
    let usedChars = 0
    let truncated = false

    for (const candidate of scored) {
      if (selected.length >= maxItems) {
        truncated = true
        break
      }
      const rawSnippet = formatRecallSnippet(candidate.lesson)
      const separatorLen = selected.length > 0 ? 1 : 0
      if (usedChars + separatorLen + rawSnippet.length <= maxChars) {
        selected.push({ lesson: candidate.lesson, score: candidate.score, snippet: rawSnippet })
        usedChars += separatorLen + rawSnippet.length
      } else {
        if (selected.length === 0 && maxChars >= 24) {
          const clipped = truncateToMaxChars(rawSnippet, maxChars)
          selected.push({ lesson: candidate.lesson, score: candidate.score, snippet: clipped })
          usedChars = clipped.length
        }
        truncated = true
        break
      }
    }

    if (selected.length < scored.length) {
      truncated = true
    }

    if (selected.length > 0) {
      const incStmt = this.#db.prepare('UPDATE lessons SET recall_count = recall_count + 1 WHERE id = ?')
      this.#db.exec('BEGIN IMMEDIATE')
      try {
        for (const item of selected) {
          incStmt.run(item.lesson.id)
          item.lesson.recallCount += 1
        }
        this.#db.exec('COMMIT')
      } catch (err) {
        this.#db.exec('ROLLBACK')
        throw err
      }
    }

    const items: RecalledLesson[] = selected.map(item => ({
      ...item.lesson,
      score: item.score,
      snippet: item.snippet,
    }))
    const text = items.map(item => item.snippet).join('\n')

    return {
      query: cleanQuery,
      mode: usedMode,
      items,
      totalChars: text.length,
      truncated,
      text,
    }
  }

  compile(options: CompileOptions = {}): CompileResult {
    const minHits = Math.max(1, Math.floor(options.minHits ?? 2))
    const maxChars = Math.max(120, Math.min(DEFAULT_MAX_PATCH_CHARS, Math.floor(options.maxChars ?? DEFAULT_MAX_PATCH_CHARS)))
    const maxPatches = Math.max(1, Math.min(100, Math.floor(options.maxPatches ?? 10)))
    const includePromoted = Boolean(options.includePromoted)

    const statuses = includePromoted ? "('candidate', 'promoted')" : "('candidate')"
    const clauses = [`hit_count >= ?`, `status IN ${statuses}`]
    const params: Array<string | number> = [minHits]
    if (options.repo?.trim()) {
      clauses.push('repo = ?')
      params.push(options.repo.trim())
    }

    const rows = this.#db
      .prepare(
        `SELECT * FROM lessons
         WHERE ${clauses.join(' AND ')}
         ORDER BY hit_count DESC, recall_count DESC, last_verified_at DESC, id ASC`,
      )
      .all(...params) as LessonRow[]

    const lessons = rows.map(rowToLesson)
    const groups = new Map<string, { repo: string; groupKey: string; lessons: LessonRecord[] }>()

    for (const lesson of lessons) {
      const groupKey = deriveGroupKey(lesson)
      const mapKey = `${lesson.repo}::${groupKey}`
      const existing = groups.get(mapKey)
      if (existing) {
        existing.lessons.push(lesson)
      } else {
        groups.set(mapKey, { repo: lesson.repo, groupKey, lessons: [lesson] })
      }
    }

    const orderedGroups = [...groups.values()].sort((a, b) => {
      const hitsA = a.lessons.reduce((s, l) => s + l.hitCount, 0)
      const hitsB = b.lessons.reduce((s, l) => s + l.hitCount, 0)
      if (hitsB !== hitsA) return hitsB - hitsA
      return a.groupKey.localeCompare(b.groupKey)
    })

    const patches: CompiledSkillPatch[] = []
    for (const group of orderedGroups) {
      let remaining = [...group.lessons]
      let part = 1
      while (remaining.length > 0 && patches.length < maxPatches) {
        const rendered = renderPatchBody(group.repo, group.groupKey, remaining, maxChars)
        const includedIds = new Set(rendered.included.map(l => l.id))
        const patchId = `patch-${sha256Hex(`${group.repo}:${group.groupKey}:${part}:${rendered.included.map(l => l.id).join(',')}`).slice(0, 12)}`
        const patterns = normalizeStringList(rendered.included.flatMap(l => l.filePatterns))
        patches.push({
          id: patchId,
          repo: group.repo,
          groupKey: group.groupKey,
          lessonIds: rendered.included.map(l => l.id),
          fingerprints: rendered.included.map(l => l.fingerprint),
          totalHits: rendered.included.reduce((s, l) => s + l.hitCount, 0),
          filePatterns: patterns,
          charCount: rendered.text.length,
          patchText: rendered.text,
          ratchetCandidate: {
            kind: 'skill_patch',
            content: rendered.text,
            bytes: Buffer.byteLength(rendered.text, 'utf8'),
            sourceLessonIds: rendered.included.map(l => l.id),
            targetRepo: group.repo,
          },
        })
        remaining = remaining.filter(l => !includedIds.has(l.id))
        part += 1
      }
      if (patches.length >= maxPatches) break
    }

    return {
      minHits,
      maxChars,
      patchCount: patches.length,
      patches,
    }
  }

  prune(options: PruneOptions = {}): PruneResult {
    const ttlDays = Math.max(0, Number.isFinite(options.ttlDays) ? Number(options.ttlDays) : DEFAULT_TTL_DAYS)
    const nowIso = options.nowIso?.trim() || new Date().toISOString()
    const nowMs = Date.parse(nowIso)
    if (!Number.isFinite(nowMs)) {
      throw new Error(`invalid nowIso: ${nowIso}`)
    }
    const cutoffMs = nowMs - ttlDays * MS_PER_DAY
    const cutoffIso = new Date(cutoffMs).toISOString()
    const checkDiskPaths = options.checkDiskPaths !== false
    const dryRun = Boolean(options.dryRun)

    const clauses = ["status != 'deprecated'"]
    const params: string[] = []
    if (options.repo?.trim()) {
      clauses.push('repo = ?')
      params.push(options.repo.trim())
    }

    const rows = this.#db
      .prepare(`SELECT * FROM lessons WHERE ${clauses.join(' AND ')}`)
      .all(...params) as LessonRow[]
    const lessons = rows.map(rowToLesson)

    const pruned: PrunedEntryInfo[] = []
    let ttlPrunedCount = 0
    let deletedPathPrunedCount = 0

    for (const lesson of lessons) {
      const verifiedMs = Date.parse(lesson.lastVerifiedAt)
      const isTtlStale = !Number.isFinite(verifiedMs) || verifiedMs < cutoffMs

      let hasDeletedPath = false
      if (checkDiskPaths) {
        const repoIsAbs = Boolean(lesson.repo && isAbsolute(lesson.repo))
        if (repoIsAbs && !existsSync(lesson.repo)) {
          hasDeletedPath = true
        } else {
          for (const pattern of lesson.filePatterns) {
            if (!isConcretePath(pattern)) continue
            if (isAbsolute(pattern)) {
              if (!existsSync(pattern)) {
                hasDeletedPath = true
                break
              }
            } else if (repoIsAbs) {
              const target = resolve(lesson.repo, pattern)
              if (!existsSync(target)) {
                hasDeletedPath = true
                break
              }
            }
          }
        }
      }

      if (!isTtlStale && !hasDeletedPath) continue

      const reason: 'ttl_expired' | 'deleted_repo_path' | 'both' =
        isTtlStale && hasDeletedPath ? 'both' : isTtlStale ? 'ttl_expired' : 'deleted_repo_path'

      if (isTtlStale) ttlPrunedCount += 1
      if (hasDeletedPath) deletedPathPrunedCount += 1
      pruned.push({
        id: lesson.id,
        fingerprint: lesson.fingerprint,
        repo: lesson.repo,
        reason,
      })
    }

    if (!dryRun && pruned.length > 0) {
      const markStmt = this.#db.prepare("UPDATE lessons SET status = 'deprecated', updated_at = ? WHERE id = ?")
      this.#db.exec('BEGIN IMMEDIATE')
      try {
        for (const item of pruned) {
          markStmt.run(nowIso, item.id)
        }
        this.#db.exec('COMMIT')
      } catch (err) {
        this.#db.exec('ROLLBACK')
        throw err
      }
    }

    return {
      ttlDays,
      cutoffIso,
      dryRun,
      prunedCount: pruned.length,
      ttlPrunedCount,
      deletedPathPrunedCount,
      pruned,
    }
  }

  stats(options: { repo?: string } = {}): MemoryStats {
    const repoFilter = options.repo?.trim()
    const whereClause = repoFilter ? 'WHERE repo = ?' : ''
    const params = repoFilter ? [repoFilter] : []

    const totals = this.#db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           COALESCE(SUM(hit_count), 0) AS total_hits,
           COALESCE(SUM(recall_count), 0) AS total_recalls
         FROM lessons ${whereClause}`,
      )
      .get(...params) as { total: number; total_hits: number; total_recalls: number }

    const statusRows = this.#db
      .prepare(`SELECT status, COUNT(*) AS cnt FROM lessons ${whereClause} GROUP BY status`)
      .all(...params) as Array<{ status: string; cnt: number }>

    const byStatus = {
      candidate: 0,
      promoted: 0,
      deprecated: 0,
    }
    for (const row of statusRows) {
      const st = normalizeStatus(row.status)
      byStatus[st] = Number(row.cnt)
    }

    const repoRows = this.#db
      .prepare(`SELECT repo, COUNT(*) AS cnt FROM lessons ${whereClause} GROUP BY repo ORDER BY cnt DESC, repo ASC`)
      .all(...params) as Array<{ repo: string; cnt: number }>

    const byRepo: Record<string, number> = {}
    for (const row of repoRows) {
      byRepo[row.repo || '(none)'] = Number(row.cnt)
    }

    const patchRows = this.#db
      .prepare(`SELECT status, COUNT(*) AS cnt FROM skill_patches ${whereClause} GROUP BY status`)
      .all(...params) as Array<{ status: string; cnt: number }>
    const procedural = {
      totalPatches: 0,
      mountedPatches: 0,
      candidatePatches: 0,
      disabledPatches: 0,
      rolledBackPatches: 0,
    }
    for (const r of patchRows) {
      const cnt = Number(r.cnt)
      procedural.totalPatches += cnt
      if (r.status === 'mounted') procedural.mountedPatches = cnt
      else if (r.status === 'candidate') procedural.candidatePatches = cnt
      else if (r.status === 'disabled') procedural.disabledPatches = cnt
      else if (r.status === 'rolled_back') procedural.rolledBackPatches = cnt
    }

    const tasteRows = this.#db
      .prepare(`SELECT status, COUNT(*) AS cnt FROM taste_preferences ${whereClause} GROUP BY status`)
      .all(...params) as Array<{ status: string; cnt: number }>
    const semanticTaste = {
      totalPreferences: 0,
      activePreferences: 0,
      retiredPreferences: 0,
    }
    for (const r of tasteRows) {
      const cnt = Number(r.cnt)
      semanticTaste.totalPreferences += cnt
      if (r.status === 'active') semanticTaste.activePreferences = cnt
      else if (r.status === 'retired') semanticTaste.retiredPreferences = cnt
    }

    return {
      dbPath: this.dbPath,
      ftsAvailable: this.ftsAvailable,
      totalLessons: Number(totals.total),
      byStatus,
      byRepo,
      totalHits: Number(totals.total_hits),
      totalRecalls: Number(totals.total_recalls),
      procedural,
      semanticTaste,
    }
  }

  #syncPatchIndices(patch: SkillPatchRecord): void {
    const termSource = `${patch.repo} ${patch.groupKey} ${patch.title} ${patch.filePatterns.join(' ')} ${patch.patchText}`
    const terms = tokenize(termSource)
    this.#db.prepare('DELETE FROM skill_patch_terms WHERE patch_id = ?').run(patch.id)
    const insertTerm = this.#db.prepare('INSERT OR IGNORE INTO skill_patch_terms (patch_id, term) VALUES (?, ?)')
    for (const term of terms) {
      insertTerm.run(patch.id, term)
    }

    if (this.ftsAvailable) {
      this.#db.prepare('DELETE FROM skill_patches_fts WHERE id = ?').run(patch.id)
      this.#db
        .prepare(
          `INSERT INTO skill_patches_fts (id, repo, group_key, title, file_patterns, patch_text)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          patch.id,
          cjkBigramize(patch.repo),
          cjkBigramize(patch.groupKey),
          cjkBigramize(patch.title),
          cjkBigramize(patch.filePatterns.join(' ')),
          cjkBigramize(patch.patchText),
        )
    }
  }

  #backfillPatchTerms(): void {
    const missingTerms = this.#db
      .prepare(
        `SELECT p.* FROM skill_patches p
         WHERE NOT EXISTS (SELECT 1 FROM skill_patch_terms t WHERE t.patch_id = p.id)`,
      )
      .all() as SkillPatchRow[]
    for (const row of missingTerms) {
      this.#syncPatchIndices(rowToSkillPatch(row))
    }
    if (this.ftsAvailable) {
      const missingFts = this.#db
        .prepare(
          `SELECT p.* FROM skill_patches p
           WHERE NOT EXISTS (SELECT 1 FROM skill_patches_fts f WHERE f.id = p.id)`,
        )
        .all() as SkillPatchRow[]
      for (const row of missingFts) {
        this.#syncPatchIndices(rowToSkillPatch(row))
      }
    }
  }

  getPatchById(id: string): SkillPatchRecord | null {
    const row = this.#db.prepare('SELECT * FROM skill_patches WHERE id = ?').get(id) as SkillPatchRow | undefined
    return row ? rowToSkillPatch(row) : null
  }

  extractProceduralCandidates(
    samples: readonly ContrastiveTrajectorySample[],
    options: ExtractProceduralOptions = {},
  ): ExtractProceduralResult {
    const minGroupSize = Math.max(1, Math.floor(options.minGroupSize ?? 2))
    const minMeanScoreGap = options.minMeanScoreGap ?? 0.25
    const highThreshold = options.highThreshold ?? 0.75
    const lowThreshold = options.lowThreshold ?? 0.45
    const maxChars = Math.max(120, Math.min(DEFAULT_MAX_PATCH_CHARS, Math.floor(options.maxChars ?? DEFAULT_MAX_PATCH_CHARS)))

    for (let i = 0; i < samples.length; i += 1) {
      if (typeof samples[i]?.score !== 'number' || !Number.isFinite(samples[i].score)) {
        throw new Error(`Invalid sample[${i}].score: expected finite number`)
      }
    }

    const high = samples.filter(s => s.score >= highThreshold)
    const low = samples.filter(s => s.score <= lowThreshold)

    const highMean =
      high.length > 0 ? Number((high.reduce((s, item) => s + item.score, 0) / high.length).toFixed(6)) : 0
    const lowMean =
      low.length > 0 ? Number((low.reduce((s, item) => s + item.score, 0) / low.length).toFixed(6)) : 0
    const gap = Number((highMean - lowMean).toFixed(6))

    if (high.length < minGroupSize || low.length < minGroupSize) {
      return {
        eligible: false,
        reason: 'insufficient_samples',
        highCount: high.length,
        lowCount: low.length,
        highMean,
        lowMean,
        gap,
        retained: [],
        patches: [],
      }
    }

    if (gap < minMeanScoreGap) {
      return {
        eligible: false,
        reason: 'insufficient_score_gap',
        highCount: high.length,
        lowCount: low.length,
        highMean,
        lowMean,
        gap,
        retained: [],
        patches: [],
      }
    }

    const defaultRepo = options.repo?.trim() ?? ''
    const retained: RetainLessonResult[] = []
    const groupedLessons = new Map<string, { repo: string; groupKey: string; lessons: LessonRecord[]; highAnchors: string[] }>()

    const highAnchorsAll = high
      .map(s => String(s.ruleText ?? s.summary ?? '').trim())
      .filter(Boolean)
      .slice(0, 3)

    for (const item of low) {
      const repo = item.repo?.trim() || defaultRepo
      const rawRule = String(item.ruleText ?? item.summary ?? item.errorSignature ?? '').trim()
      if (!rawRule) continue
      const ruleText = rawRule.toLowerCase().startsWith('avoid')
        ? rawRule
        : `Avoid low-score failure pattern: ${rawRule}`
      const errorSignature = String(item.errorSignature ?? item.groupKey ?? 'CONTRASTIVE_GUARDRAIL').trim()
      const filePatterns = normalizeStringList(item.filePatterns)
      const saved = this.retain({
        repo,
        errorSignature,
        ruleText,
        filePatterns,
        sourceSha: item.sourceSha ?? '',
        status: 'candidate',
      })
      retained.push(saved)

      const groupKey = (item.groupKey?.trim() || deriveGroupKey(saved)).toLowerCase()
      const mapKey = `${repo}::${groupKey}`
      const existing = groupedLessons.get(mapKey)
      if (existing) {
        if (!existing.lessons.some(l => l.id === saved.id)) {
          existing.lessons.push(saved)
        }
      } else {
        groupedLessons.set(mapKey, {
          repo,
          groupKey,
          lessons: [saved],
          highAnchors: highAnchorsAll,
        })
      }
    }

    const nowIso = new Date().toISOString()
    const patches: SkillPatchRecord[] = []
    for (const group of groupedLessons.values()) {
      const rendered = renderPatchBody(group.repo, group.groupKey, group.lessons, maxChars)
      const anchorNote =
        group.highAnchors.length > 0 ? `\n\n### High-Score Anchors\n- ${group.highAnchors.join('\n- ')}` : ''
      const patchText = truncateToMaxChars(`${rendered.text}${anchorNote}`, maxChars)
      const lessonIds = rendered.included.map(l => l.id)
      const patterns = normalizeStringList(rendered.included.flatMap(l => l.filePatterns))
      const patchId = `sp-${sha256Hex(`${group.repo}:${group.groupKey}:${lessonIds.join(',')}`).slice(0, 12)}`
      const title = `Skill Patch: ${group.groupKey}`

      const existingRow = this.#db
        .prepare('SELECT * FROM skill_patches WHERE id = ?')
        .get(patchId) as SkillPatchRow | undefined

      if (existingRow) {
        this.#db
          .prepare(
            `UPDATE skill_patches
             SET title = ?, patch_text = ?, file_patterns_json = ?, source_lesson_ids_json = ?,
                 high_mean = ?, low_mean = ?, score_gap = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(
            title,
            patchText,
            JSON.stringify(patterns),
            JSON.stringify(lessonIds),
            highMean,
            lowMean,
            gap,
            nowIso,
            patchId,
          )
      } else {
        this.#db
          .prepare(
            `INSERT INTO skill_patches (
               id, repo, group_key, title, patch_text, file_patterns_json, source_lesson_ids_json,
               high_mean, low_mean, score_gap, ab_verified, ab_delta, ab_summary_json,
               status, mounted_at, rolled_back_at, rollback_reason, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, '{}', 'candidate', NULL, NULL, NULL, ?, ?)`,
          )
          .run(
            patchId,
            group.repo,
            group.groupKey,
            title,
            patchText,
            JSON.stringify(patterns),
            JSON.stringify(lessonIds),
            highMean,
            lowMean,
            gap,
            nowIso,
            nowIso,
          )
      }

      const savedRow = this.#db.prepare('SELECT * FROM skill_patches WHERE id = ?').get(patchId) as SkillPatchRow
      const savedPatch = rowToSkillPatch(savedRow)
      this.#syncPatchIndices(savedPatch)
      patches.push(savedPatch)
    }

    return {
      eligible: true,
      reason: 'extracted',
      highCount: high.length,
      lowCount: low.length,
      highMean,
      lowMean,
      gap,
      retained,
      patches,
    }
  }

  verifyPatchPairedAB(
    patchId: string,
    pairs: readonly PairedAbCase[],
    options: { minMeanDelta?: number } = {},
  ): VerifyPatchAbResult {
    const existing = this.getPatchById(patchId)
    if (!existing) {
      throw new Error(`Unknown skill patch: ${patchId}`)
    }
    if (!Array.isArray(pairs) || pairs.length === 0) {
      throw new Error('verifyPatchPairedAB requires at least 1 paired A/B case')
    }
    const minMeanDelta = options.minMeanDelta ?? 0.05

    let regressions = 0
    const deltas: number[] = []
    for (let i = 0; i < pairs.length; i += 1) {
      const p = pairs[i]
      if (
        typeof p.baselineScore !== 'number' ||
        !Number.isFinite(p.baselineScore) ||
        typeof p.treatmentScore !== 'number' ||
        !Number.isFinite(p.treatmentScore)
      ) {
        throw new Error(`Invalid paired A/B scores at index ${i}`)
      }
      const delta = p.treatmentScore - p.baselineScore
      deltas.push(delta)
      if (p.regression === true || p.treatmentScore < p.baselineScore) {
        regressions += 1
      }
    }

    const meanDelta = Number((deltas.reduce((s, d) => s + d, 0) / deltas.length).toFixed(6))
    const minDelta = Number(Math.min(...deltas).toFixed(6))
    const passed = regressions === 0 && meanDelta >= minMeanDelta
    const reason =
      regressions > 0
        ? 'individual_regression_detected'
        : meanDelta < minMeanDelta
          ? 'insufficient_mean_delta'
          : 'ab_verified'

    const nowIso = new Date().toISOString()
    const summary = {
      passed,
      reason,
      cases: pairs.length,
      regressions,
      meanDelta,
      minDelta,
      minMeanDelta,
      verifiedAtIso: nowIso,
    }

    this.#db
      .prepare(
        `UPDATE skill_patches
         SET ab_verified = ?, ab_delta = ?, ab_summary_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(passed ? 1 : 0, meanDelta, JSON.stringify(summary), nowIso, patchId)

    const updated = this.getPatchById(patchId)!
    return {
      patch: updated,
      passed,
      reason,
      cases: pairs.length,
      regressions,
      meanDelta,
      minDelta,
    }
  }

  mountPatch(patchId: string, options: { force?: boolean } = {}): SkillPatchRecord {
    const existing = this.getPatchById(patchId)
    if (!existing) {
      throw new Error(`Unknown skill patch: ${patchId}`)
    }
    if (!existing.abVerified && options.force !== true) {
      throw new Error(`Cannot mount skill patch ${patchId}: paired A/B verification required (pass force: true to override)`)
    }
    const nowIso = new Date().toISOString()
    this.#db
      .prepare(
        `UPDATE skill_patches
         SET status = 'mounted', mounted_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(nowIso, nowIso, patchId)
    return this.getPatchById(patchId)!
  }

  unmountPatch(patchId: string): SkillPatchRecord {
    const existing = this.getPatchById(patchId)
    if (!existing) {
      throw new Error(`Unknown skill patch: ${patchId}`)
    }
    const nowIso = new Date().toISOString()
    this.#db
      .prepare(
        `UPDATE skill_patches
         SET status = 'disabled', updated_at = ?
         WHERE id = ?`,
      )
      .run(nowIso, patchId)
    return this.getPatchById(patchId)!
  }

  rollbackPatch(patchId: string, reason = 'manual_rollback'): SkillPatchRecord {
    const existing = this.getPatchById(patchId)
    if (!existing) {
      throw new Error(`Unknown skill patch: ${patchId}`)
    }
    const nowIso = new Date().toISOString()
    const cleanReason = reason.trim() || 'manual_rollback'
    this.#db
      .prepare(
        `UPDATE skill_patches
         SET status = 'rolled_back', rolled_back_at = ?, rollback_reason = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(nowIso, cleanReason, nowIso, patchId)
    return this.getPatchById(patchId)!
  }

  listPatches(filter: { repo?: string; status?: SkillPatchStatus } = {}): SkillPatchRecord[] {
    const clauses: string[] = []
    const params: string[] = []
    if (filter.repo?.trim()) {
      clauses.push('repo = ?')
      params.push(filter.repo.trim())
    }
    if (filter.status) {
      clauses.push('status = ?')
      params.push(filter.status)
    }
    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.#db
      .prepare(`SELECT * FROM skill_patches ${whereClause} ORDER BY updated_at DESC, id ASC`)
      .all(...params) as SkillPatchRow[]
    return rows.map(rowToSkillPatch)
  }

  recallMountedPatches(options: RecallMountedPatchesOptions = {}): RecallMountedPatchesResult {
    const maxItems = Math.max(1, Math.min(100, Math.floor(options.maxItems ?? DEFAULT_RECALL_MAX_ITEMS)))
    const maxChars = Math.max(0, Math.floor(options.maxChars ?? DEFAULT_RECALL_MAX_CHARS))
    const repoFilter = options.repo?.trim() || ''
    const targetPaths = normalizeStringList(options.paths)
    const cleanQuery = String(options.query ?? '').trim()
    const queryTokens = tokenize(`${cleanQuery} ${targetPaths.join(' ')}`)

    const baseClauses = ["p.status = 'mounted'"]
    const baseParams: string[] = []
    if (repoFilter) {
      baseClauses.push('p.repo = ?')
      baseParams.push(repoFilter)
    }

    let mode: 'fts5' | 'fallback_index' = this.ftsAvailable ? 'fts5' : 'fallback_index'
    const textScores = new Map<string, number>()

    if (mode === 'fts5' && queryTokens.length > 0) {
      const ftsQuery = buildFtsQuery(queryTokens)
      try {
        const ftsRows = this.#db
          .prepare(
            `SELECT p.id, bm25(skill_patches_fts, 0.0, 0.5, 1.5, 1.5, 1.5, 1.0) AS rank
             FROM skill_patches_fts f
             JOIN skill_patches p ON p.id = f.id
             WHERE ${baseClauses.join(' AND ')} AND skill_patches_fts MATCH ?`,
          )
          .all(...baseParams, ftsQuery) as Array<{ id: string; rank: number }>
        for (const r of ftsRows) {
          textScores.set(r.id, Math.max(0.01, -Number(r.rank) + 1))
        }
      } catch {
        mode = 'fallback_index'
      }
    }

    if (mode === 'fallback_index' && queryTokens.length > 0) {
      const placeholders = queryTokens.map(() => '?').join(', ')
      const idxRows = this.#db
        .prepare(
          `SELECT p.id, COUNT(DISTINCT t.term) AS matched_terms
           FROM skill_patches p
           JOIN skill_patch_terms t ON t.patch_id = p.id
           WHERE ${baseClauses.join(' AND ')} AND t.term IN (${placeholders})
           GROUP BY p.id`,
        )
        .all(...baseParams, ...queryTokens) as Array<{ id: string; matched_terms: number }>
      for (const r of idxRows) {
        textScores.set(r.id, Number(r.matched_terms) * 1.5)
      }
    }

    const mountedRows = this.#db
      .prepare(`SELECT p.* FROM skill_patches p WHERE ${baseClauses.join(' AND ')} ORDER BY p.ab_delta DESC, p.updated_at DESC, p.id ASC`)
      .all(...baseParams) as SkillPatchRow[]
    const mounted = mountedRows.map(rowToSkillPatch)

    if (mounted.length === 0 || maxChars <= 0) {
      return { mode, items: [], totalChars: 0, truncated: false, text: '' }
    }

    const hasCriteria = queryTokens.length > 0 || targetPaths.length > 0
    const scored: Array<{ patch: SkillPatchRecord; score: number }> = []
    for (const patch of mounted) {
      const baseScore = textScores.get(patch.id) ?? 0
      let pathScore = 0
      if (targetPaths.length > 0 && patch.filePatterns.length > 0) {
        let matched = 0
        for (const tp of targetPaths) {
          if (patch.filePatterns.some(pat => pathMatchesPattern(tp, pat))) matched += 1
        }
        if (matched > 0) pathScore = 3 + matched
      }
      const total = Number((baseScore + pathScore + Math.max(0, patch.abDelta)).toFixed(6))
      if (hasCriteria && baseScore <= 0 && pathScore <= 0) continue
      scored.push({ patch, score: total })
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      if (b.patch.abDelta !== a.patch.abDelta) return b.patch.abDelta - a.patch.abDelta
      return a.patch.id.localeCompare(b.patch.id)
    })

    const items: RecalledSkillPatch[] = []
    let usedChars = 0
    let truncated = false
    for (const candidate of scored) {
      if (items.length >= maxItems) {
        truncated = true
        break
      }
      const sep = items.length > 0 ? 2 : 0
      if (usedChars + sep + candidate.patch.patchText.length <= maxChars) {
        items.push({ ...candidate.patch, score: candidate.score })
        usedChars += sep + candidate.patch.patchText.length
      } else {
        if (items.length === 0 && maxChars >= 40) {
          items.push({
            ...candidate.patch,
            patchText: truncateToMaxChars(candidate.patch.patchText, maxChars),
            score: candidate.score,
          })
          usedChars = items[0].patchText.length
        }
        truncated = true
        break
      }
    }
    if (items.length < scored.length) truncated = true

    const text = items.map(item => item.patchText).join('\n\n')
    return {
      mode,
      items,
      totalChars: text.length,
      truncated,
      text,
    }
  }

  recordTasteSelection(input: TasteSelectionInput): RecordTasteSelectionResult {
    const chosenLabel = String(input.chosenLabel ?? '').trim()
    if (!chosenLabel) {
      throw new Error('recordTasteSelection requires non-empty chosenLabel')
    }
    const repo = String(input.repo ?? '').trim()
    const domain = normalizeTasteDomain(input.domain ?? 'general')
    const chosenSummary = String(input.chosenSummary ?? '').trim()
    const preferredPattern = chosenSummary ? `${chosenLabel}: ${chosenSummary}` : chosenLabel
    const rationale = String(input.annotation ?? '').trim()
    const sourceCardId = String(input.cardId ?? '').trim()
    const nowIso = new Date().toISOString()

    const rejectedLabels = Array.isArray(input.rejectedLabels) ? input.rejectedLabels : []
    const rejectedSummaries = Array.isArray(input.rejectedSummaries) ? input.rejectedSummaries : []
    const antiEntries: string[] = []
    for (let i = 0; i < rejectedLabels.length; i += 1) {
      const label = String(rejectedLabels[i] ?? '').trim()
      if (!label) continue
      const sum = String(rejectedSummaries[i] ?? '').trim()
      antiEntries.push(sum ? `${label}: ${sum}` : label)
    }
    if (antiEntries.length === 0) {
      antiEntries.push('')
    }

    const selectExisting = this.#db.prepare(
      `SELECT * FROM taste_preferences
       WHERE repo = ? AND domain = ? AND LOWER(preferred_pattern) = LOWER(?) AND LOWER(anti_pattern) = LOWER(?)`,
    )
    const records: TastePreferenceRecord[] = []

    for (const antiPattern of antiEntries) {
      const existing = selectExisting.get(repo, domain, preferredPattern, antiPattern) as TastePreferenceRow | undefined
      if (existing) {
        const nextCount = Number(existing.evidence_count) + 1
        const nextConf = Math.min(0.99, Number((Number(existing.confidence) + 0.1).toFixed(4)))
        const nextRationale = rationale || existing.rationale
        const nextCardId = sourceCardId || existing.source_card_id
        this.#db
          .prepare(
            `UPDATE taste_preferences
             SET rationale = ?, source_card_id = ?, evidence_count = ?, confidence = ?, status = 'active', updated_at = ?
             WHERE id = ?`,
          )
          .run(nextRationale, nextCardId, nextCount, nextConf, nowIso, existing.id)
        const updated = this.#db
          .prepare('SELECT * FROM taste_preferences WHERE id = ?')
          .get(existing.id) as TastePreferenceRow
        records.push(rowToTastePreference(updated))
      } else {
        const id = `taste-${randomUUID().slice(0, 12)}`
        this.#db
          .prepare(
            `INSERT INTO taste_preferences (
               id, repo, domain, preferred_pattern, anti_pattern, rationale, source_card_id,
               evidence_count, confidence, status, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0.6, 'active', ?, ?)`,
          )
          .run(id, repo, domain, preferredPattern, antiPattern, rationale, sourceCardId, nowIso, nowIso)
        const inserted = this.#db
          .prepare('SELECT * FROM taste_preferences WHERE id = ?')
          .get(id) as TastePreferenceRow
        records.push(rowToTastePreference(inserted))
      }
    }

    const anchors = [...new Set(records.map(r => r.preferredPattern).filter(Boolean))]
    const antiExamples = [...new Set(records.map(r => r.antiPattern).filter(Boolean))]
    return { records, anchors, antiExamples }
  }

  listTaste(
    filter: { repo?: string; domain?: TasteDomain; status?: TastePreferenceStatus } = {},
  ): TastePreferenceRecord[] {
    const clauses: string[] = []
    const params: string[] = []
    if (filter.repo?.trim()) {
      clauses.push('repo = ?')
      params.push(filter.repo.trim())
    }
    if (filter.domain) {
      clauses.push('domain = ?')
      params.push(normalizeTasteDomain(filter.domain))
    }
    if (filter.status) {
      clauses.push('status = ?')
      params.push(normalizeTasteStatus(filter.status))
    }
    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.#db
      .prepare(
        `SELECT * FROM taste_preferences ${whereClause}
         ORDER BY confidence DESC, evidence_count DESC, updated_at DESC, id ASC`,
      )
      .all(...params) as TastePreferenceRow[]
    return rows.map(rowToTastePreference)
  }

  recallTaste(options: RecallTasteOptions = {}): RecallTasteResult {
    const maxItems = Math.max(1, Math.min(100, Math.floor(options.maxItems ?? DEFAULT_RECALL_MAX_ITEMS)))
    const maxChars = Math.max(0, Math.floor(options.maxChars ?? DEFAULT_RECALL_MAX_CHARS))
    const allActive = this.listTaste({
      repo: options.repo,
      domain: options.domain,
      status: 'active',
    })
    if (allActive.length === 0 || maxChars <= 0) {
      return { items: [], anchors: [], antiExamples: [], totalChars: 0, truncated: false, text: '' }
    }

    const queryTokens = tokenize(String(options.query ?? ''))
    const ranked = allActive
      .map(item => {
        let boost = 0
        if (queryTokens.length > 0) {
          const docTokens = new Set(
            tokenize(`${item.domain} ${item.preferredPattern} ${item.antiPattern} ${item.rationale}`),
          )
          for (const qt of queryTokens) {
            if (docTokens.has(qt)) boost += 1
          }
        }
        return { item, boost }
      })
      .filter(entry => queryTokens.length === 0 || entry.boost > 0)
      .sort((a, b) => {
        if (b.boost !== a.boost) return b.boost - a.boost
        if (b.item.confidence !== a.item.confidence) return b.item.confidence - a.item.confidence
        if (b.item.evidenceCount !== a.item.evidenceCount) return b.item.evidenceCount - a.item.evidenceCount
        return b.item.updatedAt.localeCompare(a.item.updatedAt)
      })

    const items: TastePreferenceRecord[] = []
    const lines: string[] = []
    let usedChars = 0
    let truncated = false
    for (const entry of ranked) {
      if (items.length >= maxItems) {
        truncated = true
        break
      }
      const antiPart = entry.item.antiPattern ? ` | avoid: ${entry.item.antiPattern}` : ''
      const line = `- [${entry.item.domain}, conf=${entry.item.confidence}] prefer: ${entry.item.preferredPattern}${antiPart}`
      const sep = lines.length > 0 ? 1 : 0
      if (usedChars + sep + line.length <= maxChars) {
        items.push(entry.item)
        lines.push(line)
        usedChars += sep + line.length
      } else {
        truncated = true
        break
      }
    }
    if (items.length < ranked.length) truncated = true

    const text = lines.join('\n')
    const anchors = [...new Set(items.map(i => i.preferredPattern).filter(Boolean))]
    const antiExamples = [...new Set(items.map(i => i.antiPattern).filter(Boolean))]
    return { items, anchors, antiExamples, totalChars: text.length, truncated, text }
  }

  retireTaste(id: string): TastePreferenceRecord {
    const existing = this.#db
      .prepare('SELECT * FROM taste_preferences WHERE id = ?')
      .get(id) as TastePreferenceRow | undefined
    if (!existing) {
      throw new Error(`Unknown taste preference: ${id}`)
    }
    const nowIso = new Date().toISOString()
    this.#db
      .prepare("UPDATE taste_preferences SET status = 'retired', updated_at = ? WHERE id = ?")
      .run(nowIso, id)
    const updated = this.#db
      .prepare('SELECT * FROM taste_preferences WHERE id = ?')
      .get(id) as TastePreferenceRow
    return rowToTastePreference(updated)
  }

  getById(id: string): LessonRecord | null {
    const row = this.#db.prepare('SELECT * FROM lessons WHERE id = ?').get(id) as LessonRow | undefined
    return row ? rowToLesson(row) : null
  }

  close(): void {
    this.#db.close()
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

function splitCsv(raw?: string): string[] {
  if (!raw) return []
  return raw
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
}

function runCli(): void {
  const { positionals, values } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      db: { type: 'string' },
      repo: { type: 'string' },
      root: { type: 'string' },
      'bb-db': { type: 'string' },
      id: { type: 'string' },
      fingerprint: { type: 'string' },
      files: { type: 'string' },
      patterns: { type: 'string' },
      paths: { type: 'string' },
      error: { type: 'string' },
      'error-signature': { type: 'string' },
      rule: { type: 'string' },
      'rule-text': { type: 'string' },
      sha: { type: 'string' },
      'source-sha': { type: 'string' },
      status: { type: 'string' },
      'verified-at': { type: 'string' },
      json: { type: 'string' },
      query: { type: 'string' },
      'max-chars': { type: 'string' },
      'max-items': { type: 'string' },
      'max-patches': { type: 'string' },
      'min-hits': { type: 'string' },
      'ttl-days': { type: 'string' },
      now: { type: 'string' },
      'dry-run': { type: 'boolean' },
      'no-disk-check': { type: 'boolean' },
      'include-deprecated': { type: 'boolean' },
      'include-promoted': { type: 'boolean' },
      force: { type: 'boolean' },
      reason: { type: 'string' },
      cases: { type: 'string' },
      'min-delta': { type: 'string' },
      domain: { type: 'string' },
      chosen: { type: 'string' },
      rejected: { type: 'string' },
      annotation: { type: 'string' },
      'card-id': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })

  if (values.help) {
    process.stdout.write(
      [
        'Usage: node runtime/memory.mts <retain|ingest-blackboard|recall|compile|prune|stats|patches|mount-patch|unmount-patch|rollback-patch|ab-verify|taste-record|taste-recall|taste-list|taste-retire> [options]',
        '  --db <path>                  SQLite DB path (or RSI_MEMORY_DB)',
        '  --repo, --root <dir>         Repository path/identifier',
        '  --bb-db <path>               Explicit blackboard SQLite DB path',
        '  --rule, --rule-text <text>   Lesson rule text for retain',
        '  --error, --error-signature   Error signature',
        '  --files, --patterns <csv>    Comma-separated file patterns',
        '  --fingerprint <fp>           Explicit deduplication fingerprint',
        '  --sha, --source-sha <sha>    Source commit SHA',
        '  --status <st>                candidate | promoted | deprecated | mounted | disabled | rolled_back',
        '  --json <json>                JSON payload (or @file)',
        '  --query <text>               Search query for recall / taste-recall',
        '  --paths <csv>                Target paths for recall',
        '  --max-chars <n>              Max character cap (recall / compile)',
        '  --max-items <n>              Max returned items (recall)',
        '  --min-hits <n>               Min hitCount for compile (default: 2)',
        '  --ttl-days <n>               TTL days for prune (default: 30)',
        '  --dry-run                    Preview prune without modifying DB',
        '  --id <id>                    Target patch or taste preference id',
        '  --force                      Force mount without A/B verification',
        '  --reason <text>              Rollback reason',
        '  --cases <json|@file>         Paired A/B test cases JSON array',
        '  --min-delta <n>              Min mean A/B score delta (default: 0.05)',
        '  --domain <domain>            Taste domain (ui|architecture|code_style|copy|workflow|general)',
        '  --chosen <label>             Chosen option label for taste-record',
        '  --rejected <csv>             Comma-separated rejected labels for taste-record',
        '  --annotation <text>          Rationale annotation for taste-record',
        '  --card-id <id>               Source inbox card id for taste-record',
      ].join('\n') + '\n',
    )
    return
  }

  const cmd = positionals[0] ?? 'stats'
  const dbPath = resolveMemoryDbPath(values.db)
  const store = new CompoundMemoryStore(dbPath)
  const repo = values.repo ?? values.root

  try {
    if (cmd === 'retain') {
      let input: RetainLessonInput
      if (values.json) {
        const parsed = JSON.parse(values.json) as Partial<RetainLessonInput>
        input = {
          id: values.id ?? parsed.id,
          repo: repo ?? parsed.repo,
          fingerprint: values.fingerprint ?? parsed.fingerprint,
          filePatterns: values.files || values.patterns ? splitCsv(values.files ?? values.patterns) : parsed.filePatterns,
          errorSignature: values.error ?? values['error-signature'] ?? parsed.errorSignature,
          ruleText: values.rule ?? values['rule-text'] ?? parsed.ruleText ?? '',
          sourceSha: values.sha ?? values['source-sha'] ?? parsed.sourceSha,
          hitCount: parsed.hitCount,
          recallCount: parsed.recallCount,
          lastVerifiedAt: values['verified-at'] ?? parsed.lastVerifiedAt,
          status: (values.status as LessonStatus | undefined) ?? parsed.status,
        }
      } else {
        input = {
          id: values.id,
          repo,
          fingerprint: values.fingerprint,
          filePatterns: splitCsv(values.files ?? values.patterns),
          errorSignature: values.error ?? values['error-signature'],
          ruleText: values.rule ?? values['rule-text'] ?? positionals[1] ?? '',
          sourceSha: values.sha ?? values['source-sha'],
          lastVerifiedAt: values['verified-at'],
          status: values.status as LessonStatus | undefined,
        }
      }
      const result = store.retain(input)
      process.stdout.write(`${JSON.stringify({ ok: true, dbPath: store.dbPath, ...result })}\n`)
      return
    }

    if (cmd === 'ingest-blackboard') {
      const targetRepo = repo ?? '.'
      const result = store.ingestBlackboard(targetRepo, { bbDbPath: values['bb-db'] })
      process.stdout.write(`${JSON.stringify({ ok: true, memoryDbPath: store.dbPath, ...result })}\n`)
      return
    }

    if (cmd === 'recall') {
      const query = values.query ?? positionals[1] ?? ''
      const result = store.recall(query, {
        repo,
        paths: splitCsv(values.paths ?? values.files),
        errorSignature: values.error ?? values['error-signature'],
        maxChars: values['max-chars'] ? Number(values['max-chars']) : undefined,
        maxItems: values['max-items'] ? Number(values['max-items']) : undefined,
        includeDeprecated: Boolean(values['include-deprecated']),
      })
      process.stdout.write(`${JSON.stringify({ ok: true, dbPath: store.dbPath, ...result })}\n`)
      return
    }

    if (cmd === 'compile') {
      const result = store.compile({
        repo,
        minHits: values['min-hits'] ? Number(values['min-hits']) : undefined,
        maxChars: values['max-chars'] ? Number(values['max-chars']) : undefined,
        maxPatches: values['max-patches'] ? Number(values['max-patches']) : undefined,
        includePromoted: Boolean(values['include-promoted']),
      })
      process.stdout.write(`${JSON.stringify({ ok: true, dbPath: store.dbPath, ...result })}\n`)
      return
    }

    if (cmd === 'prune') {
      const result = store.prune({
        repo,
        ttlDays: values['ttl-days'] ? Number(values['ttl-days']) : undefined,
        nowIso: values.now,
        checkDiskPaths: !values['no-disk-check'],
        dryRun: Boolean(values['dry-run']),
      })
      process.stdout.write(`${JSON.stringify({ ok: true, dbPath: store.dbPath, ...result })}\n`)
      return
    }

    if (cmd === 'stats') {
      const result = store.stats({ repo })
      process.stdout.write(`${JSON.stringify({ ok: true, ...result })}\n`)
      return
    }

    if (cmd === 'patches') {
      const patches = store.listPatches({
        repo,
        status: values.status ? normalizePatchStatus(values.status) : undefined,
      })
      process.stdout.write(`${JSON.stringify({ ok: true, dbPath: store.dbPath, patches })}\n`)
      return
    }

    if (cmd === 'mount-patch') {
      const patchId = values.id ?? positionals[1] ?? ''
      if (!patchId) throw new Error('mount-patch requires --id <patch_id>')
      const patch = store.mountPatch(patchId, { force: Boolean(values.force) })
      process.stdout.write(`${JSON.stringify({ ok: true, dbPath: store.dbPath, patch })}\n`)
      return
    }

    if (cmd === 'unmount-patch') {
      const patchId = values.id ?? positionals[1] ?? ''
      if (!patchId) throw new Error('unmount-patch requires --id <patch_id>')
      const patch = store.unmountPatch(patchId)
      process.stdout.write(`${JSON.stringify({ ok: true, dbPath: store.dbPath, patch })}\n`)
      return
    }

    if (cmd === 'rollback-patch') {
      const patchId = values.id ?? positionals[1] ?? ''
      if (!patchId) throw new Error('rollback-patch requires --id <patch_id>')
      const patch = store.rollbackPatch(patchId, values.reason ?? 'manual_rollback')
      process.stdout.write(`${JSON.stringify({ ok: true, dbPath: store.dbPath, patch })}\n`)
      return
    }

    if (cmd === 'ab-verify') {
      const patchId = values.id ?? positionals[1] ?? ''
      if (!patchId) throw new Error('ab-verify requires --id <patch_id>')
      const rawCases = values.cases ?? values.json ?? ''
      if (!rawCases) throw new Error('ab-verify requires --cases <json|@file>')
      const casesText = rawCases.trim().startsWith('@')
        ? readFileSync(resolve(rawCases.trim().slice(1)), 'utf8')
        : rawCases
      const cases = JSON.parse(casesText) as PairedAbCase[]
      const result = store.verifyPatchPairedAB(patchId, cases, {
        minMeanDelta: values['min-delta'] ? Number(values['min-delta']) : undefined,
      })
      process.stdout.write(`${JSON.stringify({ ok: true, dbPath: store.dbPath, ...result })}\n`)
      return
    }

    if (cmd === 'taste-record') {
      let input: TasteSelectionInput
      if (values.json) {
        const jsonText = values.json.trim().startsWith('@')
          ? readFileSync(resolve(values.json.trim().slice(1)), 'utf8')
          : values.json
        const parsed = JSON.parse(jsonText) as Partial<TasteSelectionInput>
        input = {
          repo: repo ?? parsed.repo,
          domain: values.domain ? normalizeTasteDomain(values.domain) : parsed.domain,
          chosenLabel: values.chosen ?? parsed.chosenLabel ?? '',
          rejectedLabels: values.rejected ? splitCsv(values.rejected) : parsed.rejectedLabels,
          chosenSummary: parsed.chosenSummary,
          rejectedSummaries: parsed.rejectedSummaries,
          annotation: values.annotation ?? parsed.annotation,
          cardId: values['card-id'] ?? parsed.cardId,
        }
      } else {
        input = {
          repo,
          domain: values.domain ? normalizeTasteDomain(values.domain) : undefined,
          chosenLabel: values.chosen ?? positionals[1] ?? '',
          rejectedLabels: splitCsv(values.rejected),
          annotation: values.annotation,
          cardId: values['card-id'],
        }
      }
      const result = store.recordTasteSelection(input)
      process.stdout.write(`${JSON.stringify({ ok: true, dbPath: store.dbPath, ...result })}\n`)
      return
    }

    if (cmd === 'taste-recall') {
      const result = store.recallTaste({
        repo,
        domain: values.domain ? normalizeTasteDomain(values.domain) : undefined,
        query: values.query ?? positionals[1] ?? '',
        maxItems: values['max-items'] ? Number(values['max-items']) : undefined,
        maxChars: values['max-chars'] ? Number(values['max-chars']) : undefined,
      })
      process.stdout.write(`${JSON.stringify({ ok: true, dbPath: store.dbPath, ...result })}\n`)
      return
    }

    if (cmd === 'taste-list') {
      const items = store.listTaste({
        repo,
        domain: values.domain ? normalizeTasteDomain(values.domain) : undefined,
        status: values.status ? normalizeTasteStatus(values.status) : undefined,
      })
      process.stdout.write(`${JSON.stringify({ ok: true, dbPath: store.dbPath, items })}\n`)
      return
    }

    if (cmd === 'taste-retire') {
      const id = values.id ?? positionals[1] ?? ''
      if (!id) throw new Error('taste-retire requires --id <taste_id>')
      const item = store.retireTaste(id)
      process.stdout.write(`${JSON.stringify({ ok: true, dbPath: store.dbPath, item })}\n`)
      return
    }

    throw new Error(`unknown memory subcommand: ${cmd}`)
  } finally {
    store.close()
  }
}

if (isDirectCliRun()) {
  try {
    runCli()
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    process.stdout.write(`${JSON.stringify({ ok: false, error: message })}\n`)
    process.exitCode = 1
  }
}
