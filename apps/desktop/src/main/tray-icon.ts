import { join } from 'node:path'
import { nativeImage, type NativeImage } from 'electron'

export function messengerIcon(): NativeImage {
  return nativeImage.createFromPath(join(__dirname, '../renderer/assets/messenger-mark.png'))
}
