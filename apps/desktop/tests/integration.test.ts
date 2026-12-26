import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import * as sdk from 'matrix-js-sdk'
import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '../../..')
const server = 'http://127.0.0.1:8008'

async function signIn(username: string, password: string): Promise<sdk.LoginResponse> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try { return await sdk.createClient({ baseUrl: server }).login('m.login.password', { user: username, password }) }
    catch (error) {
      if ((error as { errcode?: string }).errcode !== 'M_LIMIT_EXCEEDED' || attempt === 4) throw error
      await new Promise(resolve => setTimeout(resolve, 1500 * (attempt + 1)))
    }
  }
  throw new Error('Login retry limit reached')
}

describe.skipIf(process.env.RUN_SYNAPSE_INTEGRATION !== '1')('local Synapse authentication', () => {
  it('authenticates two independent accounts and rejects wrong credentials', async () => {
    const text = await readFile(resolve(root, 'infrastructure/synapse/data/dev-users.txt'), 'utf8')
    const accounts = Object.fromEntries(text.trim().split('\n').map(line => line.split('=')))
    for (const name of ['alice', 'bob']) {
      const password = accounts[name]
      if (!password) throw new Error(`Missing development user ${name}`)
      const login = await signIn(name, password)
      expect(login.user_id).toBe(`@${name}:localhost`)
      expect(login.device_id).toBeTruthy()
      const authenticated = sdk.createClient({ baseUrl: server, accessToken: login.access_token, userId: login.user_id, deviceId: login.device_id })
      expect((await authenticated.whoami()).user_id).toBe(login.user_id)
      await authenticated.logout()
    }
    await expect(signIn('alice', 'incorrect')).rejects.toMatchObject({ errcode: 'M_FORBIDDEN' })
  }, 60000)
})
