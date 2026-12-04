import { Application, Browser, Call, Clipboard, Dialogs, Events, Window } from '@wailsio/runtime'
import { asArg } from './model.js'

// call invokes a named method on the Go Redis service.
export function call(method, ...args) {
  return Call.ByName('redismanager/internal/redisdesk.Service.' + method, ...args)
}

// describeError normalizes IPC failures into text that can be shown to the user.
export function describeError(error) {
  if (typeof error === 'string') return error
  if (error instanceof Error) return error.message || error.name || 'Unknown error'
  if (error && typeof error === 'object') {
    if (typeof error.message === 'string' && error.message) return error.message
    if (typeof error.error === 'string' && error.error) return error.error
    if (typeof error.detail === 'string' && error.detail) return error.detail
    try {
      const text = JSON.stringify(error)
      if (text !== undefined) return text
    } catch { /* Fall through to a stable fallback for cyclic or opaque values. */ }
  }
  return error == null ? 'Unknown error' : String(error)
}

// serviceCall invokes the Redis service and rethrows a normalized Error.
export async function serviceCall(method, ...args) {
  try {
    return await call(method, ...args)
  } catch (error) {
    const normalized = new Error(describeError(error))
    try {
      normalized.cause = error
    } catch { /* Ignore environments that do not allow extending the error. */ }
    throw normalized
  }
}

// updateCall invokes the application-level release service.
export function updateCall(method, ...args) {
  return Call.ByName('main.ReleaseUpdates.' + method, ...args)
}

// desktopCall invokes window lifecycle actions on the native application.
export function desktopCall(method, ...args) {
  return Call.ByName('main.DesktopWindow.' + method, ...args)
}

// secretCall accesses the operating system credential store from the desktop connection editor.
export function secretCall(method, ...args) {
  return Call.ByName('redismanager/internal/redisdesk.SecretStore.' + method, ...args)
}

// command sends a complete RESP command with binary-safe arguments.
export async function command(id, db, ...args) {
  const reply = await call('Command', id, db, args.map(asArg))
  return reply.value
}

// selectFile opens the native file chooser for a certificate or private key path.
export function selectFile(title) {
  return Dialogs.OpenFile({ Title: title, CanChooseFiles: true, AllowsMultipleSelection: false })
}

export { Application, Browser, Clipboard, Events, Window }
