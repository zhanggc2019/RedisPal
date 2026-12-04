import { fromBytes } from './binary.js'

const encoder = new TextEncoder()

// splitCommand reads Redis-style quoted arguments and preserves hexadecimal byte escapes.
export function splitCommand(line) {
  const parts = []
  let quote = ''
  let active = false
  let closed = false
  let value = ''
  let bytes = []
  const escapes = { n: '\n', r: '\r', t: '\t', b: '\b', a: '\x07' }

  /** Append pending Unicode text before moving to or from a binary escape. */
  function flushText() {
    for (const byte of encoder.encode(value)) bytes.push(byte)
    value = ''
  }

  /** Finish an argument even if it consisted of two empty quotes. */
  function finish() {
    flushText()
    parts.push(fromBytes(Uint8Array.from(bytes)))
    bytes = []
    active = false
    closed = false
  }

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (!quote && /\s/.test(ch)) {
      if (active) finish()
      continue
    }
    if (closed) throw new Error('引号结束后需要空格 / expected whitespace after quote')
    active = true
    if (!quote && (ch === '"' || ch === "'")) {
      quote = ch
    } else if (ch === quote) {
      quote = ''
      closed = true
    } else if (ch === '\\' && quote && i + 1 < line.length) {
      const next = line[i + 1]
      const pair = line.slice(i + 2, i + 4)
      if (quote === '"' && next === 'x' && /^[0-9a-f]{2}$/i.test(pair)) {
        flushText()
        bytes.push(Number.parseInt(pair, 16))
        i += 3
      } else if (quote === '"' || next === "'") {
        value += quote === '"' ? (escapes[next] ?? next) : next
        i++
      } else {
        value += ch
      }
    } else {
      value += ch
    }
  }
  if (quote) throw new Error('引号未闭合 / unterminated quote')
  if (active) finish()
  return parts
}
