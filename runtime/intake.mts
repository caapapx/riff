import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { loadDials, type ExecutionDials, type TasteAnchorMode } from './dials.mts'

export const INTENT_SCHEMA = 'rsi-intent/v1' as const
export const BACKLOG_SCHEMA = 'rsi-backlog/v1' as const

export type MachineAssertion = {
  id: string
  kind: 'file_exists' | 'test_pass' | 'typecheck' | 'command' | 'schema' | 'dom_check' | 'non_regression'
  description: string
  command?: string
  targetPaths?: string[]
  required: boolean
}

export type TasteCheckItem = {
  id: string
  category: 'visual' | 'architecture' | 'ergonomics' | 'copy' | 'anti_pattern'
  description: string
  anchorMode: TasteAnchorMode
  weight: number
}

export type IntakeSourceRef = {
  kind: 'prompt' | 'spec' | 'prototype' | 'reference_repo'
  ref: string
  digest: string
}

export type IntakeBacklogTask = {
  id: string
  taskId: string
  goal: string
  why: string
  owns: string[]
  mustNotTouch: string[]
  doneMeans: string[]
  status: 'open'
  effort: 'low' | 'medium' | 'high' | 'xhigh'
  topology: 'direct' | 'blackboard' | 'supervisor'
}

export type IntentIR = {
  schema: 'rsi-intent/v1'
  intent_id: string
  created_at: string
  title: string
  summary: string
  sources: IntakeSourceRef[]
  ambiguity_score: number // 0.0 (clear) .. 1.0 (ambiguous)
  ambiguity_reasons: string[]
  machine_assertions: MachineAssertion[]
  taste_checks: TasteCheckItem[]
  taste_anchor_mode: TasteAnchorMode
  taste_anchors: string[]
  taste_anti_examples: string[]
  suggested_owns: string[]
  must_not_touch: string[]
  tasks: IntakeBacklogTask[]
}

export type IntakeCompilerPort = {
  compile?(ctx: {
    prompt: string
    specText: string
    prototypeSummaries: string[]
    referenceSummary: string
  }): Promise<Partial<IntentIR>> | Partial<IntentIR>
}

export type IntakeInput = {
  repoRoot?: string
  prompt?: string
  specPath?: string
  specText?: string
  prototypePaths?: readonly string[]
  referenceRepo?: string
  dials?: ExecutionDials
  tasteAnchors?: readonly string[]
  tasteAntiExamples?: readonly string[]
  dryRun?: boolean
  compilerPort?: IntakeCompilerPort
  nowIso?: string
}

export type IntakeBacklogFile = {
  schema: 'rsi-backlog/v1'
  intent_id: string
  generated_at: string
  tasks: IntakeBacklogTask[]
}

export type IntakeCompileResult = {
  ok: boolean
  intentPath: string
  backlogPath: string
  written: boolean
  intent: IntentIR
  backlog: IntakeBacklogFile
}

export type PrototypeInspection = {
  path: string
  relPath: string
  kind: 'html' | 'svg' | 'image' | 'other'
  byteSize: number
  digest: string
  title?: string
  width?: number
  height?: number
  viewBox?: string
  domIds: string[]
  testIds: string[]
  headings: string[]
  components: string[]
  cssTokens: string[]
  summary: string
}

export type ReferenceRepoInspection = {
  ref: string
  kind: 'local_repo' | 'remote_url' | 'repo_id'
  digest: string
  name?: string
  description?: string
  scripts: string[]
  dependencies: string[]
  files: string[]
  readmeExcerpt?: string
  summary: string
}

const DEFAULT_MUST_NOT_TOUCH = ['.rsi/**', 'AGENTS.md', 'PROJECT.md', 'tests/**']
const SKIP_TREE_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '__pycache__', '.venv'])
const MIME_OR_SCHEMA_TOKENS = new Set([
  'text/html',
  'text/plain',
  'text/css',
  'application/json',
  'application/javascript',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/svg+xml',
  'rsi-dials/v1',
  'rsi-intent/v1',
  'rsi-backlog/v1',
  'rsi-replay/v1',
])

function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

function uniqueStrings(items: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    const cleaned = item.trim()
    if (!cleaned || seen.has(cleaned)) continue
    seen.add(cleaned)
    out.push(cleaned)
  }
  return out
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0.5
  return Math.round(Math.max(0, Math.min(1, value)) * 100) / 100
}

function slugify(raw: string, fallback = 'task'): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  return cleaned || fallback
}

function writeJsonAtomic(filePath: string, payload: unknown): void {
  const dir = dirname(filePath)
  mkdirSync(dir, { recursive: true })
  const tmpPath = join(dir, `.${basename(filePath)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`)
  try {
    writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    renameSync(tmpPath, filePath)
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath)
    } catch {
      // Best-effort cleanup
    }
    throw err
  }
}

export function resolveIntentPath(repoRoot = '.', explicitPath?: string): string {
  if (explicitPath && explicitPath.trim()) {
    return resolve(repoRoot, explicitPath.trim())
  }
  return resolve(repoRoot, '.rsi', 'intent.json')
}

export function resolveBacklogPath(repoRoot = '.', explicitPath?: string): string {
  if (explicitPath && explicitPath.trim()) {
    return resolve(repoRoot, explicitPath.trim())
  }
  return resolve(repoRoot, '.rsi', 'backlog.json')
}

function parsePngDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24) return null
  const pngSig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  for (let i = 0; i < pngSig.length; i++) {
    if (buf[i] !== pngSig[i]) return null
  }
  const chunkType = buf.subarray(12, 16).toString('ascii')
  if (chunkType !== 'IHDR') return null
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  return width > 0 && height > 0 ? { width, height } : null
}

function parseJpegDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null
  let offset = 2
  while (offset + 3 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1
      continue
    }
    while (offset < buf.length && buf[offset] === 0xff) offset += 1
    if (offset >= buf.length) break
    const marker = buf[offset]
    offset += 1
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue
    }
    if (offset + 1 >= buf.length) break
    const segLen = buf.readUInt16BE(offset)
    if (segLen < 2 || offset + segLen > buf.length) break
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    if (isSof && segLen >= 7 && offset + 7 <= buf.length) {
      const height = buf.readUInt16BE(offset + 3)
      const width = buf.readUInt16BE(offset + 5)
      return width > 0 && height > 0 ? { width, height } : null
    }
    offset += segLen
  }
  return null
}

function parseWebpDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 30) return null
  if (buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WEBP') {
    return null
  }
  const chunk = buf.subarray(12, 16).toString('ascii')
  if (chunk === 'VP8X' && buf.length >= 30) {
    const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16))
    const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))
    return width > 0 && height > 0 ? { width, height } : null
  }
  if (chunk === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
    const bits = buf.readUInt32LE(21)
    const width = (bits & 0x3fff) + 1
    const height = ((bits >> 14) & 0x3fff) + 1
    return width > 0 && height > 0 ? { width, height } : null
  }
  if (chunk === 'VP8 ' && buf.length >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
    const width = buf.readUInt16LE(26) & 0x3fff
    const height = buf.readUInt16LE(28) & 0x3fff
    return width > 0 && height > 0 ? { width, height } : null
  }
  return null
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

export function inspectPrototypeFile(filePath: string, repoRoot = '.'): PrototypeInspection {
  const root = resolve(repoRoot)
  const absPath = resolve(root, filePath)
  if (!existsSync(absPath)) {
    throw new Error(`Prototype file not found: ${filePath} (resolved: ${absPath})`)
  }
  const st = statSync(absPath)
  if (!st.isFile()) {
    throw new Error(`Prototype path is not a file: ${absPath}`)
  }

  const rawBuf = readFileSync(absPath)
  const digest = sha256Hex(rawBuf)
  const relPath = relative(root, absPath).replace(/\\/g, '/') || basename(absPath)
  const ext = extname(absPath).toLowerCase()

  if (ext === '.html' || ext === '.htm') {
    const text = rawBuf.toString('utf8')
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text)
    const title = titleMatch ? decodeXmlEntities(titleMatch[1]) : undefined

    const domIds: string[] = []
    const idRe = /\bid\s*=\s*["']([^"']+)["']/gi
    let m: RegExpExecArray | null
    while ((m = idRe.exec(text)) !== null && domIds.length < 40) {
      domIds.push(m[1].trim())
    }

    const testIds: string[] = []
    const testIdRe = /\bdata-testid\s*=\s*["']([^"']+)["']/gi
    while ((m = testIdRe.exec(text)) !== null && testIds.length < 40) {
      testIds.push(m[1].trim())
    }

    const headings: string[] = []
    const hRe = /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi
    while ((m = hRe.exec(text)) !== null && headings.length < 20) {
      const cleaned = decodeXmlEntities(m[1])
      if (cleaned) headings.push(cleaned)
    }

    const componentTags = new Set<string>()
    const stdTagRe = /<(header|nav|main|aside|footer|form|table|dialog|canvas|button|input|select|textarea)\b/gi
    while ((m = stdTagRe.exec(text)) !== null) {
      componentTags.add(m[1].toLowerCase())
    }
    const customTagRe = /<([a-z][a-z0-9]*-[a-z0-9-]+)\b/gi
    while ((m = customTagRe.exec(text)) !== null) {
      componentTags.add(m[1].toLowerCase())
    }

    const cssTokens: string[] = []
    const varRe = /(--[a-z0-9-]+)\s*:/gi
    while ((m = varRe.exec(text)) !== null && cssTokens.length < 30) {
      cssTokens.push(m[1])
    }

    const components = [...componentTags].sort()
    const uniqIds = uniqueStrings(domIds)
    const uniqTestIds = uniqueStrings(testIds)
    const uniqHeadings = uniqueStrings(headings)
    const uniqTokens = uniqueStrings(cssTokens)
    const summaryParts = [
      `HTML prototype ${relPath} (${rawBuf.length}B)`,
      title ? `title="${title}"` : '',
      uniqHeadings.length ? `headings=[${uniqHeadings.slice(0, 4).join('; ')}]` : '',
      uniqIds.length ? `ids=[${uniqIds.slice(0, 8).join(', ')}]` : '',
      components.length ? `components=[${components.join(', ')}]` : '',
    ].filter(Boolean)

    return {
      path: absPath,
      relPath,
      kind: 'html',
      byteSize: rawBuf.length,
      digest,
      ...(title ? { title } : {}),
      domIds: uniqIds,
      testIds: uniqTestIds,
      headings: uniqHeadings,
      components,
      cssTokens: uniqTokens,
      summary: summaryParts.join(' · '),
    }
  }

  if (ext === '.svg') {
    const text = rawBuf.toString('utf8')
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text)
    const title = titleMatch ? decodeXmlEntities(titleMatch[1]) : undefined
    const viewBoxMatch = /<svg\b[^>]*\bviewBox\s*=\s*["']([^"']+)["']/i.exec(text)
    const widthMatch = /<svg\b[^>]*\bwidth\s*=\s*["'](\d+(?:\.\d+)?)/i.exec(text)
    const heightMatch = /<svg\b[^>]*\bheight\s*=\s*["'](\d+(?:\.\d+)?)/i.exec(text)
    const width = widthMatch ? Number(widthMatch[1]) : undefined
    const height = heightMatch ? Number(heightMatch[1]) : undefined
    const viewBox = viewBoxMatch ? viewBoxMatch[1].trim() : undefined

    const domIds: string[] = []
    const idRe = /\bid\s*=\s*["']([^"']+)["']/gi
    let m: RegExpExecArray | null
    while ((m = idRe.exec(text)) !== null && domIds.length < 40) {
      domIds.push(m[1].trim())
    }
    const uniqIds = uniqueStrings(domIds)
    const shapeTags = new Set<string>()
    const shapeRe = /<(svg|g|rect|circle|path|text|line|polygon)\b/gi
    while ((m = shapeRe.exec(text)) !== null) {
      shapeTags.add(m[1].toLowerCase())
    }
    const components = [...shapeTags].sort()
    const summaryParts = [
      `SVG prototype ${relPath} (${rawBuf.length}B)`,
      title ? `title="${title}"` : '',
      viewBox ? `viewBox="${viewBox}"` : width && height ? `${width}x${height}` : '',
      uniqIds.length ? `ids=[${uniqIds.slice(0, 8).join(', ')}]` : '',
    ].filter(Boolean)

    return {
      path: absPath,
      relPath,
      kind: 'svg',
      byteSize: rawBuf.length,
      digest,
      ...(title ? { title } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(viewBox ? { viewBox } : {}),
      domIds: uniqIds,
      testIds: [],
      headings: title ? [title] : [],
      components,
      cssTokens: [],
      summary: summaryParts.join(' · '),
    }
  }

  if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp') {
    const dims =
      ext === '.png'
        ? parsePngDimensions(rawBuf)
        : ext === '.webp'
          ? parseWebpDimensions(rawBuf)
          : parseJpegDimensions(rawBuf)
    const label = ext.slice(1).toUpperCase()
    const dimText = dims ? `${dims.width}x${dims.height}` : 'unknown-dimensions'
    return {
      path: absPath,
      relPath,
      kind: 'image',
      byteSize: rawBuf.length,
      digest,
      ...(dims ? { width: dims.width, height: dims.height } : {}),
      domIds: [],
      testIds: [],
      headings: [],
      components: [],
      cssTokens: [],
      summary: `${label} image prototype ${relPath} (${dimText}, ${rawBuf.length}B, sha256=${digest.slice(0, 12)})`,
    }
  }

  return {
    path: absPath,
    relPath,
    kind: 'other',
    byteSize: rawBuf.length,
    digest,
    domIds: [],
    testIds: [],
    headings: [],
    components: [],
    cssTokens: [],
    summary: `Prototype artifact ${relPath} (${rawBuf.length}B, sha256=${digest.slice(0, 12)})`,
  }
}

function collectShallowTree(dir: string, root: string, depth = 0, out: string[] = []): string[] {
  if (depth > 2 || out.length >= 60 || !existsSync(dir)) return out
  let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>
  try {
    entries = readdirSync(dir, { withFileTypes: true, encoding: 'utf8' }).sort((a, b) => a.name.localeCompare(b.name))
  } catch {
    return out
  }
  for (const ent of entries) {
    if (out.length >= 60) break
    if (SKIP_TREE_DIRS.has(ent.name)) continue
    const full = join(dir, ent.name)
    const rel = relative(root, full).replace(/\\/g, '/')
    if (ent.isDirectory()) {
      out.push(`${rel}/`)
      collectShallowTree(full, root, depth + 1, out)
    } else if (ent.isFile()) {
      out.push(rel)
    }
  }
  return out
}

export function inspectReferenceRepo(ref: string, repoRoot = '.'): ReferenceRepoInspection {
  const cleaned = ref.trim()
  if (!cleaned) {
    throw new Error('referenceRepo must be non-empty when provided')
  }

  const candidateLocal = resolve(repoRoot, cleaned)
  if (existsSync(candidateLocal)) {
    const st = statSync(candidateLocal)
    if (!st.isDirectory()) {
      throw new Error(`Reference repository path is not a directory: ${candidateLocal}`)
    }
    const files = collectShallowTree(candidateLocal, candidateLocal)
    let pkgName: string | undefined
    let pkgDesc: string | undefined
    let scripts: string[] = []
    let dependencies: string[] = []
    const pkgPath = join(candidateLocal, 'package.json')
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as Record<string, unknown>
        if (typeof pkg.name === 'string' && pkg.name.trim()) pkgName = pkg.name.trim()
        if (typeof pkg.description === 'string' && pkg.description.trim()) pkgDesc = pkg.description.trim()
        if (pkg.scripts && typeof pkg.scripts === 'object' && !Array.isArray(pkg.scripts)) {
          scripts = Object.keys(pkg.scripts as Record<string, unknown>)
        }
        const depsObj =
          pkg.dependencies && typeof pkg.dependencies === 'object' && !Array.isArray(pkg.dependencies)
            ? Object.keys(pkg.dependencies as Record<string, unknown>)
            : []
        const devDepsObj =
          pkg.devDependencies && typeof pkg.devDependencies === 'object' && !Array.isArray(pkg.devDependencies)
            ? Object.keys(pkg.devDependencies as Record<string, unknown>)
            : []
        dependencies = uniqueStrings([...depsObj, ...devDepsObj])
      } catch {
        // Ignore malformed package.json in reference repo
      }
    }

    let readmeExcerpt: string | undefined
    for (const candidateReadme of ['README.md', 'readme.md', 'README.txt']) {
      const readmePath = join(candidateLocal, candidateReadme)
      if (existsSync(readmePath) && statSync(readmePath).isFile()) {
        try {
          readmeExcerpt = readFileSync(readmePath, 'utf8')
            .split(/\r?\n/)
            .slice(0, 24)
            .join('\n')
            .trim()
            .slice(0, 800)
          break
        } catch {
          // Ignore unreadable README
        }
      }
    }

    const digest = sha256Hex(
      JSON.stringify({
        ref: cleaned,
        pkgName: pkgName ?? '',
        scripts,
        files,
        readmeExcerpt: readmeExcerpt ?? '',
      }),
    )

    const summary = [
      `Local reference repo ${pkgName || basename(candidateLocal)} (${files.length} tree entries)`,
      pkgDesc ? `desc="${pkgDesc}"` : '',
      scripts.length ? `scripts=[${scripts.join(', ')}]` : '',
      readmeExcerpt ? `readme="${readmeExcerpt.split(/\r?\n/)[0]?.replace(/^#+\s*/, '') ?? ''}"` : '',
    ]
      .filter(Boolean)
      .join(' · ')

    return {
      ref: cleaned,
      kind: 'local_repo',
      digest,
      ...(pkgName ? { name: pkgName } : {}),
      ...(pkgDesc ? { description: pkgDesc } : {}),
      scripts,
      dependencies,
      files,
      ...(readmeExcerpt ? { readmeExcerpt } : {}),
      summary,
    }
  }

  const isUrl = /^(?:https?:\/\/|ssh:\/\/|git@)/i.test(cleaned)
  const isOwnerRepo = /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(cleaned)
  if (!isUrl && !isOwnerRepo) {
    throw new Error(`Reference repository directory not found: ${cleaned} (resolved: ${candidateLocal})`)
  }

  return {
    ref: cleaned,
    kind: isUrl ? 'remote_url' : 'repo_id',
    digest: sha256Hex(cleaned),
    scripts: [],
    dependencies: [],
    files: [],
    summary: `External reference repo metadata (${isUrl ? 'url' : 'id'}): ${cleaned}`,
  }
}

function extractCandidatePaths(text: string): string[] {
  const withoutUrls = text.replace(/https?:\/\/\S+/gi, ' ')
  const found: string[] = []
  const pathRe = /(?:^|[\s`"'(\[])((?:\.?\.?\/)?(?:[a-zA-Z0-9._-]+\/)+[a-zA-Z0-9._*-]+\/?|[a-zA-Z0-9._-]+\.(?:mts|ts|tsx|js|jsx|mjs|py|json|md|html|css|svg))\b/g
  let m: RegExpExecArray | null
  while ((m = pathRe.exec(withoutUrls)) !== null) {
    const raw = m[1].replace(/^\.\//, '').replace(/[),.;:'"`]+$/, '')
    if (!raw || raw.length < 3) continue
    if (MIME_OR_SCHEMA_TOKENS.has(raw.toLowerCase())) continue
    if (/^\d+\.\d+/.test(raw)) continue
    found.push(raw)
  }
  return uniqueStrings(found)
}

function extractTitle(prompt: string, specText: string, prototypes: readonly PrototypeInspection[]): string {
  const headingMatch = /^#\s+(.+)$/m.exec(specText)
  if (headingMatch && headingMatch[1].trim()) {
    return headingMatch[1].trim().slice(0, 120)
  }
  if (prompt.trim()) {
    const firstLine = prompt.trim().split(/\r?\n/)[0].trim()
    return firstLine.length > 100 ? `${firstLine.slice(0, 97)}...` : firstLine
  }
  for (const proto of prototypes) {
    if (proto.title) return proto.title.slice(0, 120)
    if (proto.headings[0]) return proto.headings[0].slice(0, 120)
  }
  return 'Compiled Intent'
}

function computeAmbiguity(params: {
  prompt: string
  specText: string
  targetPaths: readonly string[]
  prototypes: readonly PrototypeInspection[]
  referenceRepo?: ReferenceRepoInspection
}): { score: number; reasons: string[] } {
  const combined = [params.prompt, params.specText].filter(Boolean).join('\n').trim()
  const words = combined.split(/\s+/).filter(Boolean)
  const reasons: string[] = []
  let score = 0.5

  const hasSpecStructure = /^#{1,3}\s+/m.test(params.specText) || /^[-*]\s+(?:\[[ xX]\]\s+)?/m.test(params.specText)
  const hasAcceptanceKeywords =
    /\b(?:accept(?:ance)?|assert(?:ion)?|verify|verification|test|must|should|endpoint|schema|return|status)\b|验收|断言|测试|返回/i.test(
      combined,
    )
  const hasVagueTerms =
    /\b(?:improve|better|nice|polish|fix it|make it good|clean up|optimize|enhance|refactor everything)\b|优化一下|改好|美化|随便|看着办/i.test(
      combined,
    )

  if (!params.prompt.trim() && !params.specText.trim()) {
    score += 0.25
    reasons.push('missing_textual_requirements')
  } else if ((combined.length < 40 || (words.length < 6 && !params.specText.trim()))) {
    score += 0.25
    reasons.push('prompt_too_brief')
  }

  if (params.targetPaths.length === 0 && params.prototypes.length === 0) {
    score += 0.15
    reasons.push('no_target_paths_identified')
  }

  if (hasVagueTerms && !hasSpecStructure && !hasAcceptanceKeywords) {
    score += 0.15
    reasons.push('vague_objective_without_metrics')
  }

  if (!hasAcceptanceKeywords && !hasSpecStructure) {
    score += 0.1
    reasons.push('no_explicit_acceptance_criteria')
  }

  if (params.specText.trim().length >= 120 || hasSpecStructure) {
    score -= 0.2
  } else if (params.specText.trim().length > 0) {
    score -= 0.1
  }

  if (params.targetPaths.length > 0) {
    score -= 0.15
  }

  if (params.prototypes.length > 0) {
    const hasDomProto = params.prototypes.some(p => p.kind === 'html' || p.kind === 'svg')
    score -= hasDomProto ? 0.15 : 0.1
  }

  if (params.referenceRepo) {
    score -= 0.1
  }

  if (words.length >= 12 && hasAcceptanceKeywords) {
    score -= 0.1
  }

  return {
    score: clamp01(score),
    reasons,
  }
}

function readPackageScripts(repoRoot: string): { hasTypecheck: boolean; hasTest: boolean; hasBuild: boolean } {
  const pkgPath = join(repoRoot, 'package.json')
  let hasTypecheck = existsSync(join(repoRoot, 'tsconfig.json'))
  let hasTest = false
  let hasBuild = false
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { scripts?: Record<string, unknown> }
      const scripts = pkg.scripts ?? {}
      if (typeof scripts.typecheck === 'string') hasTypecheck = true
      if (typeof scripts.test === 'string') hasTest = true
      if (typeof scripts.build === 'string') hasBuild = true
    } catch {
      // Ignore malformed package.json
    }
  }
  return { hasTypecheck, hasTest, hasBuild }
}

function deriveMachineAssertions(params: {
  repoRoot: string
  specPath?: string
  targetPaths: readonly string[]
  prototypes: readonly PrototypeInspection[]
  combinedText: string
  tasteAnchorMode: TasteAnchorMode
}): MachineAssertion[] {
  const assertions: MachineAssertion[] = []
  const pkgScripts = readPackageScripts(params.repoRoot)

  if (pkgScripts.hasTypecheck) {
    assertions.push({
      id: 'assert-typecheck',
      kind: 'typecheck',
      description: 'TypeScript static typecheck succeeds with zero errors',
      command: 'npm run typecheck',
      required: true,
    })
  }

  if (pkgScripts.hasTest) {
    assertions.push({
      id: 'assert-test-pass',
      kind: 'test_pass',
      description: 'Automated test suite passes without regressions',
      command: 'npm test',
      required: true,
    })
  }

  if (pkgScripts.hasBuild) {
    assertions.push({
      id: 'assert-build',
      kind: 'command',
      description: 'Project build command succeeds cleanly',
      command: 'npm run build',
      required: true,
    })
  }

  const fileTargets = uniqueStrings([
    ...(params.specPath ? [params.specPath] : []),
    ...params.targetPaths.filter(p => !p.endsWith('/')),
  ]).slice(0, 12)
  if (fileTargets.length > 0) {
    assertions.push({
      id: 'assert-target-files',
      kind: 'file_exists',
      description: `Target deliverables exist or are updated: ${fileTargets.join(', ')}`,
      targetPaths: fileTargets,
      required: true,
    })
  }

  const domPrototypes = params.prototypes.filter(p => p.domIds.length > 0 || p.components.length > 0 || p.testIds.length > 0)
  if (domPrototypes.length > 0) {
    const landmarkIds = uniqueStrings(domPrototypes.flatMap(p => [...p.domIds, ...p.testIds])).slice(0, 10)
    const comps = uniqueStrings(domPrototypes.flatMap(p => p.components)).slice(0, 10)
    assertions.push({
      id: 'assert-prototype-dom',
      kind: 'dom_check',
      description: `UI matches prototype DOM landmarks (${landmarkIds.length ? `ids: ${landmarkIds.join(', ')}` : `components: ${comps.join(', ')}`})`,
      targetPaths: domPrototypes.map(p => p.relPath),
      required: params.tasteAnchorMode === 'pixel_locked',
    })
  }

  if (/\b(?:json|schema|api|endpoint|sqlite|contract)\b/i.test(params.combinedText)) {
    assertions.push({
      id: 'assert-schema-contract',
      kind: 'schema',
      description: 'Serialized JSON / HTTP / schema outputs conform to defined contract fields',
      required: true,
    })
  }

  assertions.push({
    id: 'assert-non-regression',
    kind: 'non_regression',
    description: 'Existing passing tests and immutable lock constraints remain intact',
    required: true,
  })

  return assertions
}

function extractInlineAntiPatterns(text: string): string[] {
  const out: string[] = []
  const re = /(?:avoid|do not|don't|never|forbid|禁止|避免|不要)\s+([^\n.;!]{4,90})/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null && out.length < 10) {
    const phrase = m[1].trim()
    if (phrase) out.push(phrase)
  }
  return uniqueStrings(out)
}

function deriveTasteLayer(params: {
  anchorMode: TasteAnchorMode
  inputAnchors?: readonly string[]
  inputAntiExamples?: readonly string[]
  prototypes: readonly PrototypeInspection[]
  referenceRepo?: ReferenceRepoInspection
  combinedText: string
}): {
  tasteChecks: TasteCheckItem[]
  tasteAnchors: string[]
  tasteAntiExamples: string[]
} {
  const protoAnchors = params.prototypes.flatMap(p => {
    const items: string[] = []
    if (p.title) items.push(`Prototype title/surface: ${p.title}`)
    if (p.components.length > 0) items.push(`Prototype layout components (${p.relPath}): ${p.components.slice(0, 8).join(', ')}`)
    if (p.cssTokens.length > 0) items.push(`Prototype CSS tokens: ${p.cssTokens.slice(0, 8).join(', ')}`)
    if (p.width && p.height) items.push(`Prototype viewport/aspect (${p.relPath}): ${p.width}x${p.height}`)
    return items
  })

  const refAnchors = params.referenceRepo
    ? [
        params.referenceRepo.name
          ? `Reference repo style/conventions: ${params.referenceRepo.name}`
          : `Reference repo: ${params.referenceRepo.ref}`,
      ]
    : []

  const tasteAnchors = uniqueStrings([...(params.inputAnchors ?? []), ...protoAnchors, ...refAnchors])
  const inlineAntis = extractInlineAntiPatterns(params.combinedText)
  const defaultAntis =
    params.anchorMode === 'free'
      ? []
      : ['Excessive boilerplate or unrequested scope expansion outside owned paths', 'Cluttered redundant secondary labels in UI copy']
  const tasteAntiExamples = uniqueStrings([...(params.inputAntiExamples ?? []), ...inlineAntis, ...defaultAntis])

  const anchorWeight = params.anchorMode === 'pixel_locked' ? 1.0 : params.anchorMode === 'guided' ? 0.7 : 0.4
  const tasteChecks: TasteCheckItem[] = [
    {
      id: 'taste-architecture',
      category: 'architecture',
      description: 'Changes stay cohesive, cleanly modularized, and respect existing repository conventions',
      anchorMode: params.anchorMode,
      weight: anchorWeight,
    },
    {
      id: 'taste-ergonomics',
      category: 'ergonomics',
      description: 'Public APIs, CLI flags, and error messages are concise, predictable, and deterministic',
      anchorMode: params.anchorMode,
      weight: 0.7,
    },
  ]

  if (params.prototypes.length > 0 || /\b(?:ui|page|panel|html|css|component|button|layout|view|dashboard)\b/i.test(params.combinedText)) {
    tasteChecks.push({
      id: 'taste-visual',
      category: 'visual',
      description:
        params.anchorMode === 'pixel_locked'
          ? 'Rendered UI strictly adheres to prototype layout, tokens, and element hierarchy'
          : 'Rendered UI aligns with visual hierarchy and prototype cues without visual clutter',
      anchorMode: params.anchorMode,
      weight: params.anchorMode === 'pixel_locked' ? 1.0 : 0.8,
    })
    tasteChecks.push({
      id: 'taste-copy',
      category: 'copy',
      description: 'UI copy stays restrained without redundant explanations repeating headings or button labels',
      anchorMode: params.anchorMode,
      weight: 0.6,
    })
  }

  if (tasteAntiExamples.length > 0) {
    tasteChecks.push({
      id: 'taste-anti-patterns',
      category: 'anti_pattern',
      description: `Avoid anti-examples: ${tasteAntiExamples.slice(0, 4).join('; ')}`,
      anchorMode: params.anchorMode,
      weight: 1.0,
    })
  }

  return { tasteChecks, tasteAnchors, tasteAntiExamples }
}

function decomposeTasks(params: {
  intentId: string
  title: string
  summary: string
  prompt: string
  specText: string
  targetPaths: readonly string[]
  mustNotTouch: readonly string[]
  assertions: readonly MachineAssertion[]
  rigor: ExecutionDials['rigor']
}): IntakeBacklogTask[] {
  const defaultDoneMeans = params.assertions
    .filter(a => a.required)
    .map(a => (a.command ? `${a.description} (${a.command})` : a.description))
    .slice(0, 4)
  if (defaultDoneMeans.length === 0) {
    defaultDoneMeans.push('Relevant verification passes')
  }

  const effort: IntakeBacklogTask['effort'] =
    params.rigor === 'production' ? 'high' : params.rigor === 'prototype' ? 'low' : 'medium'

  const rawGoals: string[] = []
  const checklistOrBullets = params.specText.split(/\r?\n/)
  for (const line of checklistOrBullets) {
    const trimmed = line.trim()
    const mBullet = /^(?:[-*]|\d+\.)\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(trimmed)
    if (mBullet && mBullet[1].trim().length >= 8) {
      rawGoals.push(mBullet[1].trim())
    }
  }

  if (rawGoals.length === 0) {
    const headingRe = /^#{2,3}\s+(.+)$/gm
    let m: RegExpExecArray | null
    while ((m = headingRe.exec(params.specText)) !== null) {
      const h = m[1].trim()
      if (!/^(?:overview|context|background|references|notes|summary|table of contents)$/i.test(h)) {
        rawGoals.push(h)
      }
    }
  }

  if (rawGoals.length === 0 && params.prompt.trim()) {
    const clauses = params.prompt
      .split(/(?:\r?\n|;\s*)+/)
      .map(s => s.trim())
      .filter(s => s.length >= 6)
    if (clauses.length > 1 && clauses.length <= 5) {
      rawGoals.push(...clauses)
    } else {
      rawGoals.push(params.prompt.trim())
    }
  }

  if (rawGoals.length === 0) {
    rawGoals.push(params.title || 'Implement compiled intent')
  }

  const cappedGoals = uniqueStrings(rawGoals).slice(0, 8)
  const topology: IntakeBacklogTask['topology'] = cappedGoals.length >= 3 ? 'supervisor' : 'direct'

  return cappedGoals.map((goal, idx) => {
    const goalPaths = extractCandidatePaths(goal)
    const owns = goalPaths.length > 0 ? goalPaths : [...params.targetPaths]
    const taskSlug = slugify(goal, `step-${idx + 1}`)
    const id = `task-${idx + 1}-${taskSlug}`
    return {
      id,
      taskId: `${params.intentId}-${idx + 1}`,
      goal,
      why: `Derived from intent ${params.intentId}: ${params.summary.slice(0, 140)}`,
      owns,
      mustNotTouch: [...params.mustNotTouch],
      doneMeans: [...defaultDoneMeans],
      status: 'open',
      effort,
      topology,
    }
  })
}

function normalizeTasks(
  rawTasks: unknown,
  fallbackTasks: IntakeBacklogTask[],
  mustNotTouch: readonly string[],
): IntakeBacklogTask[] {
  if (!Array.isArray(rawTasks) || rawTasks.length === 0) return fallbackTasks
  const out: IntakeBacklogTask[] = []
  const seenIds = new Set<string>()
  for (let i = 0; i < rawTasks.length; i++) {
    const item = rawTasks[i]
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    const goal = typeof rec.goal === 'string' && rec.goal.trim() ? rec.goal.trim() : ''
    if (!goal) continue
    const rawId = typeof rec.taskId === 'string' && rec.taskId.trim()
      ? rec.taskId.trim()
      : typeof rec.id === 'string' && rec.id.trim()
        ? rec.id.trim()
        : `task-${i + 1}`
    if (seenIds.has(rawId)) continue
    seenIds.add(rawId)
    const effort =
      rec.effort === 'low' || rec.effort === 'medium' || rec.effort === 'high' || rec.effort === 'xhigh'
        ? rec.effort
        : 'medium'
    const topology =
      rec.topology === 'direct' || rec.topology === 'blackboard' || rec.topology === 'supervisor'
        ? rec.topology
        : 'direct'
    out.push({
      id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : rawId,
      taskId: rawId,
      goal,
      why: typeof rec.why === 'string' && rec.why.trim() ? rec.why.trim() : 'Compiled by intake port',
      owns: Array.isArray(rec.owns) ? uniqueStrings(rec.owns.map(String)) : [],
      mustNotTouch: Array.isArray(rec.mustNotTouch)
        ? uniqueStrings(rec.mustNotTouch.map(String))
        : [...mustNotTouch],
      doneMeans:
        Array.isArray(rec.doneMeans) && rec.doneMeans.length > 0
          ? uniqueStrings(rec.doneMeans.map(String))
          : ['Relevant verification passes'],
      status: 'open',
      effort,
      topology,
    })
  }
  return out.length > 0 ? out : fallbackTasks
}

export async function compileIntent(input: IntakeInput): Promise<IntakeCompileResult> {
  const repoRoot = resolve(input.repoRoot ?? '.')
  const prompt = (input.prompt ?? '').trim()

  let specText = (input.specText ?? '').trim()
  let resolvedSpecRef: string | undefined
  if (input.specPath && input.specPath.trim()) {
    const absSpec = resolve(repoRoot, input.specPath.trim())
    if (!existsSync(absSpec) || !statSync(absSpec).isFile()) {
      throw new Error(`Spec file not found: ${input.specPath} (resolved: ${absSpec})`)
    }
    const fileContent = readFileSync(absSpec, 'utf8').trim()
    resolvedSpecRef = relative(repoRoot, absSpec).replace(/\\/g, '/') || basename(absSpec)
    specText = specText ? `${fileContent}\n\n${specText}` : fileContent
  }

  const prototypes: PrototypeInspection[] = []
  for (const protoPath of input.prototypePaths ?? []) {
    if (!protoPath || !protoPath.trim()) continue
    prototypes.push(inspectPrototypeFile(protoPath.trim(), repoRoot))
  }

  const referenceRepo = input.referenceRepo?.trim()
    ? inspectReferenceRepo(input.referenceRepo.trim(), repoRoot)
    : undefined

  if (!prompt && !specText && prototypes.length === 0 && !referenceRepo) {
    throw new Error('Intake requires at least one of prompt, specPath, specText, prototypePaths, or referenceRepo')
  }

  const effectiveDials = input.dials ?? loadDials(repoRoot)
  const sources: IntakeSourceRef[] = []
  if (prompt) {
    sources.push({ kind: 'prompt', ref: 'inline:prompt', digest: sha256Hex(prompt) })
  }
  if (specText) {
    sources.push({ kind: 'spec', ref: resolvedSpecRef ?? 'inline:spec', digest: sha256Hex(specText) })
  }
  for (const proto of prototypes) {
    sources.push({ kind: 'prototype', ref: proto.relPath, digest: proto.digest })
  }
  if (referenceRepo) {
    sources.push({ kind: 'reference_repo', ref: referenceRepo.ref, digest: referenceRepo.digest })
  }

  const combinedText = [prompt, specText].filter(Boolean).join('\n\n')
  const targetPaths = extractCandidatePaths(combinedText)
  const ambiguity = computeAmbiguity({
    prompt,
    specText,
    targetPaths,
    prototypes,
    referenceRepo,
  })

  const title = extractTitle(prompt, specText, prototypes)
  const summaryParts = [
    prompt || specText.split(/\r?\n/)[0] || title,
    prototypes.length > 0 ? `prototypes(${prototypes.length}): ${prototypes.map(p => p.relPath).join(', ')}` : '',
    referenceRepo ? `ref=${referenceRepo.ref}` : '',
  ].filter(Boolean)
  const summary = summaryParts.join(' | ').slice(0, 400)

  const intentId = `intent-${sha256Hex(
    JSON.stringify({
      sources,
      tasteAnchor: effectiveDials.taste_anchor,
    }),
  ).slice(0, 12)}`

  const createdAt =
    input.nowIso && !Number.isNaN(Date.parse(input.nowIso))
      ? new Date(Date.parse(input.nowIso)).toISOString()
      : new Date().toISOString()

  const machineAssertions = deriveMachineAssertions({
    repoRoot,
    specPath: resolvedSpecRef,
    targetPaths,
    prototypes,
    combinedText,
    tasteAnchorMode: effectiveDials.taste_anchor,
  })

  const taste = deriveTasteLayer({
    anchorMode: effectiveDials.taste_anchor,
    inputAnchors: input.tasteAnchors,
    inputAntiExamples: input.tasteAntiExamples,
    prototypes,
    referenceRepo,
    combinedText,
  })

  const mustNotTouch = [...DEFAULT_MUST_NOT_TOUCH]
  const baseTasks = decomposeTasks({
    intentId,
    title,
    summary,
    prompt,
    specText,
    targetPaths,
    mustNotTouch,
    assertions: machineAssertions,
    rigor: effectiveDials.rigor,
  })

  let intent: IntentIR = {
    schema: INTENT_SCHEMA,
    intent_id: intentId,
    created_at: createdAt,
    title,
    summary,
    sources,
    ambiguity_score: ambiguity.score,
    ambiguity_reasons: ambiguity.reasons,
    machine_assertions: machineAssertions,
    taste_checks: taste.tasteChecks,
    taste_anchor_mode: effectiveDials.taste_anchor,
    taste_anchors: taste.tasteAnchors,
    taste_anti_examples: taste.tasteAntiExamples,
    suggested_owns: targetPaths,
    must_not_touch: mustNotTouch,
    tasks: baseTasks,
  }

  if (input.compilerPort?.compile) {
    const portPatch = await input.compilerPort.compile({
      prompt,
      specText,
      prototypeSummaries: prototypes.map(p => p.summary),
      referenceSummary: referenceRepo?.summary ?? '',
    })
    if (portPatch && typeof portPatch === 'object') {
      const mergedMustNotTouch =
        Array.isArray(portPatch.must_not_touch) && portPatch.must_not_touch.length > 0
          ? uniqueStrings(portPatch.must_not_touch)
          : intent.must_not_touch
      const mergedOwns = Array.isArray(portPatch.suggested_owns)
        ? uniqueStrings(portPatch.suggested_owns)
        : intent.suggested_owns
      const mergedAnchors = uniqueStrings([
        ...intent.taste_anchors,
        ...(Array.isArray(portPatch.taste_anchors) ? portPatch.taste_anchors : []),
      ])
      const mergedAnti = uniqueStrings([
        ...intent.taste_anti_examples,
        ...(Array.isArray(portPatch.taste_anti_examples) ? portPatch.taste_anti_examples : []),
      ])

      intent = {
        ...intent,
        ...(typeof portPatch.title === 'string' && portPatch.title.trim() ? { title: portPatch.title.trim() } : {}),
        ...(typeof portPatch.summary === 'string' && portPatch.summary.trim()
          ? { summary: portPatch.summary.trim() }
          : {}),
        ...(typeof portPatch.ambiguity_score === 'number' && Number.isFinite(portPatch.ambiguity_score)
          ? { ambiguity_score: clamp01(portPatch.ambiguity_score) }
          : {}),
        ...(Array.isArray(portPatch.ambiguity_reasons)
          ? { ambiguity_reasons: uniqueStrings(portPatch.ambiguity_reasons.map(String)) }
          : {}),
        ...(Array.isArray(portPatch.machine_assertions) && portPatch.machine_assertions.length > 0
          ? { machine_assertions: portPatch.machine_assertions }
          : {}),
        ...(Array.isArray(portPatch.taste_checks) && portPatch.taste_checks.length > 0
          ? { taste_checks: portPatch.taste_checks }
          : {}),
        taste_anchors: mergedAnchors,
        taste_anti_examples: mergedAnti,
        suggested_owns: mergedOwns,
        must_not_touch: mergedMustNotTouch,
        tasks: normalizeTasks(portPatch.tasks, intent.tasks, mergedMustNotTouch),
      }
    }
  }

  const backlog: IntakeBacklogFile = {
    schema: BACKLOG_SCHEMA,
    intent_id: intent.intent_id,
    generated_at: intent.created_at,
    tasks: intent.tasks,
  }

  const intentPath = resolveIntentPath(repoRoot)
  const backlogPath = resolveBacklogPath(repoRoot)
  const written = !input.dryRun
  if (written) {
    writeJsonAtomic(intentPath, intent)
    writeJsonAtomic(backlogPath, backlog)
  }

  return {
    ok: true,
    intentPath,
    backlogPath,
    written,
    intent,
    backlog,
  }
}

function cliUsage(): string {
  return [
    'Usage: rsi intake compile [options]',
    '',
    'Commands:',
    '  compile    Compile heterogeneous inputs into .rsi/intent.json & .rsi/backlog.json',
    '',
    'Options:',
    '  --root DIR              Repository root (default: .)',
    '  --prompt TEXT           Short prompt / goal statement',
    '  --spec PATH             Path to markdown/text specification',
    '  --prototype PATH        Prototype HTML/SVG/PNG/JPG/WEBP path (repeatable)',
    '  --ref-repo PATH_OR_URL  Reference repository path, URL, or owner/repo id',
    '  --taste-anchor MODE     Override taste anchor mode (free|guided|pixel_locked)',
    '  --dry-run               Compile without writing .rsi/intent.json or .rsi/backlog.json',
    '  --json                  Emit machine-readable JSON output',
    '  -h, --help              Show help',
  ].join('\n')
}

export async function runCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      root: { type: 'string' },
      prompt: { type: 'string' },
      spec: { type: 'string' },
      prototype: { type: 'string', multiple: true },
      'ref-repo': { type: 'string' },
      'taste-anchor': { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h' },
    },
  })

  if (values.help || positionals.length === 0) {
    process.stdout.write(`${cliUsage()}\n`)
    return 0
  }

  const command = positionals[0]
  const emitJson = (payload: unknown) => {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
  }

  try {
    if (command !== 'compile') {
      throw new Error(`Unknown command: ${command}. Expected compile`)
    }
    const repoRoot = values.root ?? '.'
    let dials = loadDials(repoRoot)
    if (values['taste-anchor']) {
      const mode = values['taste-anchor'].trim()
      if (mode !== 'free' && mode !== 'guided' && mode !== 'pixel_locked') {
        throw new Error(`Invalid --taste-anchor: expected free|guided|pixel_locked, got ${mode}`)
      }
      dials = { ...dials, taste_anchor: mode }
    }

    const result = await compileIntent({
      repoRoot,
      prompt: values.prompt,
      specPath: values.spec,
      prototypePaths: values.prototype,
      referenceRepo: values['ref-repo'],
      dials,
      dryRun: Boolean(values['dry-run']),
    })

    if (values.json) {
      emitJson(result)
    } else {
      process.stdout.write(
        [
          `Compiled IntentIR ${result.intent.intent_id} (${result.written ? 'written' : 'dry-run'})`,
          `  title: ${result.intent.title}`,
          `  ambiguity_score: ${result.intent.ambiguity_score}${result.intent.ambiguity_reasons.length ? ` (${result.intent.ambiguity_reasons.join(', ')})` : ''}`,
          `  assertions: ${result.intent.machine_assertions.length} | taste_checks: ${result.intent.taste_checks.length} | tasks: ${result.intent.tasks.length}`,
          `  intentPath: ${result.intentPath}`,
          `  backlogPath: ${result.backlogPath}`,
        ].join('\n') + '\n',
      )
    }
    return 0
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (values.json) {
      emitJson({ ok: false, error: message })
    } else {
      process.stderr.write(`${message}\n`)
    }
    return 2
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

if (isDirectCliRun()) {
  runCli().then(code => {
    process.exitCode = code
  })
}
