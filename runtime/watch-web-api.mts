import { existsSync, realpathSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { selectBestOfKCandidate } from './autopilot.mts'
import {
  DeliveryProfileStore,
  DELIVERY_PROFILE_SCHEMA,
  resolveDeliveryProfilePath,
} from './delivery-profile.mts'
import {
  DIALS_SCHEMA,
  RIGOR_LEVELS,
  TASTE_ANCHOR_MODES,
  computeEffectiveGate,
  loadDials,
  resolveDialsPath,
  saveDials,
  type ExecutionDialsPatch,
  type GateTargetContext,
  type RigorLevel,
  type TasteAnchorMode,
} from './dials.mts'
import {
  BLAST_RADII,
  CHANGE_KINDS,
  ENVIRONMENT_ROLES,
  REVERSIBILITY_LEVELS,
  assertChoice,
} from './dimensions.mts'
import {
  ApprovalInbox,
  isInboxCardKind,
  isInboxCardStatus,
  isInboxDecision,
  type InboxCardInput,
  type InboxCardKind,
  type InboxCardStatus,
} from './inbox.mts'
import { compileIntent } from './intake.mts'
import {
  CompoundMemoryStore,
  SKILL_PATCH_STATUSES,
  TASTE_DOMAINS,
  resolveMemoryDbPath,
  type SkillPatchRecord,
  type SkillPatchStatus,
  type TasteDomain,
} from './memory.mts'
import type { WatchWebServerOptions, WebActionKind, WebActionRequest } from './watch-web.mts'

export type WatchWebRouterContext = {
  host: string
  html: string
  opts: WatchWebServerOptions
  clients: Set<ServerResponse>
  getInbox: () => ApprovalInbox
  getActiveInbox: () => ApprovalInbox | null
  broadcast: () => void
  broadcastInbox: () => void
  broadcastEvent: (event: string, data: unknown) => void
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readJsonBody(req: IncomingMessage, maxBytes = 64 * 1024): Promise<unknown> {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > maxBytes) {
        rejectPromise(new Error('payload too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) {
        resolvePromise({})
        return
      }
      try {
        resolvePromise(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        rejectPromise(new Error('invalid json'))
      }
    })
    req.on('error', rejectPromise)
  })
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const raw = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(raw)
}

function resolveApiRepoRoot(opts: WatchWebServerOptions): string {
  const explicit = opts.repoRoot?.trim()
  if (explicit) return resolve(explicit)
  const snapRoot = opts.getState().snapshot?.repoRoot?.trim()
  return resolve(snapRoot || process.cwd())
}

function isOutsideBase(baseDir: string, targetPath: string): boolean {
  const rel = relative(baseDir, targetPath)
  return !rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)
}

function assertPathContainedInRepo(repoRoot: string, rawPath: string, fieldName: string): string {
  const trimmed = rawPath.trim()
  if (!trimmed) {
    throw new Error(`${fieldName} must be non-empty`)
  }
  const realRoot = existsSync(repoRoot) ? realpathSync(repoRoot) : resolve(repoRoot)
  const candidate = resolve(realRoot, trimmed)
  if (isOutsideBase(realRoot, candidate)) {
    throw new Error(`${fieldName} must be within repoRoot: ${rawPath}`)
  }
  if (existsSync(candidate)) {
    const realTarget = realpathSync(candidate)
    if (isOutsideBase(realRoot, realTarget)) {
      throw new Error(`${fieldName} resolves outside repoRoot: ${rawPath}`)
    }
    return relative(realRoot, realTarget)
  }
  const parent = resolve(candidate, '..')
  if (existsSync(parent)) {
    const realParent = realpathSync(parent)
    const relParent = relative(realRoot, realParent)
    if (relParent === '..' || relParent.startsWith(`..${sep}`) || isAbsolute(relParent)) {
      throw new Error(`${fieldName} parent resolves outside repoRoot: ${rawPath}`)
    }
  }
  return relative(realRoot, candidate)
}

function parseGateContextFromParams(params: URLSearchParams): GateTargetContext {
  const ctx: GateTargetContext = {}
  const changeKind = params.get('changeKind')
  if (changeKind) ctx.changeKind = assertChoice(changeKind, CHANGE_KINDS, 'changeKind')
  const blastRadius = params.get('blastRadius')
  if (blastRadius) ctx.blastRadius = assertChoice(blastRadius, BLAST_RADII, 'blastRadius')
  const reversibility = params.get('reversibility')
  if (reversibility) ctx.reversibility = assertChoice(reversibility, REVERSIBILITY_LEVELS, 'reversibility')
  const envRole = params.get('environmentRole')
  if (envRole) ctx.environmentRole = assertChoice(envRole, ENVIRONMENT_ROLES, 'environmentRole')
  return ctx
}

function parseGateContextFromRecord(raw: unknown): GateTargetContext {
  if (!isPlainRecord(raw)) return {}
  const ctx: GateTargetContext = {}
  if (typeof raw.changeKind === 'string' && raw.changeKind) {
    ctx.changeKind = assertChoice(raw.changeKind, CHANGE_KINDS, 'gateContext.changeKind')
  }
  if (typeof raw.blastRadius === 'string' && raw.blastRadius) {
    ctx.blastRadius = assertChoice(raw.blastRadius, BLAST_RADII, 'gateContext.blastRadius')
  }
  if (typeof raw.reversibility === 'string' && raw.reversibility) {
    ctx.reversibility = assertChoice(raw.reversibility, REVERSIBILITY_LEVELS, 'gateContext.reversibility')
  }
  if (typeof raw.environmentRole === 'string' && raw.environmentRole) {
    ctx.environmentRole = assertChoice(raw.environmentRole, ENVIRONMENT_ROLES, 'gateContext.environmentRole')
  }
  return ctx
}

function emptyAttributionPayload(profilePath: string) {
  return {
    ok: true,
    exists: false,
    file: profilePath,
    schema: DELIVERY_PROFILE_SCHEMA,
    updatedAt: null,
    overallExperience: {
      totalRuns: 0,
      liveRuns: 0,
      replayRuns: 0,
      cleanPasses: 0,
      regressions: 0,
      infraFrictionRuns: 0,
      harnessPipelineFaults: 0,
      neutralRuns: 0,
      firstPassRate: 1,
      scopeCleanRate: 1,
      totalFrictionEvents: 0,
      totalTokenCost: 0,
      totalWallMs: 0,
      totalHumanInterrupts: 0,
    },
    capability: {
      averageTrust: 1,
      minTrust: 1,
      evaluatedRuns: 0,
      cleanPassRate: 1,
      introducedFailures: 0,
      soakRegressions: 0,
      escapes: 0,
      redlineViolations: 0,
      circuitBreakerCount: 0,
    },
    buckets: [],
    series: [],
  }
}

function readMemorySnapshot(memoryDbPath: string, opts?: { repo?: string; status?: SkillPatchStatus; domain?: TasteDomain }) {
  if (!existsSync(memoryDbPath)) {
    return {
      ok: true,
      exists: false,
      dbPath: memoryDbPath,
      patches: [] as SkillPatchRecord[],
      tastePreferences: [],
      stats: null,
    }
  }
  const store = new CompoundMemoryStore(memoryDbPath)
  try {
    const patches = store.listPatches({ repo: opts?.repo, status: opts?.status })
    const tastePreferences = store.listTaste({ repo: opts?.repo, domain: opts?.domain })
    const stats = store.stats({ repo: opts?.repo })
    return {
      ok: true,
      exists: true,
      dbPath: memoryDbPath,
      patches,
      tastePreferences,
      stats,
    }
  } finally {
    store.close()
  }
}

export async function handleWatchWebRequest(
  ctx: WatchWebRouterContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const { host, html, opts, clients, getInbox, getActiveInbox, broadcast, broadcastInbox, broadcastEvent } = ctx
  const rawUrl = req.url ?? '/'
  const parsedUrl = new URL(rawUrl, `http://${host}`)
  const pathOnly = parsedUrl.pathname

  if (req.method === 'GET' && (pathOnly === '/' || pathOnly === '/index.html' || pathOnly === '/console')) {
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    })
    res.end(html)
    return
  }

  if (req.method === 'GET' && pathOnly === '/api/state') {
    sendJson(res, 200, opts.getState())
    return
  }

  if (req.method === 'GET' && pathOnly === '/api/inbox') {
    try {
      const statusParam = parsedUrl.searchParams.get('status') ?? undefined
      const kindParam = parsedUrl.searchParams.get('kind') ?? undefined
      const repoParam = parsedUrl.searchParams.get('repo') ?? undefined
      const limitParam = parsedUrl.searchParams.get('limit')
      if (statusParam && !isInboxCardStatus(statusParam)) {
        sendJson(res, 400, { ok: false, error: `invalid status: ${statusParam}` })
        return
      }
      if (kindParam && !isInboxCardKind(kindParam)) {
        sendJson(res, 400, { ok: false, error: `invalid kind: ${kindParam}` })
        return
      }
      const inbox = getInbox()
      const cards = inbox.list({
        status: statusParam as InboxCardStatus | undefined,
        kind: kindParam as InboxCardKind | undefined,
        repo: repoParam,
        limit: limitParam ? Number(limitParam) : undefined,
      })
      sendJson(res, 200, { ok: true, dbPath: inbox.dbPath, counts: inbox.counts(), cards })
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
    return
  }

  if (req.method === 'POST' && pathOnly === '/api/inbox') {
    try {
      const parsed = (await readJsonBody(req, 512 * 1024)) as Partial<InboxCardInput>
      if (!parsed || typeof parsed.title !== 'string' || !parsed.title.trim()) {
        sendJson(res, 400, { ok: false, error: 'missing title' })
        return
      }
      if (parsed.kind !== undefined && !isInboxCardKind(String(parsed.kind))) {
        sendJson(res, 400, { ok: false, error: `invalid kind: ${String(parsed.kind)}` })
        return
      }
      const inbox = getInbox()
      const card = inbox.add({
        id: typeof parsed.id === 'string' ? parsed.id : undefined,
        kind: parsed.kind,
        title: parsed.title,
        summary: typeof parsed.summary === 'string' ? parsed.summary : undefined,
        repo: typeof parsed.repo === 'string' ? parsed.repo : undefined,
        candidateSha: typeof parsed.candidateSha === 'string' ? parsed.candidateSha : undefined,
        diffExcerpt: typeof parsed.diffExcerpt === 'string' ? parsed.diffExcerpt : undefined,
        metricsJson: parsed.metricsJson,
        evidencePaths: Array.isArray(parsed.evidencePaths) ? parsed.evidencePaths.map(String) : undefined,
        taskId: typeof parsed.taskId === 'string' ? parsed.taskId : undefined,
        dispatchId: typeof parsed.dispatchId === 'string' ? parsed.dispatchId : undefined,
        worktreePath: typeof parsed.worktreePath === 'string' ? parsed.worktreePath : undefined,
        branchName: typeof parsed.branchName === 'string' ? parsed.branchName : undefined,
        adapter: typeof parsed.adapter === 'string' ? parsed.adapter : undefined,
        model: typeof parsed.model === 'string' ? parsed.model : undefined,
        sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : undefined,
      })
      broadcastInbox()
      sendJson(res, 200, { ok: true, card, counts: inbox.counts() })
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
    return
  }

  if (req.method === 'POST' && pathOnly === '/api/inbox/decide') {
    try {
      const parsed = (await readJsonBody(req)) as { id?: unknown; decision?: unknown; annotation?: unknown }
      if (!parsed || typeof parsed.id !== 'string' || !parsed.id.trim()) {
        sendJson(res, 400, { ok: false, error: 'missing id' })
        return
      }
      if (typeof parsed.decision !== 'string' || !isInboxDecision(parsed.decision)) {
        sendJson(res, 400, { ok: false, error: 'invalid decision (expected approved | rejected | rework)' })
        return
      }
      const inbox = getInbox()
      const card = inbox.decide(parsed.id, {
        decision: parsed.decision,
        annotation: typeof parsed.annotation === 'string' ? parsed.annotation : '',
      })
      broadcastInbox()
      sendJson(res, 200, { ok: true, card, wakeupMessage: card.wakeupMessage, counts: inbox.counts() })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      sendJson(res, msg.includes('not found') ? 404 : 400, { ok: false, error: msg })
    }
    return
  }

  if (req.method === 'POST' && pathOnly === '/api/inbox/select-candidate') {
    try {
      const parsed = await readJsonBody(req)
      if (!isPlainRecord(parsed)) {
        sendJson(res, 400, { ok: false, error: 'expected JSON object' })
        return
      }
      if (typeof parsed.cardId !== 'string' || !parsed.cardId.trim()) {
        sendJson(res, 400, { ok: false, error: 'missing cardId' })
        return
      }
      if (typeof parsed.candidateId !== 'string' || !parsed.candidateId.trim()) {
        sendJson(res, 400, { ok: false, error: 'missing candidateId' })
        return
      }
      const repoRoot = resolveApiRepoRoot(opts)
      const inbox = getInbox()
      const resolvedMemPath = opts.memoryDbPath
      const result = await selectBestOfKCandidate({
        inboxDbPath: inbox.dbPath,
        cardId: parsed.cardId.trim(),
        candidateId: parsed.candidateId.trim(),
        repoRoot,
        annotation: typeof parsed.annotation === 'string' ? parsed.annotation : undefined,
        memoryDbPath: resolvedMemPath,
        commit: typeof parsed.commit === 'boolean' ? parsed.commit : undefined,
      })
      broadcastInbox()
      const memDb = resolveMemoryDbPath(resolvedMemPath)
      broadcastEvent('memory', readMemorySnapshot(memDb))
      sendJson(res, 200, result)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      sendJson(res, msg.includes('not found') ? 404 : 400, { ok: false, error: msg })
    }
    return
  }

  if (req.method === 'GET' && pathOnly === '/api/dials') {
    try {
      const repoRoot = resolveApiRepoRoot(opts)
      const dialsPath = resolveDialsPath(repoRoot, opts.dialsPath)
      const persisted = existsSync(dialsPath)
      const dials = loadDials(repoRoot, opts.dialsPath)
      const gateContext = parseGateContextFromParams(parsedUrl.searchParams)
      const effectiveGatePreview = computeEffectiveGate(dials, gateContext)
      sendJson(res, 200, { ok: true, path: dialsPath, persisted, dials, effectiveGatePreview })
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
    return
  }

  if (req.method === 'POST' && pathOnly === '/api/dials') {
    try {
      const parsed = await readJsonBody(req)
      if (!isPlainRecord(parsed)) {
        sendJson(res, 400, { ok: false, error: 'expected JSON object' })
        return
      }
      const patch: ExecutionDialsPatch = {}
      let hasField = false
      if (parsed.schema !== undefined) {
        if (parsed.schema !== DIALS_SCHEMA) {
          sendJson(res, 400, { ok: false, error: `Invalid schema: expected "${DIALS_SCHEMA}"` })
          return
        }
        patch.schema = DIALS_SCHEMA
      }
      if (parsed.autonomy !== undefined) {
        patch.autonomy = parsed.autonomy as ExecutionDialsPatch['autonomy']
        hasField = true
      }
      if (parsed.exploration !== undefined) {
        patch.exploration = parsed.exploration as number
        hasField = true
      }
      if (parsed.branching_k !== undefined) {
        patch.branching_k = parsed.branching_k as ExecutionDialsPatch['branching_k']
        hasField = true
      }
      if (parsed.rigor !== undefined) {
        patch.rigor = assertChoice(parsed.rigor, RIGOR_LEVELS, 'rigor') as RigorLevel
        hasField = true
      }
      if (parsed.taste_anchor !== undefined) {
        patch.taste_anchor = assertChoice(parsed.taste_anchor, TASTE_ANCHOR_MODES, 'taste_anchor') as TasteAnchorMode
        hasField = true
      }
      if (parsed.budget !== undefined) {
        if (!isPlainRecord(parsed.budget)) {
          sendJson(res, 400, { ok: false, error: 'Invalid budget: expected JSON object' })
          return
        }
        patch.budget = parsed.budget as ExecutionDialsPatch['budget']
        hasField = true
      }
      if (!hasField) {
        sendJson(res, 400, { ok: false, error: 'no dial fields provided' })
        return
      }
      const repoRoot = resolveApiRepoRoot(opts)
      const dialsPath = resolveDialsPath(repoRoot, opts.dialsPath)
      const dials = saveDials(repoRoot, patch, opts.dialsPath)
      const gateContext = parseGateContextFromRecord(parsed.gateContext)
      const effectiveGatePreview = computeEffectiveGate(dials, gateContext)
      broadcastEvent('dials', { path: dialsPath, persisted: true, dials, effectiveGatePreview })
      sendJson(res, 200, { ok: true, path: dialsPath, persisted: true, dials, effectiveGatePreview })
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
    return
  }

  if (req.method === 'POST' && (pathOnly === '/api/intake/preview' || pathOnly === '/api/intake/apply')) {
    try {
      const parsed = await readJsonBody(req, 512 * 1024)
      if (!isPlainRecord(parsed)) {
        sendJson(res, 400, { ok: false, error: 'expected JSON object' })
        return
      }
      const repoRoot = resolveApiRepoRoot(opts)
      const dryRun = pathOnly === '/api/intake/preview'
      let dials = loadDials(repoRoot, opts.dialsPath)
      if (typeof parsed.tasteAnchor === 'string' && parsed.tasteAnchor.trim()) {
        const mode = assertChoice(parsed.tasteAnchor.trim(), TASTE_ANCHOR_MODES, 'tasteAnchor')
        dials = { ...dials, taste_anchor: mode }
      }
      const rawPrototypePaths = Array.isArray(parsed.prototypePaths)
        ? parsed.prototypePaths.map(String)
        : typeof parsed.prototypePaths === 'string' && parsed.prototypePaths.trim()
          ? parsed.prototypePaths
              .split(/[\n,]+/)
              .map(s => s.trim())
              .filter(Boolean)
          : undefined
      const specPath =
        typeof parsed.specPath === 'string' && parsed.specPath.trim()
          ? assertPathContainedInRepo(repoRoot, parsed.specPath, 'specPath')
          : undefined
      const prototypePaths = rawPrototypePaths?.map(p => assertPathContainedInRepo(repoRoot, p, 'prototypePaths'))
      const result = await compileIntent({
        repoRoot,
        prompt: typeof parsed.prompt === 'string' ? parsed.prompt : undefined,
        specPath,
        specText: typeof parsed.specText === 'string' ? parsed.specText : undefined,
        prototypePaths,
        referenceRepo: typeof parsed.referenceRepo === 'string' ? parsed.referenceRepo : undefined,
        tasteAnchors: Array.isArray(parsed.tasteAnchors) ? parsed.tasteAnchors.map(String) : undefined,
        tasteAntiExamples: Array.isArray(parsed.tasteAntiExamples) ? parsed.tasteAntiExamples.map(String) : undefined,
        dials,
        dryRun,
      })
      if (!dryRun) {
        broadcastEvent('intake', result)
      }
      sendJson(res, 200, result)
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
    return
  }

  if (req.method === 'GET' && pathOnly === '/api/attribution') {
    try {
      const repoRoot = resolveApiRepoRoot(opts)
      const profilePath = resolveDeliveryProfilePath(repoRoot, opts.deliveryProfilePath)
      if (!existsSync(profilePath)) {
        sendJson(res, 200, emptyAttributionPayload(profilePath))
        return
      }
      const summary = new DeliveryProfileStore(profilePath).attributionSummary()
      sendJson(res, 200, { ok: true, exists: true, ...summary })
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
    return
  }

  if (req.method === 'GET' && pathOnly === '/api/memory/patches') {
    try {
      const memoryDbPath = resolveMemoryDbPath(opts.memoryDbPath)
      const repoParam = parsedUrl.searchParams.get('repo') ?? undefined
      const statusParam = parsedUrl.searchParams.get('status') ?? undefined
      const domainParam = parsedUrl.searchParams.get('domain') ?? undefined
      const status = statusParam ? assertChoice(statusParam, SKILL_PATCH_STATUSES, 'status') : undefined
      const domain = domainParam ? assertChoice(domainParam, TASTE_DOMAINS, 'domain') : undefined
      sendJson(res, 200, readMemorySnapshot(memoryDbPath, { repo: repoParam, status, domain }))
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
    return
  }

  if (req.method === 'POST' && pathOnly === '/api/memory/patches/action') {
    try {
      const parsed = await readJsonBody(req)
      if (!isPlainRecord(parsed)) {
        sendJson(res, 400, { ok: false, error: 'expected JSON object' })
        return
      }
      const id = typeof parsed.id === 'string' ? parsed.id.trim() : ''
      if (!id) {
        sendJson(res, 400, { ok: false, error: 'missing id' })
        return
      }
      const action = typeof parsed.action === 'string' ? parsed.action.trim() : ''
      if (action !== 'mount' && action !== 'unmount' && action !== 'rollback') {
        sendJson(res, 400, { ok: false, error: 'invalid action (expected mount | unmount | rollback)' })
        return
      }
      const memoryDbPath = resolveMemoryDbPath(opts.memoryDbPath)
      if (!existsSync(memoryDbPath)) {
        sendJson(res, 404, { ok: false, error: `memory database not found: ${memoryDbPath}` })
        return
      }
      const store = new CompoundMemoryStore(memoryDbPath)
      let patch: SkillPatchRecord
      let stats: ReturnType<CompoundMemoryStore['stats']>
      try {
        if (action === 'mount') {
          patch = store.mountPatch(id, { force: Boolean(parsed.force) })
        } else if (action === 'unmount') {
          patch = store.unmountPatch(id)
        } else {
          patch = store.rollbackPatch(id, typeof parsed.reason === 'string' ? parsed.reason : undefined)
        }
        stats = store.stats()
      } finally {
        store.close()
      }
      broadcastEvent('memory', readMemorySnapshot(memoryDbPath))
      sendJson(res, 200, { ok: true, dbPath: memoryDbPath, patch, stats })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      sendJson(res, msg.includes('Unknown skill patch') || msg.includes('not found') ? 404 : 400, {
        ok: false,
        error: msg,
      })
    }
    return
  }

  if (req.method === 'GET' && pathOnly === '/api/events') {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    })
    res.write(`event: state\ndata: ${JSON.stringify(opts.getState())}\n\n`)
    const activeInbox = getActiveInbox()
    if (activeInbox) {
      res.write(`event: inbox\ndata: ${JSON.stringify({ counts: activeInbox.counts(), cards: activeInbox.list() })}\n\n`)
    }
    try {
      const repoRoot = resolveApiRepoRoot(opts)
      const dialsPath = resolveDialsPath(repoRoot, opts.dialsPath)
      const dials = loadDials(repoRoot, opts.dialsPath)
      res.write(
        `event: dials\ndata: ${JSON.stringify({ path: dialsPath, persisted: existsSync(dialsPath), dials, effectiveGatePreview: computeEffectiveGate(dials, {}) })}\n\n`,
      )
    } catch {
      // Ignore malformed optional dials on initial SSE handshake
    }
    clients.add(res)
    req.on('close', () => {
      clients.delete(res)
    })
    return
  }

  if (req.method === 'POST' && pathOnly === '/api/action') {
    try {
      const parsed = (await readJsonBody(req)) as Partial<WebActionRequest>
      if (!parsed || typeof parsed.action !== 'string') {
        sendJson(res, 400, { ok: false, error: 'missing action' })
        return
      }
      const result = await opts.onAction({
        action: parsed.action as WebActionKind,
        value: typeof parsed.value === 'string' ? parsed.value : undefined,
      })
      broadcast()
      sendJson(res, result.ok ? 200 : 400, { ...result, state: opts.getState() })
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
    return
  }

  sendJson(res, 404, { ok: false, error: 'not found' })
}
