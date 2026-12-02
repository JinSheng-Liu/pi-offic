<script setup lang="ts">
import { computed } from 'vue'
import { DocxEditor, useParagraphStyle } from '@docx-editor.dev/vue'
import { organizeStyleOptions } from '../../shared/style-gallery.mjs'
import type { StyleCatalog } from '../lib/document-style-catalog'

const props = defineProps<{ catalog: StyleCatalog; actionsDisabled: boolean }>()
const emit = defineEmits<{ edit: [mode: 'create' | 'update', styleId: string | null, name: string] }>()
const { StylePicker } = DocxEditor.Toolbar
const { Trigger, Content, Item } = StylePicker
const { options, value, isEnabled } = useParagraphStyle()
const current = computed(() => options.value.find(option => option.styleId === value.value))
const groups = computed(() => {
  const { current, common, other } = organizeStyleOptions(options.value, props.catalog, value.value)
  return [
    { name: '当前段落使用的旧样式', items: current },
    { name: '常用样式', items: common },
    { name: '文档其他样式', items: other },
  ].filter(group => group.items.length > 0)
})
function label(option: (typeof options.value)[number]) {
  return props.catalog.get(option.styleId)?.family ?? option.name
}
function preview(option: (typeof options.value)[number]) {
  const p = option.preview
  return {
    fontFamily: p.fontFamily ?? undefined,
    fontSize: p.fontSizePt ? `${Math.min(Math.max(p.fontSizePt, 9), 20)}px` : undefined,
    fontWeight: p.bold ? 700 : undefined,
    fontStyle: p.italic ? 'italic' : undefined,
    color: p.color ? `#${p.color}` : undefined,
  }
}
</script>

<template>
  <div class="studio-style-picker">
    <StylePicker>
      <Trigger v-if="current"><span :title="current.name">{{ label(current) }}</span></Trigger>
      <Trigger v-else />
      <Content class-name="studio-style-options">
        <div v-for="group in groups" :key="group.name" role="group" :aria-label="group.name">
          <div class="studio-style-group-label" aria-hidden="true">{{ group.name }}</div>
          <Item v-for="option in group.items" :key="option.styleId" :value="option.styleId">
            <span :style="preview(option)" :title="option.name">{{ label(option) }}</span>
          </Item>
        </div>
      </Content>
    </StylePicker>
    <details v-if="isEnabled && !actionsDisabled" class="studio-style-actions">
      <summary aria-label="样式操作" title="样式操作" @mousedown.prevent>⋯</summary>
      <div class="docx-toolbar__menu">
        <button type="button" @mousedown.prevent @click="emit('edit', 'create', value, '')">另存为样式</button>
        <button v-if="current && catalog.get(current.styleId)?.family" type="button" @mousedown.prevent @click="emit('edit', 'update', current.styleId, label(current))">更新当前样式…</button>
      </div>
    </details>
  </div>
</template>

<style scoped>
.studio-style-picker { display: flex; align-items: center; gap: 2px; }
.studio-style-group-label { padding: 6px 8px 3px; font-size: 11px; font-weight: 600; line-height: 1.35; }
.studio-style-actions { position: relative; }
.studio-style-actions summary { cursor: pointer; list-style: none; padding: 4px 6px; }
.studio-style-actions > div { right: 0; left: auto; min-width: max-content; }
.studio-style-actions button { display: block; width: 100%; text-align: start; padding: 6px 10px; font-size: 12px; }
.studio-style-actions button:hover, .studio-style-actions button:focus-visible { background: var(--surface-hover, #8882); }
</style>
