import { display, identity } from './binary.js'
import { DEFAULT_KEY_LOAD_LIMIT } from './config.js'

/** Index visible Redis keys by their literal separator, with stable binary identities. */
export function createKeyTreeIndex(separator) {
  const nodes = []
  const byId = new Map()

  function add(id, title, siblings) {
    let node = byId.get(id)
    if (!node) {
      node = { id, title, value: undefined, children: [], descendantCount: 0 }
      byId.set(id, node)
      siblings.push(node)
    }
    return node
  }

  function append(keys) {
    for (const value of keys) {
      if (typeof value !== 'string' || !separator) {
        add(identity(value), display(value), nodes).value = value
        continue
      }
      if (byId.get(identity(value))?.value !== undefined) continue
      const segments = value.split(separator)
      let siblings = nodes
      let path = 't:'
      let node
      for (let i = 0; i < segments.length; i++) {
        path += (i === 0 ? '' : separator) + segments[i]
        node = add(path, segments[i], siblings)
        if (i < segments.length - 1) node.descendantCount++
        siblings = node.children
      }
      node.value = value
    }
  }

  return { nodes, append }
}

/** Pause at the default threshold and add one configured batch on each later request. */
export function keyLoadTarget(loaded, pageSize, all) {
  if (loaded >= DEFAULT_KEY_LOAD_LIMIT) return loaded + pageSize
  return all ? DEFAULT_KEY_LOAD_LIMIT : Math.min(loaded + pageSize, DEFAULT_KEY_LOAD_LIMIT)
}

/** Consume scan pages in order and keep overflow for the following load. */
export async function scanKeyBatches(state, limit, reset, request, isCurrent) {
  /** Append large replies in slices that fit within the browser's argument limit. */
  function append(keys) {
    state.keyIndex?.append(keys)
    const size = 10000
    for (let start = 0; start < keys.length; start += size) {
      state.keys.push(...keys.slice(start, start + size))
    }
  }

  if (reset) {
    state.keys.length = 0
    state.pendingKeys.length = 0
    // A null cursor can resume from the beginning until the first reply arrives.
    state.cursor = null
    state.seen.clear()
  }
  append(state.pendingKeys.splice(0, limit - state.keys.length))
  while (state.cursor !== '' && state.keys.length < limit) {
    const page = await request(state.cursor ?? '')
    if (!isCurrent()) return
    state.cursor = page.cursor
    const room = limit - state.keys.length
    const next = []
    for (const value of page.keys) {
      const id = identity(value)
      if (state.seen.has(id)) continue
      state.seen.add(id)
      if (next.length < room) next.push(value)
      else state.pendingKeys.push(value)
    }
    append(next)
  }
}
