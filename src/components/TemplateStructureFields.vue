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
const furnitureDistances = { headerDistanceTwips: '页眉距边', footerDistanceTwips: '页脚距边' } as const
const tableOptions = { fitWidth: '自动缩放超宽表格', threeLine: '设为学术三线表' } as const

type Furniture = NonNullable<TemplateStructureRules['furniture']>
function setFurniture<K extends keyof Furniture>(key: K, value: Furniture[K]) {
  const next = { ...rules.value.furniture }
  if (value === undefined) delete next[key]
  else next[key] = value
  if (Object.keys(next).length) rules.value.furniture = next
  else delete rules.value.furniture
}

function setToggleValue(key: keyof typeof furnitureToggles, value: '' | 'true' | 'false') {
  setFurniture(key, value === '' ? undefined : value === 'true')
}

function distanceMm(key: keyof typeof furnitureDistances) {
  const value = rules.value.furniture?.[key]
  return value === undefined ? '' : Number(((value * 25.4) / 1440).toFixed(2))
}

function setDistance(key: keyof typeof furnitureDistances, event: Event) {
  const input = event.target as HTMLInputElement
  if (!input.value) setFurniture(key, undefined)
  else if (Number.isFinite(input.valueAsNumber)) setFurniture(key, Math.round((input.valueAsNumber * 1440) / 25.4))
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

const edgeLabels: Record<string, string> = {
  top: '上边',
  left: '左边',
  bottom: '下边',
  right: '右边',
  insideH: '内横线',
  insideV: '内竖线',
}
const lineLabels: Record<string, string> = {
  single: '实线',
  double: '双线',
  dashed: '虚线',
  dotted: '点线',
  nil: '无线',
}
</script>

<template>
  <fieldset class="structure-fields">
    <legend>{{ templateRuleLabels[props.ruleId] }}</legend>

    <!-- 1. 标题自动编号（分段直观选择） -->
    <div v-if="ruleId === 'numbering'" class="setting-field">
      <div class="seg-control is-3" role="group" aria-label="多级编号样式">
        <button type="button" :class="{ 'is-active': numbering === '' }" @click="numbering = ''">保留原状</button>
        <button type="button" class="is-mono" :class="{ 'is-active': numbering === 'decimal' }" @click="numbering = 'decimal'">1.1.1</button>
        <button type="button" :class="{ 'is-active': numbering === 'chinese' }" @click="numbering = 'chinese'">一、(一)</button>
      </div>
    </div>

    <!-- 2. 更新原生目录级数 -->
    <div v-else-if="ruleId === 'toc'" class="setting-field">
      <div class="seg-control is-5" role="group" aria-label="目录显示级数">
        <button type="button" :class="{ 'is-active': toc === 0 }" @click="toc = 0">保留</button>
        <button type="button" :class="{ 'is-active': toc === 1 }" @click="toc = 1">1级</button>
        <button type="button" :class="{ 'is-active': toc === 2 }" @click="toc = 2">2级</button>
        <button type="button" :class="{ 'is-active': toc === 3 }" @click="toc = 3">3级</button>
        <button type="button" :class="{ 'is-active': toc === 4 }" @click="toc = 4">4级</button>
      </div>
      <p class="structure-help">导出时自动保留 Word 原生目录跳转与页码域。</p>
    </div>

    <!-- 3. 分节页眉页脚 -->
    <template v-else-if="ruleId === 'furniture'">
      <div class="furniture-rows">
        <div v-for="(label, key) in furnitureToggles" :key="key" class="inline-toggle-row">
          <span class="inline-row-label">{{ label }}</span>
          <div class="seg-control is-3 is-compact" role="group" :aria-label="label">
            <button
              type="button"
              :class="{ 'is-active': String(rules.furniture?.[key] ?? '') === '' }"
              @click="setToggleValue(key, '')"
            >保留</button>
            <button
              type="button"
              :class="{ 'is-active': String(rules.furniture?.[key] ?? '') === 'true' }"
              @click="setToggleValue(key, 'true')"
            >开启</button>
            <button
              type="button"
              :class="{ 'is-active': String(rules.furniture?.[key] ?? '') === 'false' }"
              @click="setToggleValue(key, 'false')"
            >关闭</button>
          </div>
        </div>
      </div>

      <div class="structure-grid">
        <div v-for="(label, key) in furnitureDistances" :key="key" class="setting-field">
          <label :for="`${id}-${key}`">{{ label }}</label>
          <div class="unit-input">
            <input
              :id="`${id}-${key}`"
              :name="key"
              :value="distanceMm(key)"
              type="number"
              min="0"
              max="558.8"
              step="any"
              placeholder="原样"
              @input="setDistance(key, $event)"
            />
            <span>mm</span>
          </div>
        </div>
      </div>
    </template>

    <!-- 4. 已有页码对齐 -->
    <div v-else-if="ruleId === 'pageNumbers'" class="setting-field">
      <div class="seg-control is-4" role="group" aria-label="已有页码对齐">
        <button type="button" :class="{ 'is-active': pageNumberAlignment === '' }" @click="pageNumberAlignment = ''">保留</button>
        <button type="button" :class="{ 'is-active': pageNumberAlignment === 'Left' }" @click="pageNumberAlignment = 'Left'">左对齐</button>
        <button type="button" :class="{ 'is-active': pageNumberAlignment === 'Centered' }" @click="pageNumberAlignment = 'Centered'">居中</button>
        <button type="button" :class="{ 'is-active': pageNumberAlignment === 'Right' }" @click="pageNumberAlignment = 'Right'">右对齐</button>
      </div>
    </div>

    <!-- 5. 表格版式（原生 switch 开关 + 现代降级样式） -->
    <template v-else>
      <div class="switch-list">
        <label v-for="(label, key) in tableOptions" :key="key" class="switch-row" :for="`${id}-${key}`">
          <span>{{ label }}</span>
          <input
            :id="`${id}-${key}`"
            :name="key"
            type="checkbox"
            switch
            class="studio-switch"
            :checked="Boolean(rules.tableLayout?.[key])"
            @change="setTableOption(key, $event)"
          />
        </label>
      </div>

      <div v-if="rules.tableLayout?.appearance" class="appearance-summary">
        <ul v-if="rules.tableLayout.appearance.borders" class="structure-help">
          <li v-for="(line, edge) in rules.tableLayout.appearance.borders" :key="edge">
            {{ edgeLabels[edge] }}：{{ line?.style ? lineLabels[line.style] : '保留线型' }}
            {{ line?.widthPt === undefined ? '' : `${line.widthPt} 磅` }} {{ line?.color }}
          </li>
        </ul>
        <p v-if="rules.tableLayout.appearance.headerFill !== undefined" class="structure-help">
          前 {{ rules.tableLayout.appearance.headerRows ?? 1 }} 行底纹：{{ rules.tableLayout.appearance.headerFill ?? '无填色' }}
        </p>
        <button type="button" class="button button-quiet button-compact" @click="clearAppearance">
          移除自定义边框与底纹
        </button>
      </div>
    </template>
  </fieldset>
</template>

<style scoped>
.structure-fields {
  border: 0;
  margin: 0;
  padding: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.structure-fields legend {
  color: var(--studio-text);
  font-size: 11.5px;
  font-weight: 600;
  margin-bottom: 6px;
  padding: 0;
}

.structure-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 9px;
}

.setting-field {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 5px;
}

.setting-field label {
  color: var(--studio-muted);
  font-size: 11px;
  font-weight: 500;
}

.unit-input {
  display: flex;
  align-items: center;
  height: 30px;
  border-radius: 7px;
  border: 1px solid var(--studio-control-border);
  background: var(--studio-elevated-pill);
  padding: 0 8px;
}

.unit-input input {
  width: 100%;
  min-width: 0;
  height: 100%;
  border: 0 !important;
  background: transparent !important;
  padding: 0 !important;
  color: var(--studio-text);
  font-family: var(--font-mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.unit-input input:focus {
  outline: none;
}

.unit-input span {
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--studio-muted);
  margin-left: 4px;
}

.seg-control {
  display: grid;
  gap: 2px;
  padding: 2px;
  height: 30px;
  border-radius: 7px;
  background: var(--studio-control-bg);
  border: 1px solid var(--studio-border);
}

.seg-control.is-3 { grid-template-columns: repeat(3, 1fr); }
.seg-control.is-4 { grid-template-columns: repeat(4, 1fr); }
.seg-control.is-5 { grid-template-columns: repeat(5, 1fr); }

.seg-control.is-compact {
  width: 126px;
  height: 26px;
}

.seg-control button {
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--studio-muted);
  font-size: 11px;
  font-weight: 500;
  padding: 0 4px;
  transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}

.seg-control button.is-mono {
  font-family: var(--font-mono);
  font-size: 10.5px;
}

.seg-control button:hover {
  color: var(--studio-text);
}

.seg-control button.is-active {
  background: var(--studio-elevated-pill);
  border-color: var(--studio-control-border);
  color: var(--studio-text);
  box-shadow: 0 1px 2px rgba(17, 17, 20, 0.06);
}

.furniture-rows {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.inline-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.inline-row-label {
  font-size: 11.5px;
  color: var(--studio-text);
}

.switch-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
  color: var(--studio-text);
  cursor: pointer;
}

/* 原生 switch 属性 + 跨浏览器统一开关样式 */
input[type='checkbox'][switch].studio-switch {
  appearance: none;
  -webkit-appearance: none;
  position: relative;
  width: 32px;
  height: 18px;
  margin: 0;
  border-radius: 999px;
  border: 1px solid var(--studio-control-border);
  background: var(--studio-control-bg);
  accent-color: var(--studio-accent);
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.16s ease, border-color 0.16s ease;
}

input[type='checkbox'][switch].studio-switch::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--studio-elevated-pill);
  box-shadow: 0 1px 2px rgba(17, 17, 20, 0.22);
  transition: transform 0.18s var(--ease-paper);
}

input[type='checkbox'][switch].studio-switch:checked {
  background: var(--studio-accent);
  border-color: var(--studio-accent);
}

input[type='checkbox'][switch].studio-switch:checked::after {
  transform: translateX(14px);
  background: #ffffff;
}

input[type='checkbox'][switch].studio-switch:focus-visible {
  outline: 2px solid var(--studio-focus);
  outline-offset: 2px;
}

.structure-help {
  color: var(--studio-muted);
  font-size: 11px;
  line-height: 1.5;
  margin: 2px 0 0;
}

.appearance-summary {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  padding-top: 4px;
}
</style>
