import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { app } from 'electron'
import updater from 'electron-updater'
import type { ProviderRuntimeOptions } from 'electron-updater/out/providers/Provider.js'
import { maxManifestBytes, releaseSettingsSchema, verifyUpdateManifest } from './update-manifest'

const run = promisify(execFile)
const day = 24 * 60 * 60 * 1000
type UpdateInfo = ReturnType<typeof verifyUpdateManifest>

async function loadManifest(url: URL): Promise<string> {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) })
  if (!response.ok || !response.body) throw new Error('Update metadata is unavailable')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const result = await reader.read()
      if (result.done) break
      size += result.value.byteLength
      if (size > maxManifestBytes) throw new Error('Update metadata exceeds limit')
      chunks.push(result.value)
    }
    return Buffer.concat(chunks).toString('utf8')
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

async function verifyWindowsPublisher(path: string, certificates: string[]): Promise<string | null> {
  const systemRoot = process.env.SystemRoot
  if (!systemRoot) return 'Cannot locate Windows signature verifier'
  try {
    const { stdout } = await run(join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      '$ErrorActionPreference = "Stop"; ' +
        '$signature = Get-AuthenticodeSignature -LiteralPath $env:OLM_UPDATE_CANDIDATE; ' +
        'if ($signature.Status -ne "Valid" -or !$signature.SignerCertificate) { exit 1 }; ' +
        '$hash = [Security.Cryptography.SHA256]::Create().ComputeHash($signature.SignerCertificate.RawData); ' +
        '[BitConverter]::ToString($hash).Replace("-", "").ToLowerInvariant()'
    ], { env: { ...process.env, OLM_UPDATE_CANDIDATE: path }, timeout: 60_000, windowsHide: true })
    if (certificates.includes(stdout.trim())) return null
  } catch {
    return 'Windows signature verification failed'
  }
  return 'Update signer is not trusted'
}

export async function startUpdates(): Promise<void> {
  if (!app.isPackaged || !['darwin', 'win32'].includes(process.platform) || !['arm64', 'x64'].includes(process.arch)) return
  const settings = releaseSettingsSchema.parse(JSON.parse(
    await readFile(join(process.resourcesPath, 'release-updates.json'), 'utf8')
  ))
  if (process.platform === 'win32') {
    if (settings.windowsCertificates.length === 0 || !(updater.autoUpdater instanceof updater.NsisUpdater)) return
    const builtInPolicy = await readFile(join(process.resourcesPath, 'app-update.yml'), 'utf8')
    if (!/^publisherName:\s*(?:\r?\n\s+-\s+|\[)[^\r\n]+/m.test(builtInPolicy)) return
    updater.autoUpdater.verifyUpdateCodeSignature = (_publishers, path) => verifyWindowsPublisher(path, settings.windowsCertificates)
  }
  const base = new URL(`${process.platform}/${process.arch}/`, settings.feed)
  class SignedProvider extends updater.Provider<UpdateInfo> {
    constructor(_options: unknown, _client: unknown, runtime: ProviderRuntimeOptions) {
      super(runtime)
    }

    async getLatestVersion(): Promise<UpdateInfo> {
      const manifest = await loadManifest(new URL('release.json', base))
      return verifyUpdateManifest(manifest, settings.publicKey, process.platform, process.arch, Date.now())
    }

    resolveFiles(info: UpdateInfo) {
      return info.files.map(file => ({ url: new URL(file.url, base), info: file }))
    }
  }

  const auto = updater.autoUpdater
  auto.logger = null
  auto.on('error', () => undefined)
  auto.allowDowngrade = false
  auto.allowPrerelease = false
  auto.disableWebInstaller = true
  auto.disableDifferentialDownload = true
  auto.setFeedURL({ provider: 'custom', updateProvider: SignedProvider })

  const check = () => { void auto.checkForUpdates().catch(() => undefined) }
  setTimeout(check, 30_000).unref()
  setInterval(check, day).unref()
}
