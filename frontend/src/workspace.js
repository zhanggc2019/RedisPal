export const WORKSPACE_VERSION = 2

// endpoint accepts legacy split hosts, including unbracketed IPv6.
export function endpoint(host, port) {
  const address = String(host ?? '').trim()
  if (!address) return ''
  return (address.includes(':') && !address.startsWith('[') ? '[' + address + ']' : address) + ':' + port
}

// normalizeConnections accepts an Electron export or a Wails connection bundle.
export function normalizeConnections(bundle) {
  const entries = Array.isArray(bundle) ? bundle : bundle?.connections
  if (!Array.isArray(entries)) throw new Error('连接文件缺少 connections 列表 / invalid connection bundle')
  const groups = (Array.isArray(bundle?.groups) ? bundle.groups : []).filter(group => group?.id && group?.name)
  const groupIDs = new Set(groups.map(group => group.id))
  const used = new Set()
  const connections = entries.map(item => {
    const addr = item.addr || endpoint(item.host, item.port || 6379)
    if (typeof addr !== 'string' || !addr) throw new Error('连接缺少地址 / Redis address is required')
    const sentinel = item.sentinelOptions?.masterName ? item.sentinelOptions : null
    const ssh = item.sshOptions?.host ? item.sshOptions : null
    const tls = item.sslOptions
    let id = String(item.id || item.key || crypto.randomUUID())
    if (used.has(id)) id = crypto.randomUUID()
    used.add(id)
    return {
      id, name: item.name || addr, addr, username: item.username || '',
      password: item.password ?? (sentinel ? sentinel.nodePassword || '' : item.auth || ''),
      mode: item.mode || (item.cluster ? 'cluster' : sentinel ? 'sentinel' : 'standalone'),
      sentinelMaster: item.sentinelMaster ?? sentinel?.masterName ?? '',
      sentinelUsername: item.sentinelUsername || '',
      sentinelPassword: item.sentinelPassword ?? (sentinel ? item.auth || '' : ''),
      separator: item.separator ?? ':', readOnly: item.readOnly ?? Boolean(item.connectionReadOnly),
      tls: item.tls ?? Boolean(tls), tlsCA: item.tlsCA ?? tls?.ca ?? '',
      tlsCert: item.tlsCert ?? tls?.cert ?? '', tlsKey: item.tlsKey ?? tls?.key ?? '',
      tlsServerName: item.tlsServerName ?? tls?.servername ?? '',
      ssh: item.ssh ?? Boolean(ssh), sshAddr: item.sshAddr ?? endpoint(ssh?.host, ssh?.port || 22),
      sshUsername: item.sshUsername ?? ssh?.username ?? '', sshPassword: item.sshPassword ?? ssh?.password ?? '',
      sshKey: item.sshKey ?? ssh?.privatekey ?? '', sshPassphrase: item.sshPassphrase ?? ssh?.passphrase ?? '',
      sshKnownHosts: item.sshKnownHosts || '', sshTimeout: Number(item.sshTimeout ?? ssh?.timeout ?? 10) || 10,
      color: item.color || '', groupId: groupIDs.has(item.groupId) ? item.groupId : '',
      dbNames: item.dbNames && typeof item.dbNames === 'object' ? item.dbNames : {},
      lastDb: Number.isSafeInteger(item.lastDb) ? item.lastDb : 0,
      searchHistory: Array.isArray(item.searchHistory) ? item.searchHistory.filter(value => typeof value === 'string').slice(0, 30) : [],
    }
  })
  return { connections, groups }
}

const secretFields = ['password', 'sentinelPassword', 'sshPassword', 'sshPassphrase', 'sshKey', 'tlsKey']

/** Drop both plaintext credentials and the device-specific reference. */
export function withoutProfileSecrets(profile) {
  const publicProfile = { ...profile }
  delete publicProfile.secretRef
  for (const key of secretFields) delete publicProfile[key]
  return publicProfile
}

/** Identify old profiles whose plaintext credentials still need to be protected. */
export function hasProfileSecrets(profile) {
  return secretFields.some(key => typeof profile[key] === 'string' && profile[key] !== '')
}

/** Protect a fully specified connection draft and return its public profile and new reference. */
export async function profileForStorage(profile, protect) {
  const publicProfile = withoutProfileSecrets(profile)
  const secrets = Object.fromEntries(secretFields.filter(key => profile[key]).map(key => [key, profile[key]]))
  const ref = Object.keys(secrets).length ? await protect(secrets) : ''
  if (ref) publicProfile.secretRef = ref
  return [publicProfile, ref]
}

/** Protect legacy profiles before publishing any references, rolling back incomplete migrations. */
export async function migrateProfiles(profiles, protect, remove, commit) {
  const migrated = []
  const created = []
  try {
    for (const profile of profiles) {
      if (profile.temporary || !hasProfileSecrets(profile)) {
        migrated.push(profile)
        continue
      }
      const [safe, ref] = await profileForStorage(profile, protect)
      migrated.push(safe)
      if (ref) created.push(ref)
    }
    commit?.(migrated)
    return migrated
  } catch (error) {
    await Promise.allSettled(created.map(remove))
    throw error
  }
}

/** Read version 1 or 2 without rewriting data that could not be parsed or belongs to a newer build. */
export function loadWorkspace(storage, key) {
  try {
    const raw = storage.getItem(key)
    if (raw === null) return { workspace: {} }
    const workspace = JSON.parse(raw)
    if (!workspace || Array.isArray(workspace) || typeof workspace !== 'object') throw new Error('Invalid workspace')
    if (workspace.version !== undefined && workspace.version !== 1 && workspace.version !== WORKSPACE_VERSION) {
      throw new Error('Unsupported workspace version')
    }
    for (const list of [workspace.connections, workspace.groups]) {
      if (list !== undefined && (!Array.isArray(list) || list.some(item => !item || typeof item !== 'object' || Array.isArray(item)))) {
        throw new Error('Invalid workspace list')
      }
    }
    const settings = workspace.settings
    if (settings !== undefined && (!settings || typeof settings !== 'object' || Array.isArray(settings))) {
      throw new Error('Invalid workspace settings')
    }
    return { workspace }
  } catch (error) {
    return { workspace: {}, error }
  }
}

/** Write a versioned snapshot containing public profiles and protected references only. */
export function saveWorkspace(storage, key, profiles, groups, settings, loaded = loadWorkspace(storage, key)) {
  if (loaded.error) throw loaded.error
  const connections = profiles.filter(profile => !profile.temporary).map(profile => {
    const safe = withoutProfileSecrets(profile)
    if (profile.secretRef) safe.secretRef = profile.secretRef
    return safe
  })
  storage.setItem(key, JSON.stringify({ version: WORKSPACE_VERSION, connections, groups, settings }))
}
