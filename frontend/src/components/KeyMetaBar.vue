<script setup>
import { computed, inject, onUnmounted, ref, watch } from 'vue'
import { Clock3 } from '@lucide/vue'
import { typeName } from '../keydata.js'

const props = defineProps({ snapshot: Object, visible: Boolean, writable: Boolean, canWrite: Boolean })
const ttl = defineModel('ttl')
const emit = defineEmits(['save-ttl', 'copy'])
const tr = inject('tr')
const now = ref(Date.now())
const remaining = computed(() => props.snapshot.expiresAt == null ? null : Math.max(0, Math.ceil((props.snapshot.expiresAt - now.value) / 1000)))
let timer

/** Run the countdown only for a visible key with an expiry. */
watch([() => props.snapshot.expiresAt, () => props.visible], ([expiresAt, visible]) => {
  clearInterval(timer)
  now.value = Date.now()
  if (visible && expiresAt > now.value) {
    timer = setInterval(() => {
      now.value = Date.now()
      if (now.value >= expiresAt) clearInterval(timer)
    }, 1000)
  }
}, { immediate: true })
onUnmounted(() => clearInterval(timer))
</script>

<template>
  <div class="key-metadata">
    <time class="muted" :datetime="snapshot.updated.toISOString()">{{ tr('最后成功读取', 'Last successful read') }} {{ snapshot.updated.toLocaleTimeString() }}</time>
    <template v-if="snapshot.type !== 'none'">
      <span class="type-pill" :data-type="snapshot.type">{{ typeName(snapshot.type) }}</span>
      <span v-if="snapshot.memory !== null" class="muted">{{ snapshot.memory.toLocaleString() }} B</span>
      <span v-if="snapshot.count !== null" class="muted">{{ snapshot.count.toLocaleString() }} {{ tr('条', 'entries') }}</span>
      <span v-if="remaining !== null" class="muted" :class="{ 'expiry-elapsed': remaining === 0 }">
        {{ remaining ? tr('预计剩余', 'Estimated TTL') + ' ' + remaining + ' s' : tr('预计已过期，请刷新确认', 'Expected to have expired. Refresh to verify.') }}
      </span>
      <span class="spacer"></span>
      <label class="ttl-field"><Clock3 :size="15" aria-hidden="true" />TTL <input v-model.number="ttl" type="number" min="-1" aria-label="TTL" :readonly="!writable" @keydown.enter.prevent="emit('save-ttl')"></label>
      <NButton size="small" :disabled="!canWrite" @click="emit('save-ttl')">{{ tr('更新 TTL', 'Update TTL') }}</NButton>
      <NButton size="small" :disabled="!canWrite" @click="emit('copy')">{{ tr('复制到…', 'Copy to…') }}</NButton>
    </template>
  </div>
</template>

<style scoped>
.key-metadata time {
  flex-basis: 100%;
}
.expiry-elapsed {
  font-weight: 600;
}
</style>
