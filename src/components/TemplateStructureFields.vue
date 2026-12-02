<script setup lang="ts">
import { computed, useId } from 'vue'
import { templateRuleLabels } from '../layoutTemplates'
import type { StructureRuleId, TemplateStructureRules } from '../layoutTemplates'

const props = defineProps<{ ruleId: StructureRuleId }>()
const rules = defineModel<TemplateStructureRules>({ required: true })
const id = useId()

const numbering = computed({
  get: () => rules.value.numbering?.scheme || '',
  set: (scheme: '' | 'decimal' | 'chinese') => {
    if (scheme) rules.value.numbering = { scheme }
    else delete rules.value.numbering
  },
})
const toc = computed({
  get: () => rules.value.toc?.levels ?? 0,
  set: (levels: 0 | 1 | 2 | 3 | 4) => {
    if (levels) rules.value.toc = { levels }
    else delete rules.value.toc
  },
})
const pageNumberAlignment = computed({
  get: () => rules.value.pageNumbers?.alignment || '',
  set: (alignment: '' | 'Left' | 'Centered' | 'Right') => {
    if (alignment) rules.value.pageNumbers = { alignment }
    else delete rules.value.pageNumbers
  },
})

const furnitureToggles = { titlePage: '各节首页不同', evenAndOddHeaders: '全文奇偶页不同' } as const
const furnitureDistances = { headerDistanceTwips: '页眉距边缘', footerDistanceTwips: '页脚距边缘' } as const
const tableOptions = { fitWidth: '调整超出版心的表格', threeLine: '设置为三线表' } as const

type Furniture = NonNullable<TemplateStructureRules['furniture']>
function setFurniture<K extends keyof Furniture>(key: K, value: Furniture[K]) {
  const next = { ...rules.value.furniture }
  if (value === undefined) delete next[key]
  else next[key] = value
  if (Object.keys(next).length) rules.value.furniture = next
  else delete rules.value.furniture
}

function setToggle(key: keyof typeof furnitureToggles, event: Event) {
  const { value } = event.target as HTMLSelectElement
  setFurniture(key, value === '' ? undefined : value === 'true')
}

function distanceMm(key: keyof typeof furnitureDistances) {
  const value = rules.value.furniture?.[key]
  return value === undefined ? '' : Number((value * 25.4 / 1440).toFixed(2))
}

function setDistance(key: keyof typeof furnitureDistances, event: Event) {
  const input = event.target as HTMLInputElement
  if (!input.value) setFurniture(key, undefined)
  else if (Number.isFinite(input.valueAsNumber)) setFurniture(key, Math.round(input.valueAsNumber * 1440 / 25.4))
}

function setTableOption(key: keyof typeof tableOptions, event: Event) {
  const next = { ...rules.value.tableLayout }
  if ((event.target as HTMLInputElement).checked) {
    next[key] = true
    if (key === 'threeLine' && next.appearance?.borders) {
      const { borders: _borders, ...remaining } = next.appearance
      if (remaining.headerFill !== undefined) next.appearance = remaining
      else delete next.appearance
    }
  } else delete next[key]
  if (Object.keys(next).length) rules.value.tableLayout = next
  else delete rules.value.tableLayout
}

function clearAppearance() {
  const { appearance: _appearance, ...other } = rules.value.tableLayout ?? {}
  if (Object.keys(other).length) rules.value.tableLayout = other
  else delete rules.value.tableLayout
}
const edgeLabels: Record<string, string> = { top:'上边', left:'左边', bottom:'下边', right:'右边', insideH:'内横线', insideV:'内竖线' }
const lineLabels: Record<string, string> = { single:'实线', double:'双线', dashed:'虚线', dotted:'点线', nil:'无线' }
</script>

<template>
  <fieldset class="structure-fields">
    <legend>{{ templateRuleLabels[props.ruleId] }}</legend>
    <div v-if="ruleId === 'numbering'" class="setting-field">
      <label :for="`${id}-numbering`">多级编号样式</label>
      <select :id="`${id}-numbering`" v-model="numbering" name="numbering">
        <option value="">保留原状</option>
        <option value="decimal">1 → 1.1 → 1.1.1</option>
        <option value="chinese">一、 → （一） → 1.</option>
      </select>
    </div>
    <div v-else-if="ruleId === 'toc'" class="setting-field">
      <label :for="`${id}-toc`">已有目录显示级数</label>
      <select :id="`${id}-toc`" v-model="toc" name="toc" :aria-describedby="`${id}-toc-help`">
        <option :value="0">保留原状</option>
        <option :value="1">更新，显示一级</option>
        <option :value="2">更新，显示一至二级</option>
        <option :value="3">更新，显示一至三级</option>
        <option :value="4">更新，显示一至四级</option>
      </select>
      <p :id="`${id}-toc-help`" class="structure-help">导出保留目录跳转和页码域。</p>
    </div>
    <template v-else-if="ruleId === 'furniture'">
      <div class="structure-grid">
        <div v-for="(label, key) in furnitureToggles" :key="key" class="setting-field">
          <label :for="`${id}-${key}`">{{ label }}</label>
          <select :id="`${id}-${key}`" :name="key" :value="String(rules.furniture?.[key] ?? '')" @change="setToggle(key, $event)">
            <option value="">保留</option>
            <option value="true">开启</option>
            <option value="false">关闭</option>
          </select>
        </div>
        <div v-for="(label, key) in furnitureDistances" :key="key" class="setting-field">
          <label :for="`${id}-${key}`">{{ label }}（mm）</label>
          <input :id="`${id}-${key}`" :name="key" :value="distanceMm(key)" type="number" min="0" max="558.8" step="any"
            placeholder="留空保留" @input="setDistance(key, $event)" />
        </div>
      </div>
    </template>
    <div v-else-if="ruleId === 'pageNumbers'" class="setting-field">
      <label :for="`${id}-pageNumber`">已有页码对齐</label>
      <select :id="`${id}-pageNumber`" v-model="pageNumberAlignment" name="pageNumber">
        <option value="">保留</option>
        <option value="Left">左对齐</option>
        <option value="Centered">居中</option>
        <option value="Right">右对齐</option>
      </select>
    </div>
    <template v-else>
      <div v-for="(label, key) in tableOptions" :key="key" class="structure-checkbox">
        <input :id="`${id}-${key}`" :name="key" type="checkbox" :checked="rules.tableLayout?.[key]" @change="setTableOption(key, $event)" />
        <label :for="`${id}-${key}`">{{ label }}</label>
      </div>
      <div v-if="rules.tableLayout?.appearance" class="setting-field">
        <ul v-if="rules.tableLayout.appearance.borders" class="structure-help">
          <li v-for="(line, edge) in rules.tableLayout.appearance.borders" :key="edge">
            {{ edgeLabels[edge] }}：{{ line?.style ? lineLabels[line.style] : '保留线型' }}
            {{ line?.widthPt === undefined ? '' : `${line.widthPt} 磅` }} {{ line?.color }}
          </li>
        </ul>
        <p v-if="rules.tableLayout.appearance.headerFill !== undefined" class="structure-help">
          前 {{ rules.tableLayout.appearance.headerRows ?? 1 }} 行底纹：{{ rules.tableLayout.appearance.headerFill ?? '无填色' }}
        </p>
        <button type="button" class="button button-quiet button-compact" @click="clearAppearance">移除自定义边框与底纹</button>
      </div>
    </template>
  </fieldset>
</template>

<style scoped>
.structure-fields { border: 0; margin: 0; padding: 0; min-width: 0; }
.structure-fields legend { color: var(--studio-text); font-weight: 700; margin-bottom: 12px; padding: 0; }
.structure-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 8rem), 1fr)); gap: 12px; }
.structure-fields .setting-field { display: flex; flex-direction: column; min-width: 0; gap: 5px; }
.structure-fields .setting-field label { color: var(--studio-muted); font-size: 12px; }
.structure-fields :is(select, input[type='number']) {
  width: 100%;
  min-height: 34px;
  padding: 5px 8px;
  border: 1px solid var(--studio-control-border);
  border-radius: 8px;
  color: var(--studio-text);
  background: var(--studio-control-bg);
  font: inherit;
}
.structure-help { color: var(--studio-muted); font-size: 12px; margin: 8px 0 0; }
.structure-checkbox { display: flex; align-items: center; gap: 8px; margin-block: 6px; }
.structure-checkbox input { accent-color: var(--studio-accent); }
</style>
