import { display, identity } from './binary.js'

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

/** Consume scan pages in order while bounding both visible and buffered keys. */
export async function scanKeyBatches(state, limit, reset, request, isCurrent, cacheLimit = Infinity) {
  function append(keys) {
    state.keyIndex?.append(keys)
    state.keys.push(...keys)
  }

  if (reset) {
    state.keys.length = 0
    state.pendingKeys.length = 0
    // A null cursor can resume from the beginning until the first reply arrives.
    state.cursor = null
    state.truncated = false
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
      if (state.keys.length + next.length + state.pendingKeys.length >= cacheLimit) {
        state.truncated = true
        break
      }
      state.seen.add(id)
      if (next.length < room) next.push(value)
      else state.pendingKeys.push(value)
    }
    append(next)
  }
}
