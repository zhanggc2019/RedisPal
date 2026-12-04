import { Buffer } from 'buffer'

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

// asArg maps text, numbers and binary values to the Wails argument shape.
export function asArg(value) {
  return value && typeof value === 'object' ? value : { text: String(value ?? '') }
}

// display renders binary bytes with an explicit hex prefix.
export function display(value) {
  if (value && typeof value === 'object' && 'hex' in value) return '0x' + value.hex
  if (value && typeof value === 'object') return JSON.stringify(value)
  return value == null ? '' : String(value)
}

// identity distinguishes binary keys from text that looks like hex.
export function identity(value) {
  return typeof value === 'object' ? 'b:' + value.hex : 't:' + value
}

// toBytes exposes the exact Redis bytes for binary views and backup files.
export function toBytes(value) {
  const raw = asArg(value)
  return raw.hex == null ? encoder.encode(raw.text) : Buffer.from(raw.hex, 'hex')
}

// fromBytes keeps valid UTF-8 readable and returns a hex argument for all other data.
export function fromBytes(bytes) {
  try {
    return decoder.decode(bytes)
  } catch {
    return { hex: Buffer.from(bytes).toString('hex') }
  }
}
