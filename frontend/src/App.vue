<script setup>
import { computed, defineAsyncComponent, markRaw, nextTick, onMounted, onUnmounted, provide, reactive, ref, shallowReactive, watch } from 'vue'
import { darkTheme, enUS, NConfigProvider, zhCN } from 'naive-ui'
import {
  Activity, BookOpen, ChevronDown, ChevronRight, CircleCheck, CircleHelp, Database, Download, Ellipsis, Folder,
  FolderPlus, Info, Keyboard, List, ListChecks, Network, Plus, RefreshCw, Search, Server, Settings, Terminal, Trash2, Upload, X,
} from '@lucide/vue'
import { Application, call, describeError, desktopCall, Events, secretCall, Window } from './api.js'
import { asArg, display, download, identity, normalizeConnections } from './model.js'
import { decodeBackup, MAX_BACKUP_BYTES, restoreBackup } from './backup.js'
import { DEFAULT_KEY_LOAD_LIMIT, DEFAULT_KEY_PAGE_SIZE, KEY_PAGE_SIZES, MAX_BACKUP_MB, WORKSPACE_STORAGE_KEY } from './config.js'
import { createKeyedTranslator, createTranslator } from './i18n.js'
import { normalizeLanguage } from './locale.js'
import { appearance, normalizePreset } from './theme.js'
import { indexKeys, useKeyScan } from './useKeyScan.js'
import { useReleaseUpdates } from './useReleaseUpdates.js'
import { useWorkspacePersistence } from './useWorkspacePersistence.js'
import { useWorkspaceTabs } from './useWorkspaceTabs.js'
import { loadWorkspace, migrateProfiles, profileForStorage, withoutProfileSecrets } from './workspace.js'
import ConnectionDialog from './ConnectionDialog.vue'
import KeyTree from './KeyTree.vue'
import WorkspaceSidebar from './components/WorkspaceSidebar.vue'
import KeyPanel from './KeyPanel.vue'
import ServerPanel from './ServerPanel.vue'
import ToolsPanel from './ToolsPanel.vue'
import WorkspaceTabs from './components/WorkspaceTabs.vue'
import WorkspaceMenu from './components/WorkspaceMenu.vue'
import SettingsDialog from './components/SettingsDialog.vue'
import HelpDialog from './components/HelpDialog.vue'
import ShortcutsDialog from './components/ShortcutsDialog.vue'

const CliPanel = defineAsyncComponent(() => import('./CliPanel.vue'))
const ProfilerPanel = defineAsyncComponent(() => import('./ProfilerPanel.vue'))
const PubSubPanel = defineAsyncComponent(() => import('./PubSubPanel.vue'))
const SearchPanel = defineAsyncComponent(() => import('./SearchPanel.vue'))

const loadedWorkspace = loadWorkspace(localStorage, WORKSPACE_STORAGE_KEY)
const restored = loadedWorkspace.workspace
const connections = ref(restored.connections || [])
const groups = ref(restored.groups || [])
const { scanCount: legacyScanCount, ...savedSettings } = restored.settings || {}
// Older workspaces saved 400 even when the user had never selected a batch size.
const savedKeyPageSize = savedSettings.keyPageSize ?? (legacyScanCount === 400 ? undefined : legacyScanCount)
const settings = reactive({
  theme: 'light', sidebar: 264, zoom: 100, recentConnections: [],
  ...savedSettings, language: normalizeLanguage(restored.settings?.language),
  font: typeof savedSettings.font === 'string' ? savedSettings.font : '',
  keyPageSize: KEY_PAGE_SIZES.includes(savedKeyPageSize) ? savedKeyPageSize : DEFAULT_KEY_PAGE_SIZE,
  scheme: normalizePreset(restored.settings?.scheme),
})
const sessions = reactive(Object.create(null))
const connectionErrors = reactive(Object.create(null))
const sidebarMode = ref('keys')
const viewportWidth = ref(innerWidth)
const sidebarPreview = ref(null)
/** Preserve room for the workbench when the window or zoom reduces its logical width. */
const sidebarMax = computed(() => {
  const logicalWidth = viewportWidth.value / (settings.zoom / 100)
  return Math.max(224, Math.floor(logicalWidth * (logicalWidth < 720 ? .40 : .55)))
})
const selectedId = ref('')
const connection = computed(() => connections.value.find(item => item.id === selectedId.value))
const session = computed(() => sessions[selectedId.value])
const connectionFilter = ref('')
const searchingConnections = ref(false)
const collapsedGroups = reactive(new Set())
const draggedConnection = ref(null)
const dropGroup = ref(null)
const connectionDialog = ref(null)
const savingConnection = ref(false)
const settingsOpen = ref(false)
const helpSection = ref(null)
const closePrompt = ref(false)
const closeBusy = ref(false)
const shortcutsOpen = ref(false)
const context = ref(null)
const question = ref(null)
const message = ref(null)
const fileInput = ref(null)
const backupInput = ref(null)
const backupJob = ref(null)
const batchBusy = ref(false)
const searchInput = ref(null)
const themeQuery = matchMedia('(prefers-color-scheme: dark)')
const systemDark = ref(themeQuery.matches)
let messageTimer
let stopCloseListener
let stopTrayQuitListener
let questionRevision = 0

/** Select the current interface language for a label. */
const tr = createTranslator(() => settings.language)
const t = createKeyedTranslator(() => settings.language)

/** Show the result of a server or workspace operation. */
function notify(text, error = false) {
  clearTimeout(messageTimer)
  message.value = { text: describeError(text), error }
  messageTimer = setTimeout(() => { message.value = null }, error ? 8000 : 4200)
}

/** Open a Help command and immediately check the feed when requested. */
function openHelp(section) {
  context.value = null
  helpSection.value = section
  if (section === 'updates' && (releaseConfig.value.github || releaseConfig.value.signed)) void checkForUpdate(true)
}

/** Ask for a value or explicit destructive-action confirmation inside the desktop window. */
function ask(options) {
  if (question.value) return Promise.resolve(null)
  return new Promise(resolve => {
    question.value = { id: ++questionRevision, input: false, value: '', ...options, resolve }
  })
}

/** Dismiss an app dialog and resolve its pending action. */
function answer(ok) {
  const dialog = question.value
  if (!dialog) return
  question.value = null
  dialog.resolve(ok ? (dialog.checkbox ? { checked: Boolean(dialog.checked) } : dialog.input ? dialog.value : true) : null)
}

provide('tr', tr)
provide('notify', notify)
provide('ask', ask)
provide('confirmDiscard', confirmDiscard)

async function confirmDiscard(candidates) {
  const dirty = candidates.filter(tab => tab.dirty)
  if (!dirty.length) return true
  return Boolean(await ask({
    title: tr('放弃未保存的修改？', 'Discard unsaved changes?'),
    text: dirty.map(tab => tabNames.value[tab.id]).join('\n'),
    confirmLabel: tr('放弃修改', 'Discard changes'),
    danger: true,
  }))
}
/** Write private connection fields to the native credential store. */
const protect = secrets => secretCall('Save', secrets)
/** Release an unused reference after its replacement was committed. */
const removeSecret = ref => secretCall('Delete', ref)
const workspace = useWorkspacePersistence({
  loaded: loadedWorkspace, connections, groups, settings, protect, remove: removeSecret,
  onError: error => notify(t('workspace.saveError') + ' · ' + describeError(error), true),
})
watch(() => settings.language, lang => {
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : lang
}, { immediate: true })
const palette = computed(() => settings.theme === 'dark' || (settings.theme === 'system' && systemDark.value) ? 'dark' : 'light')
const activeTheme = computed(() => appearance(settings.scheme, palette.value, settings.font))
const visibleGroups = computed(() => [...groups.value, { id: '', name: tr('未分组', 'Ungrouped') }].map(group => ({
  ...group,
  connections: connections.value.filter(item => (item.groupId || '') === group.id &&
    (item.name + ' ' + item.addr).toLowerCase().includes(connectionFilter.value.trim().toLowerCase())),
})).filter(group => group.id ? !connectionFilter.value || group.connections.length : group.connections.length))
const selectedKeys = computed(() => session.value?.keys.filter(key => session.value.selected.has(identity(key))) || [])
const recentConnections = computed(() => (Array.isArray(settings.recentConnections) ? settings.recentConnections : [])
  .map(id => connections.value.find(item => item.id === id && !item.temporary)).filter(Boolean))
const connectingOrClosing = new Set()
const { hasMoreKeys, keyMemoryWarning, scan, stopScan, cancelScan } = useKeyScan({ sessions, connections, session, settings, notify })
const keyLoadThreshold = DEFAULT_KEY_LOAD_LIMIT.toLocaleString()
const { tabs, activeId, focusTabId, active, tabNames, openTab, activateTab, closeTabs, closeTab, removeTabs, databaseTabs, clearTabFocus } =
  useWorkspaceTabs({ connections, selectedId, sessions, tr, confirmDiscard, dismissMenu: () => { context.value = null } })
const { releaseConfig, availableUpdate, updateFeedback, checkingUpdates, updating, deferredRestart, updatePending, updateTitle, updateAction, checkForUpdate, dismissUpdate, openUpdate } =
  useReleaseUpdates({ t, helpSection, beforeRestart })

/** Confirm unsaved tabs and persist pending settings before applying an update. */
async function beforeRestart() {
  if (tabs.value.some(tab => tab.dirty)) helpSection.value = null
  if (!await confirmDiscard(tabs.value)) return false
  await workspace.ready
  workspace.flush()
  return true
}

/** Open an empty editor or a copy of the selected connection. */
async function editConnection(item = null, clone = false) {
  context.value = null
  const defaults = normalizeConnections([{ addr: '127.0.0.1:6379', name: ' ', separator: ':' }]).connections[0]
  try {
    if (item) {
      await workspace.ready
      item = connections.value.find(profile => profile.id === item.id) ?? item
    }
    const credentials = item?.secretRef ? await secretCall('Load', item.secretRef) : {}
    const initial = { ...defaults, name: '', ...item, ...credentials }
    delete initial.temporary
    delete initial.secretRef
    if (clone) {
      initial.id = crypto.randomUUID()
      initial.name += tr(' 副本', ' copy')
      initial.dbNames = { ...initial.dbNames }
    }
    connectionDialog.value = { initial, editing: Boolean(item && !clone) }
  } catch (error) {
    notify(error, true)
  }
}

/** Save connection changes and release live clients when their settings change. */
async function saveConnection(item) {
  if (savingConnection.value) return
  savingConnection.value = true
  let unusedRef
  try {
    await workspace.ready
    if (sessions[item.id] && !await disconnect(item.id)) return
    const [profile, ref] = await profileForStorage(item, protect)
    unusedRef = ref
    const previous = connections.value.find(connection => connection.id === item.id)
    const next = previous ? connections.value.map(connection => connection === previous ? profile : connection) : [...connections.value, profile]
    workspace.commit(next)
    connections.value = next
    unusedRef = ''
    connectionDialog.value = null
    if (previous?.secretRef) await removeSecret(previous.secretRef)
  } catch (error) {
    notify(error, true)
  } finally {
    if (unusedRef) await removeSecret(unusedRef).catch(() => {})
    savingConnection.value = false
  }
}

/** Open a saved server and populate its database selector and first key page. */
async function connect(item) {
  selectedId.value = item.id
  if (connectingOrClosing.has(item.id)) return
  if (sessions[item.id]) {
    if (!sessions[item.id].connecting) openTab({ kind: 'server', connection: item.id })
    return
  }
  connectingOrClosing.add(item.id)
  delete connectionErrors[item.id]
  sessions[item.id] = { connecting: true }
  try {
    const started = performance.now()
    await call('Connect', item.id, item)
    const latency = Math.round(performance.now() - started)
    const info = await call('Info', item.id, 0)
    const db = info.databases.includes(item.lastDb) ? item.lastDb : 0
    sessions[item.id] = {
      connecting: false, latency, db, info, keys: shallowReactive([]), pendingKeys: shallowReactive([]), cursor: '', query: '', exact: false,
      tree: Boolean(item.separator), keyIndex: null, expanded: new Set(), selected: new Set(), seen: markRaw(new Set()),
      multi: false, loading: false, revision: 0, sorting: false,
      history: item.searchHistory || [],
    }
    if (!item.temporary) settings.recentConnections = [item.id, ...recentConnections.value.map(entry => entry.id).filter(id => id !== item.id)].slice(0, 5)
    if (selectedId.value === item.id) openTab({ kind: 'server', connection: item.id })
    void scan(item.id, true)
  } catch (error) {
    await call('Disconnect', item.id).catch(() => {})
    delete sessions[item.id]
    connectionErrors[item.id] = error.message || String(error)
  } finally {
    connectingOrClosing.delete(item.id)
  }
}

/** Close the server's tabs before dropping its backend session. */
async function disconnect(id) {
  context.value = null
  if (connectingOrClosing.has(id)) return false
  connectingOrClosing.add(id)
  try {
    const closing = tabs.value.filter(tab => tab.connection === id)
    if (!await confirmDiscard(closing)) return false
    if (sessions[id]) {
      sessions[id].closing = true
      cancelScan(sessions[id])
      await call('Disconnect', id)
    }
    delete sessions[id]
    delete connectionErrors[id]
    removeTabs(closing)
    return true
  } catch (error) {
    notify(error, true)
    return false
  } finally {
    if (sessions[id]) sessions[id].closing = false
    connectingOrClosing.delete(id)
  }
}

/** Remove only the saved profile after explicit confirmation. */
async function removeConnection(item) {
  context.value = null
  if (!await ask({ title: tr('删除连接', 'Delete connection'), text: item.name, danger: true })) return
  try {
    await workspace.ready
    if (!await disconnect(item.id)) return
    const ref = connections.value.find(connection => connection.id === item.id)?.secretRef
    const next = connections.value.filter(connection => connection.id !== item.id)
    workspace.commit(next)
    connections.value = next
    if (ref) await removeSecret(ref)
  } catch (error) {
    notify(error, true)
  }
}

/** Add or rename a locally stored connection group. */
async function editGroup(group) {
  context.value = null
  const value = await ask({ title: group ? tr('重命名分组', 'Rename group') : tr('新建分组', 'New group'), input: true, value: group?.name || '' })
  const name = value?.trim()
  if (!name) return
  if (groups.value.some(item => item.name === name && item.id !== group?.id)) return notify(tr('分组名称已存在', 'Group name is already used'), true)
  if (group) groups.value.find(item => item.id === group.id).name = name
  else groups.value.push({ id: crypto.randomUUID(), name })
}

/** Drop a group and keep its connections available in the ungrouped list. */
async function removeGroup(group) {
  context.value = null
  if (!await ask({ title: tr('删除分组', 'Delete group'), text: group.name, danger: true })) return
  for (const item of connections.value) if (item.groupId === group.id) item.groupId = ''
  groups.value = groups.value.filter(item => item.id !== group.id)
}

/** Move a saved connection one row in its own group. */
function moveConnection(item, delta) {
  const index = connections.value.indexOf(item)
  const neighbours = connections.value.map((c, i) => ({ c, i })).filter(({ c }) => c.groupId === item.groupId)
  const target = neighbours[neighbours.findIndex(({ i }) => i === index) + delta]
  if (target) [connections.value[index], connections.value[target.i]] = [connections.value[target.i], connections.value[index]]
  context.value = null
}

/** Track a connection dragged from the sidebar without exposing its configuration. */
function startConnectionDrag(event, item) {
  if (!event.dataTransfer) return
  draggedConnection.value = item
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('application/x-redispal-connection', item.id)
}

/** Accept an in-app drag only over a different named group. */
function overConnectionGroup(event, groupId) {
  if (!groupId || !draggedConnection.value || draggedConnection.value.groupId === groupId) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  dropGroup.value = groupId
}

/** Retain the highlight when the pointer moves between children of a group. */
function leaveConnectionGroup(event, groupId) {
  if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
  if (dropGroup.value === groupId) dropGroup.value = null
}

/** Move the saved profile without changing its ID or its active Redis session. */
function dropConnection(event, groupId) {
  const item = draggedConnection.value
  if (!item) return
  event.preventDefault()
  if (groupId && groupId !== item.groupId && groups.value.some(group => group.id === groupId)) {
    item.groupId = groupId
    collapsedGroups.delete(groupId)
  }
  endConnectionDrag()
}

/** Clear transient drag state after a drop or cancellation. */
function endConnectionDrag() {
  draggedConnection.value = null
  dropGroup.value = null
}

/** Import legacy or current connection bundles and leave existing profiles intact. */
async function importConnections(event) {
  const file = event.target.files[0]
  event.target.value = ''
  if (!file) return
  try {
    await workspace.ready
    if (file.size > MAX_BACKUP_BYTES) throw new Error(tr('连接文件过大', 'Connection file is too large'))
    const parsed = normalizeConnections(JSON.parse(await file.text()))
    await migrateProfiles(parsed.connections, protect, removeSecret, imported => {
      const nextGroups = [...groups.value]
      const groupMap = new Map()
      for (const group of parsed.groups) {
        const present = nextGroups.find(item => item.id === group.id || item.name === group.name)
        groupMap.set(group.id, present?.id ?? group.id)
        if (!present) nextGroups.push(group)
      }
      const ids = new Set(connections.value.map(item => item.id))
      const next = [...connections.value]
      for (const item of imported) {
        const id = ids.has(item.id) ? crypto.randomUUID() : item.id
        ids.add(id)
        next.push({ ...item, id, groupId: groupMap.get(item.groupId) ?? '' })
      }
      workspace.commit(next, nextGroups)
      connections.value = next
      groups.value = nextGroups
    })
    notify(tr('已导入连接', 'Connections imported') + ' · ' + parsed.connections.length)
  } catch (error) {
    notify(error, true)
  }
}

/** Export saved profiles and groups in a single configuration bundle. */
async function exportConnections() {
  const answer = await ask({
    title: t('workspace.export'),
    text: t('workspace.exportDetails'),
    checkbox: t('workspace.exportSecrets'),
    confirmLabel: t('workspace.exportConfirm'),
  })
  if (!answer) return
  try {
    await workspace.ready
    const exported = []
    for (const item of connections.value.filter(item => !item.temporary)) {
      const profile = withoutProfileSecrets(item)
      if (answer.checked) {
        if (item.secretRef) Object.assign(profile, await secretCall('Load', item.secretRef))
        else {
          const { secretRef: _, ...legacy } = item
          Object.assign(profile, legacy)
        }
      }
      exported.push(profile)
    }
    download('redis-connections.json', JSON.stringify({ connections: exported, groups: groups.value }, null, 2))
  } catch (error) {
    notify(error, true)
  }
}

/** Save a search suggestion and restart from the beginning of the selected database. */
function search() {
  if (session.value.query) {
    session.value.history = [...new Set([session.value.query, ...session.value.history])].slice(0, 30)
    connection.value.searchHistory = session.value.history
  }
  return scan(selectedId.value, true)
}

/** Select a new logical database without changing already opened tabs. */
async function selectDatabase(db) {
  const state = session.value
  const item = connection.value
  const id = item.id
  state.db = db
  item.lastDb = db
  state.expanded.clear()
  openTab({ kind: 'server', connection: id })
  await scan(id, true)
}

/** Label the current database with an optional user-provided name. */
async function nameDatabase() {
  const item = connection.value
  const db = session.value.db
  const name = await ask({ title: tr('数据库名称', 'Database name'), input: true, value: item.dbNames?.[db] ?? '' })
  if (name !== null) item.dbNames = { ...item.dbNames, [db]: name.trim() }
}

/** Switch between the key tree and the flat list. */
function toggleTree() {
  const state = session.value
  state.tree = !state.tree
  indexKeys(state, connection.value.separator, state.keys)
}

/** Expand or collapse one folder while preserving its exact key identity. */
function toggleFolder(id) {
  const expanded = session.value.expanded
  if (expanded.has(id)) expanded.delete(id)
  else expanded.add(id)
}

/** Toggle membership in the explicit batch selection. */
function checkKey(key) {
  const selected = session.value.selected
  const id = identity(key)
  if (selected.has(id)) selected.delete(id)
  else selected.add(id)
}

/** Open a key tab scoped to the exact database and raw bytes selected in the sidebar. */
function openKey(key) {
  openTab({ kind: 'key', connection: selectedId.value, db: session.value.db, key })
}

/** Refresh names and update open tabs after creating, renaming or deleting a key. */
function keyChanged(tab, key) {
  const state = sessions[tab.connection]
  if (key !== undefined) {
    const next = { kind: 'key', connection: tab.connection, db: tab.db, key }
    openTab(next)
    if (tab.kind === 'new' || identity(key) !== identity(tab.key)) removeTabs([tab])
  } else removeTabs([tab])
  if (state && state.db === tab.db) scan(tab.connection, true)
}

/** Open a server-side tools tab on the currently selected database. */
function openTool(kind, fresh = false) {
  context.value = null
  if (!session.value || session.value.connecting) return
  if (kind === 'new' && connection.value?.readOnly) return
  if (kind === 'server') openTab({ kind, connection: selectedId.value })
  else openTab({ kind, connection: selectedId.value, db: session.value.db }, fresh)
}

/** Export selected keys using Redis DUMP and an explicit expiration timestamp. */
async function exportKeys() {
  const keys = selectedKeys.value.length ? selectedKeys.value : session.value.keys
  if (!keys.length) return notify(tr('当前没有可导出的键', 'No keys to export'))
  try {
    const rows = await call('Export', selectedId.value, session.value.db, keys.map(asArg))
    download('redis-keys-' + new Date().toISOString().slice(0, 10) + '.json', JSON.stringify({ keys: rows }))
    notify(tr('已导出键', 'Keys exported') + ' · ' + rows.length)
  } catch (error) {
    notify(error, true)
  }
}

/** Restore JSON/legacy CSV backups, reporting per-key failures without hiding successful rows. */
async function importKeys(event) {
  const file = event.target.files[0]
  event.target.value = ''
  if (!file || backupJob.value || !session.value || session.value.connecting || connection.value?.readOnly) return
  const id = selectedId.value
  const state = session.value
  const db = state.db
  let job
  try {
    if (file.size > MAX_BACKUP_BYTES) throw new Error(tr('备份文件超过 ' + MAX_BACKUP_MB + ' MB，请拆分后再导入', 'Backup is larger than ' + MAX_BACKUP_MB + ' MB; split it before importing'))
    const entries = decodeBackup(await file.text())
    if (!await ask({ title: tr('导入键', 'Import keys'), text: 'DB ' + db + ' · ' + entries.length + tr(' 个键', ' keys') })) return
    const replace = await ask({ title: tr('覆盖已存在的键', 'Replace existing keys'), text: tr('取消将保留现有键，继续导入其他键。', 'Cancel keeps existing keys and imports the others.') })
    if (backupJob.value || sessions[id] !== state || state.closing) return
    job = reactive({ processed: 0, imported: 0, total: entries.length, stopped: false })
    backupJob.value = job
    const result = await restoreBackup(entries, batch => call('Import', id, db, batch, Boolean(replace)),
      () => job.stopped || sessions[id] !== state || state.closing,
      progress => { job.processed = progress.processed; job.imported = progress.imported })
    const label = result.processed < entries.length ? tr('导入已停止，已导入', 'Import stopped. Imported') : tr('已导入', 'Imported')
    notify(label + ' · ' + result.imported + (result.failed ? ' / ' + result.errors.join('\n') : ''), result.failed > 0)
  } catch (error) {
    const completed = job?.processed ? tr('已导入', 'Imported') + ' · ' + job.imported + '\n' : ''
    notify(completed + describeError(error), true)
  } finally {
    if (job) {
      backupJob.value = null
      if (sessions[id] === state && state.db === db && !state.closing) void scan(id, true)
    }
  }
}

/** Delete exactly the selected keys after confirming the database and number of keys. */
async function deleteKeys() {
  if (!session.value || session.value.connecting || connection.value?.readOnly) return
  const keys = selectedKeys.value
  const id = selectedId.value
  const db = session.value.db
  const closing = databaseTabs(id, db, new Set(keys.map(identity)))
  if (!keys.length || !await ask({ title: tr('批量删除键', 'Delete selected keys'), text: 'DB ' + db + ' · ' + keys.length + tr(' 个键', ' keys'), danger: true }) || !await confirmDiscard(closing)) return
  try {
    const result = await call('Delete', id, db, keys.map(asArg))
    if (!result.errors.length) removeTabs(closing)
    notify(tr('已删除键', 'Keys deleted') + ' · ' + result.deleted + (result.errors.length ? '\n' + result.errors[0] : ''), result.errors.length > 0)
    if (sessions[id]?.db === db) await scan(id, true)
  } catch (error) {
    notify(error, true)
  }
}

/** Apply a TTL or transfer selected keys after validating the original session and destination. */
async function batchOperation(action) {
  context.value = null
  const state = session.value
  const keys = selectedKeys.value
  if (!state || state.connecting || state.closing || !keys.length || connection.value?.readOnly || batchBusy.value) return
  const id = selectedId.value
  const db = state.db
  const ttl = action === 'ttl'
  const move = action === 'move'
  const count = keys.length + tr(' 个键', ' keys')
  const databases = state.info.databases.filter(target => target !== db)
  if (!ttl && !databases.length) return
  const raw = await ask({
    title: ttl ? tr('批量更新 TTL', 'Set TTL for selected keys') : move ? tr('移动所选键', 'Move selected keys') : tr('复制所选键', 'Copy selected keys'),
    text: 'DB ' + db + ' · ' + count + '\n' + (ttl
      ? tr('输入秒数，-1 为永久，0 为立即过期。', 'Enter seconds. Use -1 to remove expiry or 0 to expire immediately.')
      : tr('输入目标数据库编号。已存在的同名键会跳过。可用目标 ', 'Enter a destination database. Existing keys are skipped. Available targets: ') + databases.join(', ')),
    input: true,
    value: ttl ? '' : String(databases[0]),
    danger: move,
  })
  if (raw === null) return
  const value = Number(raw.trim())
  if (!/^-?\d+$/.test(raw.trim()) || !Number.isSafeInteger(value) ||
      (ttl ? value < -1 || value > 2147483647 : !databases.includes(value))) {
    return notify(tr('请输入有效的 TTL 或目标数据库编号', 'Enter a valid TTL or destination database'), true)
  }
  const removesKeys = move || (ttl && value === 0)
  const closing = removesKeys ? databaseTabs(id, db, new Set(keys.map(identity))) : []
  if (ttl && value === 0 && !await ask({ title: tr('立即过期所选键', 'Expire selected keys immediately'), text: 'DB ' + db + ' · ' + count, danger: true })) return
  if (!await confirmDiscard(closing) || sessions[id] !== state || state.closing || batchBusy.value) return

  batchBusy.value = true
  try {
    const args = keys.map(asArg)
    const result = ttl ? await call('SetBatchTTL', id, db, args, value) : await call('TransferKeys', id, db, args, value, move)
    if (removesKeys) {
      const changed = new Set((result.changed ?? []).map(index => identity(keys[index])))
      removeTabs(closing.filter(tab => changed.has(identity(tab.key))))
    }
    const skipped = result.skipped ? ' · ' + tr('跳过', 'Skipped') + ' ' + result.skipped : ''
    notify(tr('已处理', 'Updated') + ' · ' + result.affected + skipped + (result.errors.length ? '\n' + result.errors[0] : ''), result.errors.length > 0)
    if (sessions[id] === state && (state.db === db || (!ttl && state.db === value))) void scan(id, true)
  } catch (error) {
    notify(error, true)
  } finally {
    batchBusy.value = false
  }
}

/** Clear exactly one selected database after requiring its displayed name to be typed. */
async function flushDatabase() {
  context.value = null
  if (!session.value || session.value.connecting || connection.value?.readOnly) return
  const id = selectedId.value
  const db = session.value.db
  const closing = databaseTabs(id, db)
  const name = connection.value.name
  const confirmation = 'DB ' + db
  const text = tr('此操作将删除该数据库中的所有键。输入 ', 'This deletes all keys in the selected database. Type ') + confirmation
  const result = await ask({ title: tr('清空数据库', 'Flush database'), text: name + '\n' + text, input: true, danger: true })
  if (result === null) return
  if (result.trim() !== confirmation) return notify(tr('确认文本不匹配', 'Confirmation text did not match'), true)
  if (!await confirmDiscard(closing)) return
  try {
    await call('Flush', id, db)
    removeTabs(closing)
    if (sessions[id]?.db === db) await scan(id, true)
    notify(tr('数据库已清空', 'Database cleared'))
  } catch (error) {
    notify(error, true)
  }
}

/** Anchor footer Help above its button and other workspace menus at their trigger. */
function menu(event, kind, value) {
  const anchor = event.target.closest?.('button') || event.currentTarget.querySelector('button') || document.activeElement
  const bounds = anchor?.getBoundingClientRect()
  if (kind === 'help' && bounds) {
    context.value = { x: bounds.right, y: bounds.top, kind, anchor, placement: 'top-end' }
    return
  }
  const keyboard = !event.clientX && !event.clientY
  context.value = { x: keyboard ? bounds?.left ?? 4 : event.clientX, y: keyboard ? bounds?.bottom ?? 4 : event.clientY, kind, value, anchor }
}

/** Keep the two-panel layout usable while resizing the left pane. */
function resize(event) {
  if (!event.isPrimary || event.button !== 0) return
  const grip = event.currentTarget
  grip.setPointerCapture(event.pointerId)
  let next
  let frame = 0
  grip.onpointermove = move => {
    if (move.pointerId !== event.pointerId) return
    next = clampSidebar(move.clientX / (settings.zoom / 100))
    if (frame) return
    frame = requestAnimationFrame(() => {
      sidebarPreview.value = next
      frame = 0
    })
  }
  grip.onlostpointercapture = () => {
    cancelAnimationFrame(frame)
    if (next !== undefined) settings.sidebar = next
    sidebarPreview.value = null
    grip.onpointermove = null
    grip.onlostpointercapture = null
  }
}

function clampSidebar(width) {
  return Math.round(Math.min(Math.max(width, 224), sidebarMax.value))
}

function resizeByKey(event) {
  const width = clampSidebar(settings.sidebar)
  const targets = { ArrowLeft: width - 8, ArrowRight: width + 8, Home: 224, End: sidebarMax.value }
  if (!Object.hasOwn(targets, event.key)) return
  event.preventDefault()
  settings.sidebar = clampSidebar(targets[event.key])
}

function updateViewport() {
  viewportWidth.value = innerWidth
}

/** Update theme when Windows changes color mode. */
function systemTheme(event) {
  systemDark.value = event.matches
}

/** Display the close prompt for a native title bar or keyboard close request. */
function confirmWindowClose() {
  closePrompt.value = true
}

/** Cancel the close request unless the application is handling a choice. */
function cancelWindowClose() {
  if (!closeBusy.value) closePrompt.value = false
}

/** Run the selected native close action and report failures in the workspace. */
async function finishWindowClose(toTray) {
  if (closeBusy.value || question.value) return
  if (!toTray && !await confirmDiscard(tabs.value)) return
  closeBusy.value = true
  try {
    if (toTray) await desktopCall('MinimiseToTray', tr('打开 RedisPal', 'Open RedisPal'), tr('退出 RedisPal', 'Quit RedisPal'))
    else {
      await workspace.ready
      workspace.flush()
      await Application.Quit()
    }
    closePrompt.value = false
  } catch (error) {
    notify(error, true)
  } finally {
    closeBusy.value = false
  }
}

/** Dispatch the desktop keyboard shortcuts from any active panel. */
function shortcut(event) {
  if (event.defaultPrevented || (!event.ctrlKey && !event.metaKey)) return
  if (event.target instanceof Element && (event.target.closest('input, textarea, select, [role="dialog"]') || event.target.isContentEditable)) return
  if (question.value || closePrompt.value) return
  const key = event.key.toLowerCase()
  const actions = {
    n: () => session.value && !session.value.connecting && !connection.value.readOnly ? openTool('new', true) : editConnection(),
    f: async () => { sidebarMode.value = 'keys'; await nextTick(); searchInput.value?.focus() },
    w: () => closeTab(activeId.value),
    b: () => session.value && !session.value.connecting && openTool('cli', true),
    r: () => session.value && scan(selectedId.value, true),
    m: () => Window.Minimise(),
    enter: () => Window.ToggleMaximise(),
  }
  if (actions[key]) {
    event.preventDefault()
    actions[key]()
  }
}

onMounted(async () => {
  themeQuery.addEventListener('change', systemTheme)
  window.addEventListener('keydown', shortcut)
  window.addEventListener('resize', updateViewport)
  stopCloseListener = Events.On('redispal:close-requested', confirmWindowClose)
  stopTrayQuitListener = Events.On('redispal:tray-quit-requested', () => finishWindowClose(false))
  desktopCall('ReadyForCloseRequests').then(pending => { if (pending) confirmWindowClose() }).catch(error => notify(error, true))
  try {
    const launch = await call('Startup')
    if (launch?.connection?.addr) {
      const item = normalizeConnections([{ ...launch.connection, name: launch.name, separator: launch.separator }]).connections[0]
      if (launch.save) await saveConnection(item)
      else connections.value.push({ ...item, temporary: true })
      const profile = connections.value.find(connection => connection.id === item.id)
      if (profile) await connect(profile)
    }
  } catch (error) {
    notify(error, true)
  }
})
onUnmounted(() => {
  themeQuery.removeEventListener('change', systemTheme)
  window.removeEventListener('keydown', shortcut)
  window.removeEventListener('resize', updateViewport)
  stopCloseListener?.()
  stopTrayQuitListener?.()
  clearTimeout(messageTimer)
})
</script>

<template>
  <NConfigProvider abstract :theme="palette === 'dark' ? darkTheme : null" :theme-overrides="activeTheme.naive" :locale="settings.language === 'zh' ? zhCN : enUS">
  <div class="app" :data-theme="palette" :data-scheme="settings.scheme"
    :style="{ ...activeTheme.css, '--sidebar-width': clampSidebar(sidebarPreview ?? settings.sidebar) + 'px', '--ui-scale': settings.zoom / 100, '--workspace-font': settings.font || undefined }"
    @click="context = null">
    <WorkspaceSidebar v-model:mode="sidebarMode" :connected="Boolean(session && !session.connecting)" @tool="kind => openTool(kind, kind === 'cli')">
      <template #header>
      <header class="brand"><img src="/logo.png" class="app-logo" alt=""><div><strong>RedisPal</strong></div>
        <NButton size="small" quaternary class="flat icon" :title="tr('设置', 'Settings')" :aria-label="tr('设置', 'Settings')" @click="settingsOpen = true"><Settings :size="17" /></NButton>
      </header>
      <div class="connection-actions">
        <NButton size="medium" type="primary" class="primary add-connection" :aria-label="tr('新建连接', 'New connection')"
          :title="tr('新建连接', 'New connection')" @click="editConnection()"><Plus :size="17" /><span class="add-connection-label">{{ tr('新建连接', 'New connection') }}</span></NButton>
        <NButton size="small" class="icon" :title="tr('连接管理', 'Manage connections')" :aria-label="tr('连接管理', 'Manage connections')" aria-haspopup="menu" :aria-expanded="context?.kind === 'workspace'" @click.stop="menu($event, 'workspace')"><Ellipsis :size="18" /></NButton>
      </div>
      </template>
      <template #connections>
      <section class="connections">
        <div class="section-title"><h2>{{ tr('连接', 'Connections') }}</h2>
          <NButton size="small" quaternary class="flat icon" :title="tr('搜索连接', 'Search connections')" @click="searchingConnections = !searchingConnections; connectionFilter = ''"><Search :size="15" /></NButton>
        </div>
        <NInput v-if="searchingConnections" v-model:value="connectionFilter" size="small" class="connection-filter" :placeholder="tr('搜索连接', 'Search connections')" />
        <div v-if="!connections.length" class="empty-side">{{ tr('暂无连接', 'No saved connections') }}</div>
        <div v-for="group in visibleGroups" :key="group.id || 'root'" class="connection-group"
          :class="{ 'drop-target': dropGroup === group.id }" @dragover="overConnectionGroup($event, group.id)"
          @dragleave="leaveConnectionGroup($event, group.id)" @drop="dropConnection($event, group.id)">
          <div v-if="group.id" class="group-row" @contextmenu.prevent.stop="menu($event, 'group', group)">
            <NButton size="small" quaternary class="flat group-name" :aria-expanded="!collapsedGroups.has(group.id) || Boolean(connectionFilter)"
              @click="collapsedGroups.has(group.id) ? collapsedGroups.delete(group.id) : collapsedGroups.add(group.id)">
              <ChevronRight v-if="collapsedGroups.has(group.id) && !connectionFilter" :size="13" /><ChevronDown v-else :size="13" />
              <Folder :size="15" /><span>{{ group.name }}</span>
            </NButton>
            <NButton size="small" quaternary class="flat icon row-menu" :title="tr('分组操作', 'Group actions')" aria-haspopup="menu" :aria-expanded="context?.kind === 'group' && context.value.id === group.id" @click.stop="menu($event, 'group', group)"><Ellipsis :size="15" /></NButton>
          </div>
          <h3 v-else-if="groups.length" class="ungrouped-heading">{{ group.name }}</h3>
          <div v-if="group.connections.length && (!collapsedGroups.has(group.id) || connectionFilter)" :class="{ 'group-children': group.id }">
            <template v-for="item in group.connections" :key="item.id">
            <div class="connection-row" :class="{ current: item.id === selectedId, dragging: draggedConnection?.id === item.id }"
              draggable="true" @dragstart="startConnectionDrag($event, item)" @dragend="endConnectionDrag" @contextmenu.prevent.stop="menu($event, 'connection', item)">
              <NButton size="small" quaternary class="flat connection-name" :title="item.addr" @click="connect(item)"
                :aria-description="sessions[item.id]?.connecting ? tr('正在连接', 'Connecting') : sessions[item.id] ? tr('已连接', 'Connected') : connectionErrors[item.id] ? tr('连接失败', 'Connection failed') : tr('未连接', 'Disconnected')">
                <Server :size="16" :style="{ color: item.color || undefined }" aria-hidden="true" /><span>{{ item.name }}</span>
                <span v-if="sessions[item.id]?.connecting" class="dot pending" aria-hidden="true"></span>
                <CircleCheck v-else-if="sessions[item.id]" class="connection-check" :size="14" aria-hidden="true" />
              </NButton>
              <NButton size="small" quaternary class="flat icon row-menu" :aria-label="tr('连接操作', 'Connection actions')" aria-haspopup="menu" :aria-expanded="context?.kind === 'connection' && context.value.id === item.id" @click.stop="menu($event, 'connection', item)"><Ellipsis :size="16" /></NButton>
            </div>
            <div v-if="sessions[item.id]?.connecting" role="status" class="connection-state">{{ tr('正在连接…', 'Connecting…') }}</div>
            <div v-else-if="connectionErrors[item.id]" class="connection-state">
              <span role="alert">{{ connectionErrors[item.id] }}</span>
              <NButton size="small" @click="connect(item)">{{ tr('重试', 'Retry') }}</NButton>
            </div>
            </template>
          </div>
        </div>
      </section>
      </template>
      <template #database>
        <div class="db-bar">
          <div class="db-select"><Database :size="16" /><select :value="session.db" :aria-label="tr('数据库', 'Database')" @change="selectDatabase(Number($event.target.value))">
            <option v-for="db in session.info.databases" :key="db" :value="db">DB {{ db }}{{ connection.dbNames?.[db] ? ' · ' + connection.dbNames[db] : '' }}</option>
          </select></div>
          <NButton size="small" class="icon db-shortcut" :title="tr('服务器状态', 'Server status')" @click="openTool('server')"><Activity :size="16" /></NButton>
          <NButton size="small" class="icon db-shortcut" :title="tr('打开命令行', 'Open CLI')" @click="openTool('cli', true)"><Terminal :size="17" /></NButton>
          <NButton size="small" class="icon" :aria-label="tr('数据库操作', 'Database actions')" aria-haspopup="menu" :aria-expanded="context?.kind === 'database'" @click.stop="menu($event, 'database')"><Ellipsis :size="17" /></NButton>
        </div>
      </template>
      <template #keys>
        <form class="search-bar" @submit.prevent="search">
          <div class="search-field"><Search :size="15" /><input ref="searchInput" v-model="session.query" list="key-search-history"
            :placeholder="tr('搜索 Key', 'Search keys')" :aria-label="tr('搜索 Key', 'Search keys')" spellcheck="false">
            <datalist id="key-search-history"><option v-for="item in session.history" :key="item" :value="item"></option></datalist>
            <NButton size="small" quaternary class="flat exact" :class="{ toggled: session.exact }" :aria-pressed="session.exact" :title="tr('精确匹配', 'Exact match')"
              @click="session.exact = !session.exact; search()">=</NButton>
          </div>
          <NButton size="small" attr-type="submit" class="icon" :title="tr('搜索', 'Search')"><Search :size="15" /></NButton>
        </form>
        <div class="keys-toolbar">
          <span>{{ session.keys.length.toLocaleString() }} {{ tr('个键', 'keys') }}</span>
          <NButton size="small" quaternary class="flat icon" :title="tr('刷新键列表', 'Refresh keys')" @click="scan(selectedId, true)"><RefreshCw :size="15" :class="{ spin: session.loading }" /></NButton>
          <NButton size="small" quaternary class="flat icon" :title="tr('切换树形 / 列表', 'Toggle tree/list')" :aria-pressed="session.tree" @click="toggleTree"><Network v-if="session.tree" :size="15" /><List v-else :size="16" /></NButton>
          <NButton size="small" quaternary class="flat icon" :title="tr('多选', 'Multi-select')" :aria-pressed="session.multi" @click="session.multi = !session.multi; session.selected.clear()"><ListChecks :size="16" /></NButton>
          <NButton size="small" quaternary class="flat icon" :title="tr('新建 Key', 'New key')" :aria-label="tr('新建 Key', 'New key')" :disabled="connection.readOnly" @click="openTool('new', true)"><Plus :size="17" /></NButton>
        </div>
        <div v-if="session.multi" class="batch-bar">
          <NButton size="small" quaternary class="flat" @click="session.selected.size ? session.selected.clear() : session.keys.forEach(key => session.selected.add(identity(key)))">
            {{ session.selected.size ? tr('取消全选', 'Clear selection') : tr('全选已加载', 'Select loaded keys') }}
          </NButton>
          <span>{{ session.selected.size }}</span>
          <NButton size="small" quaternary class="icon flat" :aria-label="tr('批量操作', 'Batch actions')" aria-haspopup="menu"
            :aria-expanded="context?.kind === 'batch'" :disabled="!session.selected.size || connection.readOnly || batchBusy"
            @click.stop="menu($event, 'batch')"><Ellipsis :size="16" /></NButton>
          <NButton size="small" quaternary class="icon flat" :title="tr('导出键', 'Export keys')" :disabled="!session.selected.size" @click="exportKeys"><Download :size="15" /></NButton>
          <NButton size="small" quaternary type="error" class="icon flat danger" :title="tr('批量删除键', 'Delete selected keys')" :disabled="!session.selected.size || connection.readOnly || batchBusy" @click="deleteKeys"><Trash2 :size="15" /></NButton>
        </div>
        <div class="key-scroll">
          <KeyTree :nodes="session.keyIndex?.nodes" :keys="session.keyIndex ? undefined : session.keys"
            :key-count="session.keys.length" :expanded="session.expanded" :selected="session.selected"
            :active="active.kind === 'key' && active.connection === selectedId && active.db === session.db ? identity(active.key) : ''"
            :multi="session.multi" @open="openKey" @toggle="toggleFolder" @check="checkKey" />
          <div v-if="!session.keys.length && !session.loading && !hasMoreKeys" class="empty-side">{{ tr('没有匹配的键', 'No matching keys') }}</div>
        </div>
        <div v-if="hasMoreKeys || session.loading || keyMemoryWarning" class="paging">
          <p v-if="keyMemoryWarning" class="key-memory-warning" role="status">{{ tr(
            '加载超过 ' + keyLoadThreshold + ' 个键会增加内存占用，可能导致界面卡顿。',
            'Loading more than ' + keyLoadThreshold + ' keys increases memory usage and may slow the interface.',
          ) }}</p>
          <template v-if="session.loading">
            <NButton size="small" disabled>{{ tr('正在扫描…', 'Scanning…') }}</NButton>
            <NButton size="small" @click="stopScan">{{ tr('停止加载', 'Stop loading') }}</NButton>
          </template>
          <template v-else-if="hasMoreKeys">
            <NButton size="small" @click="scan(selectedId)">{{ tr('加载更多', 'Load more') }}</NButton>
            <NButton v-if="!keyMemoryWarning" size="small" :title="tr('先加载至 ' + keyLoadThreshold + ' 个键，之后可继续分批加载', 'Load up to ' + keyLoadThreshold + ' keys first, then continue in batches')" @click="scan(selectedId, false, true)">{{ tr('全部加载', 'Load all') }}</NButton>
          </template>
        </div>
      </template>
      <template #footer>
      <footer class="sidebar-footer">
        <span role="status" aria-atomic="true">
          <template v-if="session && !session.connecting"><i class="dot" aria-hidden="true"></i>{{ tr('已连接', 'Connected') }} · {{ session.latency }} ms</template>
          <template v-else-if="session?.connecting">{{ tr('正在连接…', 'Connecting…') }}</template>
          <template v-else-if="connectionErrors[selectedId]">{{ tr('连接失败', 'Connection failed') }}</template>
          <template v-else>{{ tr('未连接', 'Disconnected') }}</template>
        </span>
        <NButton size="small" quaternary class="flat" aria-haspopup="menu" :aria-expanded="context?.kind === 'help'"
          :aria-description="updatePending ? updateTitle : undefined" @click.stop="context?.kind === 'help' ? context = null : menu($event, 'help')">
          <CircleHelp :size="16" aria-hidden="true" />{{ tr('帮助', 'Help') }}<span v-if="updatePending" class="help-update-dot" aria-hidden="true"></span>
        </NButton>
      </footer>
      </template>
    </WorkspaceSidebar>
    <div class="resize-grip" role="separator" aria-orientation="vertical" aria-controls="workspace-sidebar" tabindex="0"
      :aria-label="tr('调整侧栏宽度', 'Resize sidebar')" :aria-valuemin="224" :aria-valuemax="sidebarMax" :aria-valuenow="clampSidebar(sidebarPreview ?? settings.sidebar)"
      @pointerdown.prevent="resize" @keydown="resizeByKey"></div>
    <main class="workbench">
      <WorkspaceTabs :tabs="tabs" :active-id="activeId" :focus-tab-id="focusTabId" :names="tabNames"
        @activate="activateTab" @close="closeTab" @menu="(event, tab) => menu(event, 'tab', tab)"
        @focus-request-complete="clearTabFocus" />
      <section v-show="active.kind === 'home'" id="workspace-panel-0" class="home" role="tabpanel" aria-labelledby="workspace-tab-0">
        <div class="home-content">
          <div class="home-intro">
            <img src="/logo.png" alt="" class="app-logo home-logo">
            <div>
              <h1>RedisPal</h1>
              <p>{{ tr('打开已有连接，或添加一个 Redis 服务器。', 'Open a saved connection or add a Redis server.') }}</p>
            </div>
          </div>
          <div class="home-actions">
            <NButton type="primary" size="small" class="primary" @click="editConnection()"><Plus :size="16" />{{ tr('新建连接', 'New connection') }}</NButton>
            <NButton size="small" @click="fileInput.click()"><Upload :size="15" />{{ tr('导入连接', 'Import connections') }}</NButton>
          </div>
          <section v-if="recentConnections.length" class="home-section">
            <h2>{{ tr('最近使用的连接', 'Recent connections') }}</h2>
            <NButton v-for="item in recentConnections" :key="item.id" size="small" quaternary class="flat recent-connection"
              :aria-label="tr('打开连接', 'Open connection') + ' · ' + item.name" @click="connect(item)">
              <Server :size="15" aria-hidden="true" /><span>{{ item.name }}</span><small>{{ item.addr }}</small>
            </NButton>
          </section>
          <section v-if="session && !session.connecting" class="home-section">
            <h2>{{ tr('常用工具', 'Common tools') }}</h2>
            <div class="home-actions">
              <NButton size="small" @click="openTool('server')">{{ tr('服务器概览', 'Server overview') }}</NButton>
              <NButton size="small" @click="openTool('cli', true)">Redis CLI</NButton>
            </div>
          </section>
        </div>
      </section>
      <template v-for="(tab, index) in tabs" :key="tab.id">
        <section v-if="tab.connection && sessions[tab.connection] && !sessions[tab.connection].connecting" v-show="activeId === tab.id"
          :id="`workspace-panel-${index}`" class="tab-panel" role="tabpanel" :aria-labelledby="`workspace-tab-${index}`" :inert="sessions[tab.connection].closing || undefined">
          <ServerPanel v-if="tab.kind === 'server'" :visible="activeId === tab.id" :connection="connections.find(item => item.id === tab.connection)" :db="sessions[tab.connection].db" :info="sessions[tab.connection].info"
            @info="info => { if (sessions[tab.connection]) sessions[tab.connection].info = info }" />
          <KeyPanel v-else-if="tab.kind === 'key' || tab.kind === 'new'" :tab="tab" :connection="connections.find(item => item.id === tab.connection)" :visible="activeId === tab.id"
            @dirty="tab.dirty = $event" @change="key => keyChanged(tab, key)" @refresh-list="scan(tab.connection, true)" @open-key="key => openTab({ kind: 'key', connection: tab.connection, db: tab.db, key })" />
          <CliPanel v-else-if="tab.kind === 'cli'" :tab="tab" :visible="activeId === tab.id" :connection="connections.find(item => item.id === tab.connection)" />
          <PubSubPanel v-else-if="tab.kind === 'pubsub'" :tab="tab" :connection="connections.find(item => item.id === tab.connection)" />
          <SearchPanel v-else-if="tab.kind === 'search'" :tab="tab" :connection="connections.find(item => item.id === tab.connection)"
            @open-key="key => openTab({ kind: 'key', connection: tab.connection, db: tab.db, key })" />
          <ProfilerPanel v-else-if="tab.kind === 'profiler'" :tab="tab" :connection="connections.find(item => item.id === tab.connection)" />
          <ToolsPanel v-else :tab="tab" :connection="connections.find(item => item.id === tab.connection)" :visible="activeId === tab.id" />
        </section>
      </template>
    </main>
    <div id="overlay-host"></div>
    <input ref="fileInput" type="file" hidden accept=".json,application/json" @change="importConnections">
    <input ref="backupInput" type="file" hidden accept=".json,.csv" @change="importKeys">

    <WorkspaceMenu v-if="context" :context="context" :label="context.kind === 'help' ? tr('帮助', 'Help') : tr('工作区操作', 'Workspace actions')" @close="context = null">
      <template v-if="context.kind === 'help'">
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" @click="openHelp('guide')"><BookOpen :size="15" aria-hidden="true" />{{ tr('使用帮助', 'User guide') }}</NButton>
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" @click="context = null; shortcutsOpen = true"><Keyboard :size="15" aria-hidden="true" />{{ tr('快捷键', 'Keyboard shortcuts') }}</NButton>
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" @click="openHelp('updates')"><RefreshCw :size="15" aria-hidden="true" />{{ tr('检查更新', 'Check for updates') }}</NButton>
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" @click="openHelp('about')"><Info :size="15" aria-hidden="true" />{{ tr('关于 RedisPal', 'About RedisPal') }}</NButton>
      </template>
      <template v-else-if="context.kind === 'workspace'">
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" @click="editGroup()"><FolderPlus :size="16" />{{ tr('新建分组', 'New group') }}</NButton>
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" @click="context = null; fileInput.click()"><Upload :size="15" />{{ tr('导入连接', 'Import connections') }}</NButton>
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" @click="context = null; exportConnections()"><Download :size="15" />{{ tr('导出连接', 'Export connections') }}</NButton>
      </template>
      <template v-else-if="context.kind === 'connection'">
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" @click="editConnection(context.value)">{{ tr('编辑连接', 'Edit connection') }}</NButton>
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" @click="editConnection(context.value, true)">{{ tr('克隆连接', 'Clone connection') }}</NButton>
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" @click="moveConnection(context.value, -1)">{{ tr('上移', 'Move up') }}</NButton>
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" @click="moveConnection(context.value, 1)">{{ tr('下移', 'Move down') }}</NButton>
        <NButton size="small" role="menuitem" tabindex="-1" quaternary v-if="sessions[context.value.id]" class="flat" :disabled="sessions[context.value.id].connecting" @click="disconnect(context.value.id)">{{ tr('断开连接', 'Disconnect') }}</NButton>
        <NButton size="small" role="menuitem" tabindex="-1" quaternary type="error" class="flat danger" @click="removeConnection(context.value)">{{ tr('删除连接', 'Delete connection') }}</NButton>
      </template>
      <template v-else-if="context.kind === 'group'">
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" @click="editGroup(context.value)">{{ tr('重命名分组', 'Rename group') }}</NButton>
        <NButton size="small" role="menuitem" tabindex="-1" quaternary type="error" class="flat danger" @click="removeGroup(context.value)">{{ tr('删除分组', 'Delete group') }}</NButton>
      </template>
      <template v-else-if="context.kind === 'database'">
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" @click="openTool('server')"><Activity :size="15" />{{ tr('服务器状态', 'Server status') }}</NButton>
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" @click="openTool('cli', true)"><Terminal :size="15" />{{ tr('打开命令行', 'Open CLI') }}</NButton>
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" @click="context = null; nameDatabase()">{{ tr('命名数据库', 'Name database') }}</NButton>
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" @click="context = null; session.sorting = !session.sorting; scan(selectedId, true)">{{ session.sorting ? tr('按扫描顺序', 'Order by scan') : tr('按名称排序', 'Sort by name') }}</NButton>
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" @click="context = null; exportKeys()">{{ tr('导出键', 'Export keys') }}</NButton>
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" :disabled="connection.readOnly" @click="context = null; backupInput.click()">{{ tr('导入键', 'Import keys') }}</NButton>
        <NButton size="small" role="menuitem" tabindex="-1" quaternary type="error" class="flat danger" :disabled="connection.readOnly" @click="flushDatabase">{{ tr('清空数据库', 'Flush database') }}</NButton>
      </template>
      <template v-else-if="context.kind === 'batch'">
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" @click="batchOperation('ttl')">{{ tr('设置 TTL', 'Set TTL') }}</NButton>
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" :disabled="!(session?.info?.databases.length > 1)" @click="batchOperation('copy')">{{ tr('复制到其他数据库', 'Copy to another database') }}</NButton>
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" :disabled="!(session?.info?.databases.length > 1)" @click="batchOperation('move')">{{ tr('移动到其他数据库', 'Move to another database') }}</NButton>
      </template>
      <template v-else-if="context.kind === 'tab'">
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" :disabled="context.value.kind === 'home'" @click="closeTab(context.value.id)">{{ tr('关闭标签', 'Close tab') }}</NButton>
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" @click="closeTabs(tabs.filter(tab => tab.id !== context.value.id).map(tab => tab.id))">{{ tr('关闭其他标签', 'Close other tabs') }}</NButton>
        <NButton size="small" role="menuitem" tabindex="-1" quaternary class="flat" @click="closeTabs(tabs.map(tab => tab.id))">{{ tr('关闭全部标签', 'Close all tabs') }}</NButton>
      </template>
    </WorkspaceMenu>

    <ConnectionDialog v-if="connectionDialog" :initial="connectionDialog.initial" :editing="connectionDialog.editing" :groups="groups" :saving="savingConnection" @save="saveConnection" @close="connectionDialog = null" />
    <SettingsDialog v-if="settingsOpen" :settings="settings" :palette="palette" :key-page-sizes="KEY_PAGE_SIZES" @close="settingsOpen = false" />
    <HelpDialog v-if="helpSection" :section="helpSection" :release="releaseConfig" :available-update="availableUpdate"
      :update-feedback="updateFeedback" :update-title="updateTitle" :update-action="updateAction" :checking="checkingUpdates" :updating="updating"
      @check="checkForUpdate(true)" @apply-update="openUpdate" @dismiss-update="dismissUpdate"
      @defer-restart="deferredRestart = true; helpSection = null" @close="helpSection = null" />
    <ShortcutsDialog v-if="shortcutsOpen" @close="shortcutsOpen = false" />
    <WorkspaceDialog v-if="question" :title-id="'question-title-' + question.id" :description-id="question.text ? 'question-description-' + question.id : undefined" @close="answer(false)">
      <template #default="{ requestClose, titleId, descriptionId }">
        <form class="modal small-modal" role="dialog" aria-modal="true" :aria-labelledby="titleId" :aria-describedby="descriptionId" @submit.prevent="answer(true)">
          <header class="modal-header"><h2 :id="titleId">{{ question.title }}</h2></header>
          <div class="modal-body">
            <p v-if="question.text" :id="descriptionId">{{ question.text }}</p>
            <NInput v-if="question.input" v-model:value="question.value" :input-props="{ 'aria-label': question.title, autofocus: true }" />
            <label v-if="question.checkbox" class="check-label"><input v-model="question.checked" type="checkbox"> {{ question.checkbox }}</label>
          </div>
          <footer class="modal-footer end"><NButton size="small" @click="requestClose">{{ tr('取消', 'Cancel') }}</NButton>
            <NButton :type="question.danger ? 'error' : 'primary'" attr-type="submit">{{ question.confirmLabel || tr('确认', 'Confirm') }}</NButton></footer>
        </form>
      </template>
    </WorkspaceDialog>
    <WorkspaceDialog v-if="closePrompt && !question" title-id="close-window-title" description-id="close-window-description" :busy="closeBusy" @close="cancelWindowClose">
      <template #default="{ requestClose, closeDisabled }">
        <section class="modal small-modal" role="dialog" aria-modal="true" aria-labelledby="close-window-title" aria-describedby="close-window-description">
          <header class="modal-header"><h2 id="close-window-title">{{ tr('关闭 RedisPal', 'Close RedisPal') }}</h2></header>
          <div class="modal-body"><p id="close-window-description">{{ tr('退出程序，或放到系统托盘并保留当前连接。', 'Quit the app or keep your connections open in the system tray.') }}</p></div>
          <footer class="modal-footer end">
            <NButton size="small" :disabled="closeDisabled" @click="requestClose">{{ tr('取消', 'Cancel') }}</NButton>
            <NButton size="small" :disabled="closeBusy" @click="finishWindowClose(false)">{{ tr('退出程序', 'Quit the app') }}</NButton>
            <NButton size="small" type="primary" :disabled="closeBusy" @click="finishWindowClose(true)">{{ tr('最小化到托盘', 'Minimise to tray') }}</NButton>
          </footer>
        </section>
      </template>
    </WorkspaceDialog>
    <div v-if="backupJob" class="toast" role="status">
      <span>{{ backupJob.stopped ? tr('正在完成当前批次…', 'Finishing the current batch…') : tr('正在导入键', 'Importing keys') }} · {{ backupJob.processed }} / {{ backupJob.total }}</span>
      <NButton size="small" :disabled="backupJob.stopped" @click="backupJob.stopped = true">{{ tr('停止导入', 'Stop import') }}</NButton>
    </div>
    <div v-else-if="message" class="toast" :class="{ error: message.error }" role="status">
      <span>{{ message.text }}</span>
      <NButton size="small" quaternary class="flat icon" :aria-label="tr('关闭提示', 'Dismiss notification')" @click="message = null"><X :size="16" /></NButton>
    </div>
  </div>
  </NConfigProvider>
</template>
