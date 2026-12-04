<script setup>
import { computed, inject } from 'vue'
import { Clock3, Info, Pencil, Trash2 } from '@lucide/vue'
import { display, identity } from '../model.js'
import IconButton from './IconButton.vue'

const props = defineProps({
  type: String, rows: Array, loading: Boolean, hasField: Boolean, hasIndex: Boolean,
  canWrite: Boolean, fieldTTLLabel: String, fieldTTLDisabled: Boolean,
})
const emit = defineEmits(['view', 'edit', 'field-ttl', 'delete'])
const tr = inject('tr')
const showIndex = computed(() => props.hasIndex || props.type === 'list')
const showValue = computed(() => props.type !== 'vectorset')
const showScore = computed(() => props.type === 'zset')
const columns = computed(() => 1 + [props.hasField, showIndex.value, showValue.value, showScore.value].filter(Boolean).length)
</script>

<template>
  <div class="table-wrap">
    <NTable size="small" :bordered="false" class="data-table">
      <thead><tr>
        <th v-if="hasField">{{ tr('字段 / 元素', 'Field / element') }}</th>
        <th v-if="showIndex">{{ tr('序号 / ID', 'Index / ID') }}</th>
        <th v-if="showValue">{{ tr('值', 'Value') }}</th>
        <th v-if="showScore">{{ tr('分数', 'Score') }}</th>
        <th class="row-ops">{{ tr('操作', 'Actions') }}</th>
      </tr></thead>
      <tbody>
        <tr v-for="row in rows" :key="identity(row.field ?? row.index ?? row.value)">
          <td v-if="hasField" class="mono">{{ display(row.field) }}</td>
          <td v-if="showIndex" class="mono">{{ row.index }}</td>
          <td v-if="showValue" class="table-value mono" :title="display(row.value)">{{ display(row.value) }}</td>
          <td v-if="showScore" class="mono">{{ row.score }}</td>
          <td class="row-ops">
            <IconButton :label="tr('查看条目', 'View entry')" :icon="Info" @click="emit('view', row)" />
            <IconButton v-if="type !== 'stream'" :label="tr('编辑条目', 'Edit entry')" :icon="Pencil" :disabled="!canWrite" @click="emit('edit', row)" />
            <IconButton v-if="type === 'hash'" :label="fieldTTLLabel" :icon="Clock3" :disabled="fieldTTLDisabled" @click="emit('field-ttl', row)" />
            <IconButton :label="tr('删除条目', 'Delete entry')" :icon="Trash2" :disabled="!canWrite" danger @click="emit('delete', row)" />
          </td>
        </tr>
        <tr v-if="!rows.length"><td :colspan="columns" class="empty-cell">{{ loading ? tr('正在加载…', 'Loading…') : tr('没有符合条件的条目', 'No matching entries') }}</td></tr>
      </tbody>
    </NTable>
  </div>
</template>
