// parseInfo exposes the Redis INFO fields and sections without rounding large counters.
export function parseInfo(text = '') {
  const sections = {}
  let name = 'Server'
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('# ')) {
      name = line.slice(2)
    } else if (line.includes(':')) {
      const end = line.indexOf(':')
      ;(sections[name] ??= {})[line.slice(0, end)] = line.slice(end + 1)
    }
  }
  return sections
}
