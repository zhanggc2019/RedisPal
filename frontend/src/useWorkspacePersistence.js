import { onBeforeUnmount, onMounted, watch } from 'vue'
import { WORKSPACE_STORAGE_KEY } from './config.js'
import { hasProfileSecrets, migrateProfiles, saveWorkspace, withoutProfileSecrets, WORKSPACE_VERSION } from './workspace.js'

/** Migrate plaintext before enabling writes and debounce routine workspace changes. */
export function useWorkspacePersistence({ loaded, connections, groups, settings, protect, remove, onError }) {
  let available = false
  let failure
  let timer

  /** Commit before replacing reactive state so failed writes leave the old profile usable. */
  function commit(profiles = connections.value, nextGroups = groups.value) {
    if (failure) throw failure
    saveWorkspace(localStorage, WORKSPACE_STORAGE_KEY, profiles, nextGroups, settings, loaded)
    clearTimeout(timer)
    timer = undefined
  }

  const ready = Promise.resolve().then(async () => {
    if (loaded.error) throw loaded.error
    const legacy = connections.value.filter(profile => !profile.temporary && hasProfileSecrets(profile))
    if (legacy.length) {
      await migrateProfiles(legacy, protect, remove, migrated => {
        const byId = new Map(migrated.map(profile => [profile.id, profile]))
        const profiles = connections.value.map(profile => {
          const protectedProfile = byId.get(profile.id)
          return protectedProfile ? { ...withoutProfileSecrets(profile), secretRef: protectedProfile.secretRef } : profile
        })
        commit(profiles)
        connections.value = profiles
      })
    } else if (loaded.workspace.version !== WORKSPACE_VERSION && Object.keys(loaded.workspace).length) {
      commit()
    }
    available = true
  }).catch(error => {
    failure = error
    onError(error)
  })

  /** Flush pending settings before exiting or applying a desktop update. */
  function flush() {
    if (!available || timer === undefined) return
    try { commit() } catch (error) { onError(error) }
  }

  watch([connections, groups, settings], () => {
    if (!available) return
    clearTimeout(timer)
    timer = setTimeout(flush, 350)
  }, { deep: true })
  onMounted(() => window.addEventListener('pagehide', flush))
  onBeforeUnmount(() => {
    window.removeEventListener('pagehide', flush)
    clearTimeout(timer)
    flush()
  })
  return { ready, commit, flush }
}
