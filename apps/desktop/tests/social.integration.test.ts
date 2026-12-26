import { setTimeout as delay } from 'node:timers/promises'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { localHomeserver } from '../src/shared/protocol'
import { socialPath, socialResultSchema, type SocialCommand } from '../src/shared/social'
import { matrix, matrixRequest, secondDevice, testAccount } from './synapse'

function socialRequest(command: object, token?: string): Promise<Response> {
  return fetch(localHomeserver + socialPath, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(10000)
  })
}

async function social(token: string, command: SocialCommand | { action: 'sync' | 'leave' } = { action: 'view' }) {
  const response = await socialRequest(command, token)
  if (!response.ok) throw new Error('Local social test request returned HTTP ' + response.status)
  return socialResultSchema.parse(await response.json())
}

async function view(token: string, command?: Parameters<typeof social>[1]) {
  const result = await social(token, command)
  if (result.kind !== 'view') throw new Error('Expected a contacts view from local Synapse')
  return result.view
}

async function codeFor(token: string): Promise<string> {
  const { code } = await view(token, { action: 'create-code' })
  if (!code) throw new Error('No friend code issued')
  return code
}

async function requestId(sender: string, receiver: string): Promise<string> {
  expect(await social(sender, { action: 'request', code: await codeFor(receiver) })).toEqual({ kind: 'ok' })
  const request = (await view(receiver)).incoming[0]
  if (!request) throw new Error('No incoming friend request')
  return request.id
}

const roomSchema = z.object({ room_id: z.string() })
const presenceSchema = z.object({ presence: z.string() })
const matrixPath = (id: string) => encodeURIComponent(id)

describe.skipIf(process.env.RUN_SYNAPSE_INTEGRATION !== '1')('local Synapse social presence', () => {
  it('requires mutual approval, enforces account-wide invisibility and honours removal and blocking', async () => {
    const alice = await testAccount('phase3-alice')
    const bob = await testAccount('phase3-bob')
    const other = await testAccount('phase3-other')
    const aliceDevice = await secondDevice(alice)
    const tokens = [alice.token, bob.token, other.token, aliceDevice]
    try {
      expect((await socialRequest({ action: 'view' })).status).toBe(401)
      expect((await socialRequest({ action: 'view', userId: alice.userId }, other.token)).status).toBe(400)
      expect((await displayNameRequest(alice.userId, bob.token)).ok).toBe(false)
      const initial = await view(alice.token)
      expect(initial.profile.mode).toBe('invisible')
      await view(alice.token, { action: 'profile', displayName: 'Social test Alice', statusText: 'Contact status', avatar: 'teal' })
      const visible = await view(alice.token, { action: 'presence', mode: 'busy', version: initial.profile.modeVersion })
      await view(aliceDevice, { action: 'sync' })
      expect((await view(bob.token)).contacts).toEqual([])

      const room = await matrix('/createRoom', roomSchema, alice.token, { preset: 'private_chat', invite: [other.userId] })
      const invite = await matrix('/sync?timeout=0', z.object({
        rooms: z.object({ invite: z.record(z.string(), z.object({
          invite_state: z.object({ events: z.array(z.object({
            type: z.string(), state_key: z.string(), content: z.record(z.string(), z.unknown())
          })) })
        })) })
      }), other.token)
      const membership = invite.rooms.invite[room.room_id]?.invite_state.events
      expect(membership?.length).toBeGreaterThan(0)
      const invitee = membership?.find(event => event.type === 'm.room.member' && event.state_key === other.userId)
      expect(invitee?.content.membership).toBe('invite')
      expect(invitee?.content).not.toHaveProperty('displayname')
      expect(invitee?.content).not.toHaveProperty('avatar_url')
      expect(JSON.stringify(membership)).not.toContain('Social test Alice')
      expect(JSON.stringify(membership)).not.toContain('Contact status')
      await matrix('/join/' + matrixPath(room.room_id), roomSchema, other.token, {})
      expect((await view(other.token)).contacts).toEqual([])
      expect((await matrix('/user_directory/search', z.object({ results: z.array(z.unknown()) }), other.token, {
        search_term: alice.username
      })).results).toEqual([])
      const presencePath = '/presence/' + matrixPath(alice.userId) + '/status'
      await matrixRequest(presencePath, aliceDevice, { presence: 'online', status_msg: 'Native presence test' }, 'PUT')
      expect((await matrix(presencePath, presenceSchema, other.token)).presence).toBe('offline')
      const sync = await matrix('/sync?timeout=0', z.object({
        presence: z.object({ events: z.array(z.unknown()) }).optional()
      }), other.token)
      expect(sync.presence?.events ?? []).toEqual([])

      const declined = await requestId(alice.token, bob.token)
      expect((await view(alice.token, { action: 'accept', id: declined })).contacts).toEqual([])
      expect((await view(other.token, { action: 'accept', id: declined })).contacts).toEqual([])
      expect((await view(bob.token)).incoming).toEqual([{ id: declined, userId: alice.userId }])
      for (let i = 0; i < 2; i++) expect((await view(bob.token, { action: 'decline', id: declined })).incoming).toEqual([])

      const code = await codeFor(bob.token)
      const outcome = await social(alice.token, { action: 'request', code })
      const repeated = await social(alice.token, { action: 'request', code })
      expect(repeated).toEqual(outcome)
      const pending = await view(bob.token)
      expect(pending.incoming).toHaveLength(1)
      expect(pending.code).toBeNull()
      const id = pending.incoming[0]!.id
      expect(id).not.toBe(declined)
      for (let i = 0; i < 2; i++) {
        const accepted = await view(bob.token, { action: 'accept', id })
        expect(accepted.contacts).toMatchObject([{ id, userId: alice.userId, presence: 'busy', statusText: 'Contact status', avatar: 'teal' }])
      }
      expect((await view(bob.token, { action: 'decline', id })).contacts).toHaveLength(1)
      await view(bob.token, { action: 'group', id, group: 'School' })
      expect((await view(bob.token, { action: 'favourite', id, favourite: true })).contacts[0])
        .toMatchObject({ group: 'School', favourite: true })
      expect((await view(alice.token)).contacts[0]).toMatchObject({ group: '', favourite: false })
      await Promise.all([
        view(alice.token, { action: 'group', id, group: 'Friends' }),
        view(aliceDevice, { action: 'favourite', id, favourite: true })
      ])
      expect((await view(aliceDevice)).contacts[0]).toMatchObject({ group: 'Friends', favourite: true })
      expect((await view(bob.token)).contacts[0]).toMatchObject({ group: 'School', favourite: true })

      const priorOnlineId = (await view(bob.token)).contacts[0]?.onlineId
      await view(alice.token, { action: 'presence', mode: 'invisible', version: visible.profile.modeVersion })
      expect(await social(aliceDevice, { action: 'presence', mode: 'available', version: visible.profile.modeVersion }))
        .toEqual({ kind: 'error', reason: 'conflict' })
      expect((await view(aliceDevice, { action: 'sync' })).profile.mode).toBe('invisible')
      await view(alice.token, { action: 'sync' })
      expect((await view(bob.token)).contacts[0]).toMatchObject({ presence: 'offline', onlineId: null, statusText: '' })
      expect((await matrix(presencePath, presenceSchema, bob.token)).presence).toBe('offline')
      expect((await view(other.token)).contacts).toEqual([])

      const next = (await view(aliceDevice)).profile
      await view(aliceDevice, { action: 'presence', mode: 'away', version: next.modeVersion })
      const signedBackIn = (await view(bob.token)).contacts[0]!
      expect(signedBackIn.presence).toBe('away')
      expect(signedBackIn.onlineId).toBeTruthy()
      expect(signedBackIn.onlineId).not.toBe(priorOnlineId)
      await view(alice.token, { action: 'sync' })
      expect(await social(aliceDevice, { action: 'leave' })).toEqual({ kind: 'ok' })
      expect((await view(bob.token)).contacts[0]?.presence).toBe('away')
      await delay(20500)
      expect((await view(bob.token)).contacts[0]?.presence).toBe('offline')
      await view(alice.token, { action: 'sync' })

      for (let i = 0; i < 2; i++) expect((await view(bob.token, { action: 'remove', id })).contacts).toEqual([])
      expect((await view(alice.token)).contacts).toEqual([])
      await requestId(alice.token, bob.token)
      for (let i = 0; i < 2; i++) {
        const blocked = await view(bob.token, { action: 'block', userId: alice.userId })
        expect(blocked.incoming).toEqual([])
        expect(blocked.blocked).toEqual([alice.userId])
      }
      const newCode = await codeFor(bob.token)
      expect(await social(alice.token, { action: 'request', code: newCode }))
        .toEqual(await social(alice.token, { action: 'request', code: '0'.repeat(24) }))
      expect((await view(bob.token)).incoming).toEqual([])
      expect((await view(bob.token)).code === newCode).toBe(true)
      const invitation = await matrixRequest('/rooms/' + matrixPath(room.room_id) + '/invite', alice.token, { user_id: bob.userId })
      expect(invitation.status).toBe(403)
      expect((await view(alice.token, { action: 'block', userId: bob.userId })).blocked).toEqual([bob.userId])
      expect((await view(bob.token, { action: 'unblock', userId: alice.userId })).contacts).toEqual([])
      expect((await view(alice.token)).contacts).toEqual([])
      expect((await matrixRequest('/rooms/' + matrixPath(room.room_id) + '/invite', alice.token, { user_id: bob.userId })).status).toBe(403)
      await view(alice.token, { action: 'unblock', userId: bob.userId })
      expect(await requestId(alice.token, bob.token)).toBeTruthy()
    } finally {
      await Promise.allSettled(tokens.map(token => matrixRequest('/logout', token, {})))
    }
  }, 90000)
})

function displayNameRequest(userId: string, token: string) {
  return matrixRequest('/profile/' + matrixPath(userId) + '/displayname', token)
}
