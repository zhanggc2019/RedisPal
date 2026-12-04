// Preserve the shared helpers' import path while keeping their implementations independent.
export { asArg, display, fromBytes, identity, toBytes } from './binary.js'
export { splitCommand } from './commandline.js'
export { createKeyTreeIndex, scanKeyBatches } from './keytree.js'
export { endpoint, normalizeConnections } from './workspace.js'
export { decodeBackup, MAX_BACKUP_BYTES, MAX_BACKUP_ROWS } from './backup.js'
export { parseInfo } from './info.js'

// download writes a generated backup or result through the WebView download manager.
export function download(name, data, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([data], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}
