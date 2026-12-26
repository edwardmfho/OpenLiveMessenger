import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { localHomeserver } from '../src/shared/protocol'

const loginResponse = z.object({ user_id: z.string(), access_token: z.string(), device_id: z.string() })

export function matrixRequest(path: string, token?: string, body?: object, method = body ? 'POST' : 'GET'): Promise<Response> {
  return fetch(localHomeserver + '/_matrix/client/v3' + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000)
  })
}

export async function matrix<T>(path: string, schema: z.ZodType<T>, token?: string, body?: object): Promise<T> {
  const response = await matrixRequest(path, token, body)
  if (!response.ok) throw new Error('Local Matrix test request returned HTTP ' + response.status)
  return schema.parse(await response.json())
}

export async function testAccount(label: string): Promise<{ username: string; password: string; userId: string; token: string }> {
  const username = `${label}-${randomBytes(8).toString('hex')}`
  const password = randomBytes(24).toString('base64url')
  for (let attempt = 0; attempt < 5; attempt++) {
    const response = await matrixRequest('/register', undefined, { username, password, auth: { type: 'm.login.dummy' } })
    if (response.status === 429) {
      const retry = z.object({ retry_after_ms: z.number().optional() }).parse(await response.json())
      await delay(Math.max(750, Math.min(retry.retry_after_ms ?? 5000, 10000)))
      continue
    }
    if (!response.ok) throw new Error('Local Matrix registration returned HTTP ' + response.status)
    const registered = loginResponse.parse(await response.json())
    return { username, password, userId: registered.user_id, token: registered.access_token }
  }
  throw new Error('Local Matrix test registration reached its retry limit')
}

export async function secondDevice(account: Awaited<ReturnType<typeof testAccount>>): Promise<string> {
  const identity = await matrix('/login', loginResponse, undefined, {
    type: 'm.login.password', identifier: { type: 'm.id.user', user: account.username }, password: account.password
  })
  return identity.access_token
}
