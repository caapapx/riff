import { createServer } from 'node:http'
import type { Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { ApprovalInbox, resolveInboxPath } from './inbox.mts'
import type { DailyTrendSummary } from './watch-daily.mts'
import type { MultiHostScanResult } from './watch-hosts.mts'
import type { MagpieTelemetrySnapshot } from './watch-magpie.mts'
import type { WatchSnapshot, WindowScope } from './watch-model.mts'
import type { UiLang } from './watch-tui.mts'
import { handleWatchWebRequest } from './watch-web-api.mts'
import { renderWatchWebHtml } from './watch-web-ui.mts'

export { renderWatchWebHtml }

export type WebActionKind =
  | 'refresh'
  | 'trigger_ai'
  | 'trigger_deep'
  | 'export_retro'
  | 'cycle_window'
  | 'set_window'
  | 'set_lang'
  | 'toggle_pause'
  | 'select_session'

export type WebActionRequest = {
  action: WebActionKind
  value?: string
}

export type WebStatePayload = {
  snapshot: WatchSnapshot
  hostScan: MultiHostScanResult | null
  dailyTrend: DailyTrendSummary | null
  magpie?: MagpieTelemetrySnapshot | null
  healthScore: number
  ui: {
    lang: UiLang
    windowScope: WindowScope
    aiEnabled: boolean
    aiPending: boolean
    paused: boolean
    statusNotice: string
    updatedAtIso: string
    replay?: {
      active: boolean
      playing: boolean
      speed: 1 | 2 | 5
      index: number
      total: number
      currentTs: number
    }
  }
}

export type WatchWebServerOptions = {
  host?: string
  port?: number
  repoRoot?: string
  inboxDbPath?: string
  inbox?: ApprovalInbox
  dialsPath?: string
  memoryDbPath?: string
  deliveryProfilePath?: string
  getState: () => WebStatePayload
  onAction: (
    req: WebActionRequest,
  ) => Promise<{ ok: boolean; notice?: string; error?: string }> | { ok: boolean; notice?: string; error?: string }
}

export type WatchWebServerHandle = {
  readonly server: Server
  readonly host: string
  readonly port: number
  readonly url: string
  broadcast: () => void
  broadcastInbox: () => void
  close: () => Promise<void>
}

export function computeWebHealthScore(snap: WatchSnapshot): number {
  let score = 100
  for (const ck of snap.auditorChecks) {
    if (ck.status === 'fail') score -= 24
    else if (ck.status === 'warn') score -= 12
    else if (ck.status === 'pending') score -= 4
  }
  score -= Math.min(20, snap.alerts.filter(a => a.severity === 'crit').length * 10)
  score -= Math.min(10, snap.alerts.filter(a => a.severity === 'warn').length * 5)
  score -= Math.min(15, snap.sleepPollCalls * 2)
  score -= Math.round(snap.gauges.humanRescuePct * 0.2)
  return Math.max(0, Math.min(100, Math.round(score)))
}

export async function startWatchWebServer(opts: WatchWebServerOptions): Promise<WatchWebServerHandle> {
  const host = opts.host ?? '127.0.0.1'
  const port = opts.port ?? 9088
  const clients = new Set<ServerResponse>()
  const html = renderWatchWebHtml()
  let ownedInbox: ApprovalInbox | null = opts.inbox ? null : opts.inboxDbPath ? new ApprovalInbox(opts.inboxDbPath) : null

  const getInbox = (): ApprovalInbox => {
    if (opts.inbox) return opts.inbox
    if (!ownedInbox) {
      const repoRoot = resolve(opts.repoRoot ?? (opts.getState().snapshot?.repoRoot || process.cwd()))
      ownedInbox = new ApprovalInbox(resolveInboxPath(repoRoot, opts.inboxDbPath))
    }
    return ownedInbox
  }

  const getActiveInbox = (): ApprovalInbox | null => opts.inbox ?? ownedInbox

  const broadcastEvent = (event: string, data: unknown): void => {
    if (clients.size === 0) return
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    for (const client of clients) {
      try {
        client.write(payload)
      } catch {
        clients.delete(client)
      }
    }
  }

  const broadcast = (): void => {
    if (clients.size === 0) return
    broadcastEvent('state', opts.getState())
  }

  const broadcastInbox = (): void => {
    if (clients.size === 0) return
    const inbox = getActiveInbox()
    if (!inbox) return
    broadcastEvent('inbox', { counts: inbox.counts(), cards: inbox.list() })
  }

  const server = createServer(async (req, res) => {
    await handleWatchWebRequest(
      {
        host,
        html,
        opts,
        clients,
        getInbox,
        getActiveInbox,
        broadcast,
        broadcastInbox,
        broadcastEvent,
      },
      req,
      res,
    )
  })

  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise)
    server.listen(port, host, () => {
      server.off('error', rejectPromise)
      resolvePromise()
    })
  })

  const addr = server.address() as AddressInfo
  const boundPort = addr.port
  const url = `http://${host}:${boundPort}`

  const heartbeat = setInterval(() => {
    for (const client of clients) {
      try {
        client.write(': keepalive\n\n')
      } catch {
        clients.delete(client)
      }
    }
  }, 15_000)
  heartbeat.unref()

  const close = async (): Promise<void> => {
    clearInterval(heartbeat)
    for (const client of clients) {
      try {
        client.end()
      } catch {
        // ignore
      }
    }
    clients.clear()
    await new Promise<void>(resolveClose => server.close(() => resolveClose()))
    if (ownedInbox) {
      ownedInbox.close()
      ownedInbox = null
    }
  }

  return { server, host, port: boundPort, url, broadcast, broadcastInbox, close }
}
