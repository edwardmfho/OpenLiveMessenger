import { createServer } from 'node:http'
import { z } from 'zod'
import { localHomeserver } from '../../src/shared/protocol'

export async function matrixRelay() {
  let loseAcknowledgement = false
  let offline = false
  let holdSync: (() => void) | undefined
  let syncGate: Promise<void> | undefined
  const syncedRooms = new Set<string>()
  const sends: string[] = []
  const accepted: string[] = []
  const uploads: { path: string; type: string | null; uri: string }[] = []
  const reports: { reason?: string }[] = []
  const server = createServer(async (request, reply) => {
    try {
      const path = request.url ?? '/'
      const method = request.method ?? 'GET'
      const headers = new Headers()
      for (const name of ['authorization', 'content-type']) {
        const value = request.headers[name]
        if (typeof value === 'string') headers.set(name, value)
      }
      const chunks: Uint8Array[] = []
      for await (const chunk of request) chunks.push(chunk as Uint8Array)
      if (request.headers.origin) reply.setHeader('Access-Control-Allow-Origin', request.headers.origin)
      reply.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
      reply.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
      if (method === 'OPTIONS') {
        reply.writeHead(204).end()
        return
      }
      if (offline) {
        reply.writeHead(503).end()
        return
      }
      const response = await fetch(localHomeserver + path, { method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined })
      if (path.includes('/send/m.room.encrypted/') && response.ok) {
        sends.push(path)
        const payload = z.object({ event_id: z.string() }).parse(await response.json())
        accepted.push(payload.event_id)
        reply.setHeader('Content-Type', 'application/json')
        if (loseAcknowledgement) {
          loseAcknowledgement = false
          // A terminal response keeps the SDK and Chromium from consuming the test's explicit retry.
          reply.writeHead(400).end(JSON.stringify({ errcode: 'M_UNKNOWN', error: 'Test acknowledgement lost' }))
        } else {
          reply.writeHead(response.status).end(JSON.stringify(payload))
        }
        return
      }
      const bytes = Buffer.from(await response.arrayBuffer())
      if (response.ok && path.startsWith('/_matrix/media/v3/upload')) {
        const upload = z.object({ content_uri: z.string() }).parse(JSON.parse(bytes.toString('utf8')))
        uploads.push({ path, type: headers.get('Content-Type'), uri: upload.content_uri })
      }
      if (response.ok && path.includes('/report/')) {
        reports.push(z.object({ reason: z.string().optional() }).parse(JSON.parse(Buffer.concat(chunks).toString('utf8'))))
      }
      if (path.includes('/sync?')) {
        if (syncGate) await syncGate
        if (offline) {
          reply.writeHead(503).end()
          return
        }
        if (response.ok) {
          const sync = z.object({ rooms: z.object({ join: z.record(z.string(), z.unknown()).optional() }).optional() })
            .parse(JSON.parse(bytes.toString('utf8')))
          for (const room of Object.keys(sync.rooms?.join ?? {})) syncedRooms.add(room)
        }
      }
      reply.setHeader('Content-Type', response.headers.get('Content-Type') ?? 'application/json')
      reply.writeHead(response.status).end(bytes)
    } catch {
      reply.writeHead(502).end()
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Could not start the local Matrix relay')
  return {
    origin: 'http://127.0.0.1:' + address.port,
    sends, accepted, syncedRooms, uploads, reports,
    setOffline(value: boolean) { offline = value },
    loseNextAcknowledgement() {
      loseAcknowledgement = true
      syncGate = new Promise(resolve => { holdSync = resolve })
    },
    releaseSync() { holdSync?.(); syncGate = undefined },
    close() { holdSync?.(); server.closeAllConnections(); server.close() }
  }
}
