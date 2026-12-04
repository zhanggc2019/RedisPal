import { display, splitCommand } from './model.js'

export const CLI_HISTORY_LIMIT = 1000

/** Identify commands whose arguments may contain authentication credentials. */
export function privateCommand(args) {
  const names = args.map(arg => display(arg).toUpperCase())
  const [command, subcommand] = names
  return ['AUTH', 'HELLO', 'ACL'].includes(command) ||
    (command === 'CONFIG' && subcommand === 'SET') ||
    (command === 'MIGRATE' && names.slice(6).some(arg => arg === 'AUTH' || arg === 'AUTH2'))
}

/** Read legacy history and discard entries that cannot safely be retained or exported. */
export function safeCliHistory(raw) {
  let entries
  try { entries = JSON.parse(raw) } catch { return [] }
  if (!Array.isArray(entries)) return []
  return entries.filter(line => {
    if (typeof line !== 'string' || !line.trim()) return false
    try { return !privateCommand(splitCommand(line)) } catch { return false }
  }).slice(-CLI_HISTORY_LIMIT)
}
