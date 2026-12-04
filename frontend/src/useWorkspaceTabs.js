import { computed, ref } from 'vue'
import { identity } from './model.js'
import { tabName } from './tabs.js'

/** Own workspace tabs, connection selection, and focus after closing a tab. */
export function useWorkspaceTabs({ connections, selectedId, sessions, tr, confirmDiscard, dismissMenu }) {
  const tabs = ref([{ id: 'home', kind: 'home' }])
  const activeId = ref('home')
  const focusTabId = ref(null)
  const active = computed(() => tabs.value.find(tab => tab.id === activeId.value) ?? tabs.value[0])
  const tabNames = computed(() => Object.fromEntries(tabs.value.map(tab => [tab.id, tabName(tab, connections.value, tr)])))

  /** Reuse key and status tabs, keeping explicitly requested CLI tabs independent. */
  function openTab(data, fresh = false) {
    const id = fresh ? crypto.randomUUID() : JSON.stringify([data.kind, data.connection, data.db, data.key === undefined ? null : identity(data.key)])
    if (sessions[data.connection]?.closing) return
    if (!tabs.value.some(tab => tab.id === id)) tabs.value.push({ id, ...data })
    activateTab(id)
  }

  /** Restore the connection that owns the active tab. */
  function activateTab(id) {
    activeId.value = id
    const tab = tabs.value.find(item => item.id === id)
    if (tab?.connection) selectedId.value = tab.connection
  }

  /** Confirm any unsaved drafts before closing non-home tabs. */
  async function closeTabs(ids) {
    dismissMenu()
    const closing = tabs.value.filter(tab => tab.kind !== 'home' && ids.includes(tab.id))
    if (await confirmDiscard(closing)) removeTabs(closing)
  }

  /** Close one tab through the same confirmation path as a batch. */
  function closeTab(id) {
    return closeTabs([id])
  }

  /** Restore keyboard focus to a neighbour and keep an unrelated active tab selected. */
  function removeTabs(closing) {
    const removed = new Set(closing)
    const index = tabs.value.findIndex(tab => removed.has(tab) && tab.id === activeId.value)
    const pivot = index < 0 ? tabs.value.findIndex(tab => removed.has(tab)) : index
    if (pivot < 0) return
    const neighbour = tabs.value.slice(0, pivot).findLast(tab => !removed.has(tab))
      ?? tabs.value.slice(pivot + 1).find(tab => !removed.has(tab))
    tabs.value = tabs.value.filter(tab => !removed.has(tab))
    if (index >= 0 && neighbour) activateTab(neighbour.id)
    focusTabId.value = neighbour?.id || null
  }

  /** Find key tabs affected by an operation on the given connection and database. */
  function databaseTabs(id, db, keys) {
    return tabs.value.filter(tab => tab.kind === 'key' && tab.connection === id && tab.db === db && (!keys || keys.has(identity(tab.key))))
  }

  /** Clear a focus request after the tab strip has acted on it. */
  function clearTabFocus(id) {
    if (focusTabId.value === id) focusTabId.value = null
  }

  return { tabs, activeId, focusTabId, active, tabNames, openTab, activateTab, closeTabs, closeTab, removeTabs, databaseTabs, clearTabFocus }
}
