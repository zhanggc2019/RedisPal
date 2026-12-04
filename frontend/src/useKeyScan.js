import { computed, markRaw, shallowReactive } from 'vue'
import { MAX_LOADED_KEYS } from './config.js'
import { createKeyTreeIndex, display, scanKeyBatches } from './model.js'
import { call } from './api.js'

/** Build the tree only when the current connection uses a separator. */
export function indexKeys(state, separator, keys) {
  const index = state.tree && separator ? markRaw(createKeyTreeIndex(separator)) : null
  index?.append(keys)
  state.keyIndex = index
}

/** Track scan state per connection, retaining only the bounded result and pending page. */
export function useKeyScan({ sessions, connections, session, settings, notify }) {
  const hasMoreKeys = computed(() => {
    const current = session.value
    return Boolean(current && (current.cursor === null || current.cursor || current.pendingKeys?.length || current.truncated))
  })
  const keyLoadCapped = computed(() => Boolean(session.value?.keys?.length >= MAX_LOADED_KEYS && hasMoreKeys.value))

  /** Abort the live Wails request and invalidate any reply already in flight. */
  function cancelScan(state) {
    if (!state) return
    const request = state.scanRequest
    state.revision++
    state.loading = false
    state.scanRequest = null
    void request?.cancel()
  }

  /** Fill the next page or scan to the configured cache limit. */
  async function scan(id, reset = false, all = false) {
    const state = sessions[id]
    if (!state || state.connecting || state.closing || (state.loading && !reset)) return
    if (!reset && ((state.cursor === '' && !state.pendingKeys.length) || state.keys.length >= MAX_LOADED_KEYS)) return
    const { separator } = connections.value.find(item => item.id === id)
    if (reset) {
      if (state.scanRequest) cancelScan(state)
      indexKeys(state, separator, [])
      state.selected.clear()
    }
    const revision = ++state.revision
    const isCurrent = () => revision === state.revision && sessions[id] === state
    const { db, query, exact } = state
    const pageSize = settings.keyPageSize
    const limit = all ? MAX_LOADED_KEYS : Math.min((reset ? 0 : state.keys.length) + pageSize, MAX_LOADED_KEYS)
    const pattern = exact ? query : (!query ? '*' : /[*?\[\\]/.test(query) ? query : '*' + query + '*')
    state.loading = true
    try {
      await scanKeyBatches(state, limit, reset, cursor => {
        const request = call('Scan', id, db, pattern, cursor, exact, pageSize)
        state.scanRequest = request
        return request
      }, isCurrent, MAX_LOADED_KEYS)
    } catch (error) {
      if (isCurrent()) notify(error, true)
    } finally {
      if (isCurrent()) {
        state.scanRequest = null
        if (state.sorting) {
          state.keys = shallowReactive(state.keys.slice().sort((a, b) => display(a).localeCompare(display(b))))
          indexKeys(state, separator, state.keys)
        }
        state.loading = false
      }
    }
  }

  /** Stop the selected connection while retaining its most recent continuation. */
  function stopScan() {
    cancelScan(session.value)
  }

  return { hasMoreKeys, keyLoadCapped, scan, stopScan, cancelScan }
}
