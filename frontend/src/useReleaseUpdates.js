import { computed, onMounted, onUnmounted, ref } from 'vue'
import { Browser, describeError, updateCall } from './api.js'

/** Track release checks, downloads and restarts independently of the workbench. */
export function useReleaseUpdates({ t, helpSection, beforeRestart }) {
  const releaseConfig = ref({ version: '', github: false })
  const availableUpdate = ref(null)
  const updateFeedback = ref(null)
  const checkingUpdates = ref(false)
  const updating = ref(false)
  const deferredRestart = ref(false)
  const updatePending = computed(() => Boolean(availableUpdate.value && !deferredRestart.value))
  const updateTitle = computed(() => {
    if (availableUpdate.value?.ready) return t('updates.ready')
    if (updating.value && releaseConfig.value.signed) return t('updates.downloading')
    return t('updates.available')
  })
  const updateAction = computed(() => availableUpdate.value?.ready ? t('updates.restart')
    : releaseConfig.value.signed ? t('updates.install') : t('updates.download'))
  let timer
  let reportCheck = false
  let mounted = true

  /** Report a manual request even if it joins a check already running in the background. */
  async function checkForUpdate(manual = false) {
    if (updating.value) return
    if (manual) {
      reportCheck = true
      updateFeedback.value = null
    }
    if (checkingUpdates.value) return
    checkingUpdates.value = true
    try {
      const release = await updateCall('Check')
      if (!release.version) {
        availableUpdate.value = null
        if (reportCheck) updateFeedback.value = { text: t('updates.current') }
      } else if (reportCheck || release.ready || release.version !== localStorage.getItem('ardm-dismissed-update')) {
        availableUpdate.value = release
        updateFeedback.value = null
        if (reportCheck) deferredRestart.value = false
      }
    } catch (error) {
      if (reportCheck) updateFeedback.value = { text: t('updates.checkError') + ' · ' + describeError(error), error: true }
    } finally {
      reportCheck = false
      checkingUpdates.value = false
    }
  }

  /** Ignore this release in background checks until a new version is offered. */
  function dismissUpdate() {
    if (!availableUpdate.value) return
    localStorage.setItem('ardm-dismissed-update', availableUpdate.value.version)
    availableUpdate.value = null
    updateFeedback.value = null
  }

  /** Apply the offered action, preserving confirmation before a restart. */
  async function openUpdate() {
    const release = availableUpdate.value
    if (!release || checkingUpdates.value || updating.value) return
    updateFeedback.value = null
    updating.value = true
    try {
      if (release.ready) {
        if (await beforeRestart()) await updateCall('RestartUpdate')
      } else if (releaseConfig.value.signed) {
        await updateCall('PrepareUpdate', release.version)
        availableUpdate.value = { ...release, ready: true }
      } else await Browser.OpenURL(release.url)
    } catch (error) {
      updateFeedback.value = { text: t('updates.applyError') + ' · ' + describeError(error), error: true }
    } finally {
      updating.value = false
    }
  }

  /** Read offline build information before starting the optional release poll. */
  async function start() {
    releaseConfig.value = await updateCall('Configuration')
    if (!mounted || (!releaseConfig.value.github && !releaseConfig.value.signed)) return
    void checkForUpdate(helpSection.value === 'updates')
    timer = setInterval(checkForUpdate, 6 * 60 * 60 * 1000)
  }

  onMounted(() => { start().catch(() => {}) })
  onUnmounted(() => {
    mounted = false
    clearInterval(timer)
  })
  return { releaseConfig, availableUpdate, updateFeedback, checkingUpdates, updating, deferredRestart, updatePending, updateTitle, updateAction, checkForUpdate, dismissUpdate, openUpdate }
}
