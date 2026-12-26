const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')
const { createPublicKey } = require('node:crypto')

const unsignedSmoke = process.env.OLM_UNSIGNED_SMOKE === '1'
const desktopRelease = ['darwin', 'win32'].includes(process.platform) && !unsignedSmoke
const windows = process.platform === 'win32' && desktopRelease
const mac = process.platform === 'darwin' && desktopRelease
const settingsPath = desktopRelease && process.env.OLM_RELEASE_SETTINGS
const settings = settingsPath && JSON.parse(readFileSync(resolve(settingsPath), 'utf8'))
const publisher = process.env.OLM_WINDOWS_PUBLISHER
const homepage = process.env.OLM_RELEASE_HOMEPAGE
const maintainer = process.env.OLM_LINUX_MAINTAINER

if (desktopRelease) {
  const feed = new URL(settings?.feed)
  if (Object.keys(settings).sort().join(',') !== 'feed,publicKey,windowsCertificates' ||
      feed.protocol !== 'https:' || feed.username || feed.password || feed.search || feed.hash ||
      !feed.pathname.endsWith('/') || createPublicKey(settings.publicKey).asymmetricKeyType !== 'ed25519' ||
      !Array.isArray(settings.windowsCertificates) || settings.windowsCertificates.length > 4 ||
      settings.windowsCertificates.some(value => !/^[a-f0-9]{64}$/.test(value))) {
    throw new Error('Release requires HTTPS, an Ed25519 update key and a certificate list')
  }
}
if (windows && (!publisher || settings.windowsCertificates.length === 0)) {
  throw new Error('Windows releases require the signing publisher and pinned certificate fingerprint')
}
if (mac && !process.env.APPLE_KEYCHAIN_PROFILE &&
    !(process.env.APPLE_API_KEY && process.env.APPLE_API_KEY_ID && process.env.APPLE_API_ISSUER)) {
  throw new Error('macOS releases require notarization credentials')
}
if (unsignedSmoke && !process.argv.includes('--dir')) throw new Error('Unsigned builds are limited to unpacked smoke tests')

module.exports = {
  appId: 'org.openlivemessenger.desktop',
  productName: 'Modern Messenger',
  extraMetadata: homepage ? { homepage } : {},
  artifactName: 'Modern-Messenger-${version}-${arch}.${ext}',
  directories: { output: 'dist' },
  files: ['out/**', 'package.json'],
  extraResources: settingsPath ? [{ from: resolve(settingsPath), to: 'release-updates.json' }] : [],
  npmRebuild: false,
  publish: settings ? [{ provider: 'generic', url: settings.feed }] : null,
  forceCodeSigning: desktopRelease,
  mac: {
    category: 'public.app-category.social-networking',
    icon: 'public/assets/messenger-mark.png',
    target: ['dmg', 'zip'],
    hardenedRuntime: true,
    notarize: mac
  },
  win: {
    target: ['nsis'],
    signtoolOptions: { publisherName: publisher ? [publisher] : undefined }
  },
  linux: {
    target: ['deb'],
    executableName: 'modern-messenger',
    syncDesktopName: true,
    maintainer,
    category: 'Network',
    synopsis: 'Desktop messenger for private Matrix homeservers',
    icon: 'public/assets/messenger-mark.png'
  }
}
