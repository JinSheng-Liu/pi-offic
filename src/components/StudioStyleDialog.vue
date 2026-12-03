<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import WorkspaceDialog from './WorkspaceDialog.vue'
import { useWorkspaceRequests } from '../composables/useWorkspaceRequests'

type StyleFont = { size?: number; color?: string }
export type StyleEdit = {
  mode: 'create' | 'update'; id: string; revision: number; styleId: string | null; name: string
  paragraph: { index: number; text: string } | null
}
type Impact = { body: number; other: number; changed: boolean; confirmation: string }
const props = defineProps<{ edit: StyleEdit | null; commit: (path: 'format' | 'style-update', input: object, id: string, revision: number) => Promise<void> }>()
const emit = defineEmits<{ close: [] }>()
const { api } = useWorkspaceRequests()
const busy = ref(false)
const name = ref('')
const size = ref<number | string>('')
const color = ref('')
const error = ref('')
const impact = ref<Impact | null>(null)
const checking = ref(false)
const font = computed<StyleFont>(() => ({ ...(typeof size.value === 'number' ? { size:size.value } : {}), ...(color.value.trim() ? { color:color.value.trim() } : {}) }))
watch(() => props.edit, () => {
  name.value = ''; size.value = ''; color.value = ''; error.value = ''; impact.value = null
}, { flush:'sync' })
watch([() => props.edit, font], ([edit, values], _, cleanup) => {
  impact.value = null
  checking.value = false
  if (edit?.mode !== 'update' || !Object.keys(values).length ||
      (values.size !== undefined && (values.size < 1 || values.size > 200 || !Number.isInteger(values.size * 2))) ||
      (values.color && !/^#?[0-9a-f]{6}$/iu.test(values.color))) return
  checking.value = true
  error.value = ''
  const controller = new AbortController()
  const timer = window.setTimeout(async () => {
    try {
      const result = await api<Impact>(`/api/documents/${edit.id}/style-impact`, {
        method:'POST', headers:{ 'content-type':'application/json' }, signal:controller.signal,
        body:JSON.stringify({ revision:edit.revision, styleId:edit.styleId, font:values }),
      })
      if (!controller.signal.aborted) impact.value = result
    } catch (cause) {
      if (!controller.signal.aborted) error.value = cause instanceof Error ? cause.message : '无法核对影响范围'
    } finally {
      if (!controller.signal.aborted) checking.value = false
    }
  }, 200)
  cleanup(() => { window.clearTimeout(timer); controller.abort() })
}, { flush:'sync' })
async function submit() {
  const edit = props.edit
  if (!edit || busy.value) return
  const values = font.value
  if (!Object.keys(values).length) { error.value = '至少填写一项格式。'; return }
  if (edit.mode === 'update' && !impact.value?.changed) return
  error.value = ''
  busy.value = true
  try {
    if (edit.mode === 'create') {
      if (!name.value.trim() || !edit.paragraph?.text.trim()) throw new Error('请命名样式，并在正文中选择单个非空段落。')
      await props.commit('format', { expectedParagraph:edit.paragraph, operations:[{ scope:'namedStyle', indices:[edit.paragraph.index], styleName:name.value.trim(), font:values }] }, edit.id, edit.revision)
      emit('close')
    } else if (impact.value) {
      await props.commit('style-update',{ styleId:edit.styleId, font:values, confirmation:impact.value.confirmation },edit.id,edit.revision)
      emit('close')
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '样式操作失败'
  } finally { busy.value = false }
}
</script>

<template>
  <WorkspaceDialog :open="Boolean(edit)" :busy="busy" labelled-by="studio-style-title" @update:open="value => { if (!value) emit('close') }">
    <form v-if="edit" class="settings-popover studio-style-dialog" @submit.prevent="submit">
      <header class="settings-header"><h2 id="studio-style-title">{{ edit.mode === 'create' ? '另存为样式' : '更新当前样式' }}</h2></header>
      <template v-if="edit.mode === 'create'">
        <label class="setting-field"><span>样式名称</span><input v-model="name" maxlength="80" required autofocus /></label>
      </template>
      <p v-else class="settings-privacy">样式：{{ edit.name }}</p>
      <label class="setting-field"><span>字号 (pt)</span><input v-model="size" type="number" min="1" max="200" step="0.5" placeholder="不修改" :readonly="busy" :autofocus="edit.mode === 'update'" /></label>
      <label class="setting-field"><span>文字颜色</span><input v-model="color" placeholder="#RRGGBB" maxlength="7" pattern="#?[0-9a-fA-F]{6}" :readonly="busy" /></label>
      <p v-if="checking" class="settings-privacy" role="status">正在核对影响范围…</p>
      <p v-if="impact" class="settings-privacy" role="status">
        {{ impact.changed ? `主文档有 ${impact.body} 处引用${impact.other ? `，其他部件有 ${impact.other} 处引用` : ''}。` : '已符合所填格式，无需更新。' }}
      </p>
      <p v-if="error" class="settings-privacy" role="alert">{{ error }}</p>
      <footer class="settings-actions">
        <button class="button button-quiet" type="button" :disabled="busy" @click="emit('close')">取消</button>
        <button class="button button-primary" type="submit" :disabled="busy || (edit.mode === 'update' && !impact?.changed)">
          {{ busy ? '处理中…' : edit.mode === 'create' ? '保存并应用' : '更新并保存' }}
        </button>
      </footer>
    </form>
  </WorkspaceDialog>
</template>

<style scoped>
.studio-style-dialog { overscroll-behavior: contain; }
:global(.workspace-dialog:has(.studio-style-dialog):modal) { overscroll-behavior: contain; }
:global(.workspace-dialog:has(.studio-style-dialog)::backdrop) { overflow: hidden; overscroll-behavior: contain; }
</style>
