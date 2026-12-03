<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
} from '@lucide/vue'
import type { TextTemplateRule } from '../layoutTemplates'
import { LATIN_FONT_OPTIONS, ZH_FONT_OPTIONS, ZH_FONT_SIZES } from '../lib/template-presets'

const props = defineProps<{ label: string; fontOnly?: boolean }>()
const rule = defineModel<TextTemplateRule>({ required: true })
const id = useId()

const customFontOpen = ref(false)
const customSizeOpen = ref(false)

const font = computed(() => (rule.value.font ??= {}))
const paragraph = computed(() => (rule.value.paragraph ??= {}))

watch(
  () => rule.value,
  () => {
    const f = rule.value.font
    customFontOpen.value = Boolean(f?.name && !ZH_FONT_OPTIONS.includes(f.name as any))
    customSizeOpen.value = Boolean(
      f?.size !== undefined && !ZH_FONT_SIZES.some((item) => item.pt === f.size),
    )
  },
  { immediate: true },
)

const fontSelectValue = computed({
  get: () => {
    if (customFontOpen.value) return '__custom__'
    return font.value.name || ''
  },
  set: (val: string) => {
    if (val === '__custom__') {
      customFontOpen.value = true
      return
    }
    customFontOpen.value = false
    if (!val) delete font.value.name
    else font.value.name = val
  },
})

const sizeSelectValue = computed({
  get: () => {
    if (customSizeOpen.value) return '__custom__'
    return font.value.size !== undefined ? String(font.value.size) : ''
  },
  set: (val: string) => {
    if (val === '__custom__') {
      customSizeOpen.value = true
      return
    }
    customSizeOpen.value = false
    if (!val) delete font.value.size
    else font.value.size = Number(val)
  },
})

const indentMode = computed({
  get: () => {
    const chars = paragraph.value.firstLineIndentChars
    if (chars !== undefined) return chars === 2 ? 'twoChars' : 'customChars'
    const val = paragraph.value.firstLineIndent
    if (val === undefined) return 'keep'
    if (val === 0) return 'none'
    return 'custom'
  },
  set: (mode: string) => {
    if (mode === 'twoChars' || mode === 'customChars') {
      delete paragraph.value.firstLineIndent
      paragraph.value.firstLineIndentChars = mode === 'twoChars' ? 2 : 1
      return
    }
    delete paragraph.value.firstLineIndentChars
    if (mode === 'keep') {
      delete paragraph.value.firstLineIndent
    } else if (mode === 'none') {
      paragraph.value.firstLineIndent = 0
    } else {
      paragraph.value.firstLineIndent ??= 24
    }
  },
})

const spacingPreset = computed({
  get: () => {
    const mul = paragraph.value.lineSpacingMultiple
    const fix = paragraph.value.lineSpacing
    if (paragraph.value.lineSpacingAtLeast !== undefined) return 'minimum'
    if (mul === undefined && fix === undefined) return 'keep'
    if (mul !== undefined) {
      if ([1, 1.25, 1.5, 2].includes(mul)) return `mul:${mul}`
      return 'custom-mul'
    }
    if (fix !== undefined) {
      if ([20, 22, 28].includes(fix)) return `fix:${fix}`
      return 'custom-fix'
    }
    return 'keep'
  },
  set: (val: string) => {
    delete paragraph.value.lineSpacing
    delete paragraph.value.lineSpacingMultiple
    delete paragraph.value.lineSpacingAtLeast
    if (val === 'keep') return
    if (val.startsWith('mul:')) {
      paragraph.value.lineSpacingMultiple = Number(val.slice(4))
    } else if (val.startsWith('fix:')) {
      paragraph.value.lineSpacing = Number(val.slice(4))
    } else if (val === 'custom-mul') {
      paragraph.value.lineSpacingMultiple = 1.5
    } else if (val === 'custom-fix') {
      paragraph.value.lineSpacing = 24
    } else if (val === 'minimum') {
      paragraph.value.lineSpacingAtLeast = 18
    }
  },
})

function setEmphasisValue(key: 'bold' | 'italic', val: '' | 'on' | 'off') {
  const hadEmphasis = font.value.bold !== undefined || font.value.italic !== undefined
  if (!val) {
    delete font.value[key]
  } else {
    if (!hadEmphasis && !props.fontOnly) rule.value.preserveInlineEmphasis = true
    font.value[key] = val === 'on'
  }
  if (font.value.bold === undefined && font.value.italic === undefined) {
    delete rule.value.preserveInlineEmphasis
  }
}

function toggleAlign(align: 'Left' | 'Centered' | 'Right' | 'Justified') {
  if (paragraph.value.alignment === align) delete paragraph.value.alignment
  else paragraph.value.alignment = align
}

function setNumber(target: object, key: string, event: Event) {
  const input = event.target as HTMLInputElement
  if (input.value === '') Reflect.deleteProperty(target, key)
  else if (!Number.isNaN(input.valueAsNumber)) Reflect.set(target, key, input.valueAsNumber)
}

const paginationFields = [
  ['keepNext', '与下段同页'],
  ['keepLines', '段中不分页'],
  ['pageBreakBefore', '段前分页'],
  ['widowControl', '孤行控制'],
] as const

const toggleValue = (value?: boolean): '' | 'on' | 'off' =>
  value === undefined ? '' : value ? 'on' : 'off'

function setPaginationValue(key: typeof paginationFields[number][0], value: '' | 'on' | 'off') {
  if (!value) delete paragraph.value[key]
  else paragraph.value[key] = value === 'on'
}
</script>

<template>
  <fieldset class="inspector-fields">
    <legend class="sr-only">{{ props.label }}格式设置</legend>

    <!-- 1. 字体设置（全部直出，无折叠） -->
    <div class="prop-group" :class="{ 'is-last': props.fontOnly }">
      <div class="prop-group-label">字体设置</div>

      <div class="inspector-row-2">
        <div class="setting-field">
          <label :for="`${id}-font`">中文字体</label>
          <select :id="`${id}-font`" v-model="fontSelectValue">
            <option value="">保持原字体</option>
            <option v-for="item in ZH_FONT_OPTIONS" :key="item" :value="item">{{ item }}</option>
            <option value="__custom__">自定义字体…</option>
          </select>
        </div>

        <div class="setting-field">
          <label :for="`${id}-latin`">西文字体</label>
          <input
            :id="`${id}-latin`"
            v-model.trim="font.latinName"
            type="text"
            :list="`${id}-latin-list`"
            maxlength="100"
            placeholder="保持原字体"
          />
          <datalist :id="`${id}-latin-list`">
            <option v-for="item in LATIN_FONT_OPTIONS" :key="item" :value="item" />
          </datalist>
        </div>
      </div>

      <div v-if="customFontOpen" class="setting-field">
        <label :for="`${id}-custom-font`">自定义中文字体名</label>
        <input
          :id="`${id}-custom-font`"
          v-model.trim="font.name"
          type="text"
          maxlength="100"
          placeholder="如：华文仿宋"
        />
      </div>

      <div class="inspector-row-2">
        <div class="setting-field">
          <label :for="`${id}-size`">字号</label>
          <select :id="`${id}-size`" v-model="sizeSelectValue">
            <option value="">保持原字号</option>
            <option v-for="item in ZH_FONT_SIZES" :key="item.label" :value="String(item.pt)">
              {{ item.label }} · {{ item.pt }}pt
            </option>
            <option value="__custom__">
              {{ customSizeOpen && font.size !== undefined ? `${font.size}pt（自定义）` : '自定义字号…' }}
            </option>
          </select>
        </div>

        <div class="setting-field">
          <label :for="`${id}-color`">文字颜色</label>
          <div class="color-row">
            <input
              :id="`${id}-color`"
              :value="font.color || '#181715'"
              type="color"
              class="color-swatch"
              @input="font.color = ($event.target as HTMLInputElement).value.toUpperCase()"
            />
            <input
              v-model.trim="font.color"
              aria-label="文字颜色十六进制值"
              type="text"
              maxlength="7"
              placeholder="保持原色"
            />
          </div>
        </div>
      </div>

      <div v-if="customSizeOpen" class="setting-field">
        <label :for="`${id}-custom-size`">自定义字号</label>
        <div class="unit-input">
          <input
            :id="`${id}-custom-size`"
            :value="font.size"
            type="number"
            min="1"
            max="200"
            step="0.5"
            placeholder="13.5"
            @input="setNumber(font, 'size', $event)"
          />
          <span>pt</span>
        </div>
      </div>

      <div class="inspector-row-2">
        <div class="setting-field">
          <span>{{ props.fontOnly ? '字重' : '段落字重' }}</span>
          <div class="tri-segment" role="group" aria-label="字重设置">
            <button
              type="button"
              :class="{ 'is-active': toggleValue(font.bold) === '' }"
              @click="setEmphasisValue('bold', '')"
            >原样</button>
            <button
              type="button"
              :class="{ 'is-active': toggleValue(font.bold) === 'off' }"
              @click="setEmphasisValue('bold', 'off')"
            >常规</button>
            <button
              type="button"
              class="is-bold-glyph"
              :class="{ 'is-active': toggleValue(font.bold) === 'on' }"
              title="加粗"
              @click="setEmphasisValue('bold', 'on')"
            >B</button>
          </div>
        </div>

        <div class="setting-field">
          <span>{{ props.fontOnly ? '字形' : '段落字形' }}</span>
          <div class="tri-segment" role="group" aria-label="字形设置">
            <button
              type="button"
              :class="{ 'is-active': toggleValue(font.italic) === '' }"
              @click="setEmphasisValue('italic', '')"
            >原样</button>
            <button
              type="button"
              :class="{ 'is-active': toggleValue(font.italic) === 'off' }"
              @click="setEmphasisValue('italic', 'off')"
            >正体</button>
            <button
              type="button"
              class="is-italic-glyph"
              :class="{ 'is-active': toggleValue(font.italic) === 'on' }"
              title="斜体"
              @click="setEmphasisValue('italic', 'on')"
            >I</button>
          </div>
        </div>
      </div>

      <div class="setting-field">
        <label :for="`${id}-underline`">下划线样式</label>
        <select :id="`${id}-underline`" v-model="font.underline">
          <option :value="undefined">保持原有</option>
          <option value="None">无下划线</option>
          <option value="Single">单实线</option>
          <option value="Double">双实线</option>
          <option value="Dotted">点线</option>
          <option value="Dash">虚线</option>
          <option value="Wave">波浪线</option>
        </select>
      </div>

      <fieldset
        v-if="!props.fontOnly && (font.bold !== undefined || font.italic !== undefined)"
        class="inline-emphasis-setting"
      >
        <legend>段内局部强调策略</legend>
        <label>
          <input
            type="radio"
            :name="`${id}-emphasis`"
            :checked="rule.preserveInlineEmphasis"
            @change="rule.preserveInlineEmphasis = true"
          />
          保留局部加粗/斜体
        </label>
        <label>
          <input
            type="radio"
            :name="`${id}-emphasis`"
            :checked="!rule.preserveInlineEmphasis"
            @change="delete rule.preserveInlineEmphasis"
          />
          按设置统一整段
        </label>
      </fieldset>
    </div>

    <!-- 2. 对齐、缩进与行距 -->
    <template v-if="!props.fontOnly">
      <div class="prop-group">
        <div class="prop-group-label">段落排版</div>

        <div class="setting-field">
          <span>对齐方式</span>
          <div class="word-toolbar">
            <div class="word-btn-group is-align">
              <button
                type="button"
                class="word-tool-btn"
                :class="{ 'is-on': paragraph.alignment === 'Left' }"
                title="左对齐"
                aria-label="左对齐"
                @click="toggleAlign('Left')"
              >
                <AlignLeft :size="14" />
              </button>
              <button
                type="button"
                class="word-tool-btn"
                :class="{ 'is-on': paragraph.alignment === 'Centered' }"
                title="居中对齐"
                aria-label="居中对齐"
                @click="toggleAlign('Centered')"
              >
                <AlignCenter :size="14" />
              </button>
              <button
                type="button"
                class="word-tool-btn"
                :class="{ 'is-on': paragraph.alignment === 'Right' }"
                title="右对齐"
                aria-label="右对齐"
                @click="toggleAlign('Right')"
              >
                <AlignRight :size="14" />
              </button>
              <button
                type="button"
                class="word-tool-btn"
                :class="{ 'is-on': paragraph.alignment === 'Justified' }"
                title="两端对齐"
                aria-label="两端对齐"
                @click="toggleAlign('Justified')"
              >
                <AlignJustify :size="14" />
              </button>
            </div>
          </div>
        </div>

        <div class="inspector-row-2">
          <div class="setting-field">
            <label :for="`${id}-indent-mode`">首行缩进</label>
            <select :id="`${id}-indent-mode`" v-model="indentMode">
              <option value="keep">保持原样</option>
              <option value="none">无缩进 (0)</option>
              <option value="twoChars">缩进 2 字符</option>
              <option value="customChars">自定义字符…</option>
              <option value="custom">自定义磅值…</option>
            </select>
          </div>

          <div class="setting-field">
            <label :for="`${id}-spacing`">行距</label>
            <select :id="`${id}-spacing`" v-model="spacingPreset">
              <option value="keep">保持原样</option>
              <option value="mul:1">单倍行距</option>
              <option value="mul:1.25">1.25 倍</option>
              <option value="mul:1.5">1.5 倍</option>
              <option value="mul:2">2 倍</option>
              <option value="fix:20">固定 20 磅</option>
              <option value="fix:22">固定 22 磅</option>
              <option value="fix:28">固定 28 磅（公文）</option>
              <option value="custom-mul">自定义多倍…</option>
              <option value="custom-fix">自定义固定…</option>
              <option value="minimum">最小值…</option>
            </select>
          </div>
        </div>

        <div
          v-if="['custom', 'customChars'].includes(indentMode) || ['custom-mul', 'custom-fix', 'minimum'].includes(spacingPreset)"
          class="inspector-row-2"
        >
          <div v-if="indentMode === 'custom'" class="setting-field">
            <label :for="`${id}-indent-val`">缩进值</label>
            <div class="unit-input">
              <input
                :id="`${id}-indent-val`"
                :value="paragraph.firstLineIndent"
                type="number"
                min="-720"
                max="720"
                step="0.5"
                @input="setNumber(paragraph, 'firstLineIndent', $event)"
              />
              <span>pt</span>
            </div>
          </div>

          <div v-if="indentMode === 'customChars'" class="setting-field">
            <label :for="id + '-indent-chars'">缩进字符数</label>
            <div class="unit-input">
              <input
                :id="id + '-indent-chars'"
                :value="paragraph.firstLineIndentChars"
                type="number"
                min="-100"
                max="100"
                step="0.01"
                @change="setNumber(paragraph, 'firstLineIndentChars', $event)"
              />
              <span>字</span>
            </div>
          </div>

          <div v-if="spacingPreset === 'custom-mul'" class="setting-field">
            <label :for="`${id}-mul-val`">行距倍数</label>
            <div class="unit-input">
              <input
                :id="`${id}-mul-val`"
                v-model.number="paragraph.lineSpacingMultiple"
                type="number"
                min="1"
                max="10"
                step="0.05"
                required
              />
              <span>×</span>
            </div>
          </div>

          <div v-if="spacingPreset === 'custom-fix'" class="setting-field">
            <label :for="`${id}-fix-val`">固定行距</label>
            <div class="unit-input">
              <input
                :id="`${id}-fix-val`"
                v-model.number="paragraph.lineSpacing"
                type="number"
                min="1"
                max="720"
                step="0.5"
                required
              />
              <span>pt</span>
            </div>
          </div>

          <div v-if="spacingPreset === 'minimum'" class="setting-field">
            <label :for="`${id}-min-line-val`">最小行距</label>
            <div class="unit-input">
              <input
                :id="`${id}-min-line-val`"
                v-model.number="paragraph.lineSpacingAtLeast"
                type="number"
                min="0.05"
                max="720"
                step="0.05"
                required
              />
              <span>pt</span>
            </div>
          </div>
        </div>

        <!-- 段前段后距 -->
        <div class="inspector-row-2">
          <div class="setting-field">
            <div class="field-top-bar">
              <label :for="`${id}-before`">段前距</label>
              <div class="mini-presets">
                <button
                  v-for="v in [0, 6, 12]"
                  :key="`b-${v}`"
                  type="button"
                  :class="{ 'is-active': paragraph.spaceBefore === v }"
                  @click="paragraph.spaceBefore = v"
                >{{ v }}</button>
              </div>
            </div>
            <div class="unit-input">
              <input
                :id="`${id}-before`"
                :value="paragraph.spaceBefore"
                type="number"
                min="0"
                max="720"
                step="0.5"
                placeholder="原样"
                @input="setNumber(paragraph, 'spaceBefore', $event)"
              />
              <span>pt</span>
            </div>
          </div>

          <div class="setting-field">
            <div class="field-top-bar">
              <label :for="`${id}-after`">段后距</label>
              <div class="mini-presets">
                <button
                  v-for="v in [0, 6, 12]"
                  :key="`a-${v}`"
                  type="button"
                  :class="{ 'is-active': paragraph.spaceAfter === v }"
                  @click="paragraph.spaceAfter = v"
                >{{ v }}</button>
              </div>
            </div>
            <div class="unit-input">
              <input
                :id="`${id}-after`"
                :value="paragraph.spaceAfter"
                type="number"
                min="0"
                max="720"
                step="0.5"
                placeholder="原样"
                @input="setNumber(paragraph, 'spaceAfter', $event)"
              />
              <span>pt</span>
            </div>
          </div>
        </div>
        <!-- 左右缩进（直接展开） -->
        <div class="inspector-row-2">
          <div class="setting-field">
            <label :for="`${id}-left-indent`">左缩进</label>
            <div class="unit-input">
              <input
                :id="`${id}-left-indent`"
                :value="paragraph.leftIndent"
                type="number"
                min="0"
                max="720"
                step="0.5"
                placeholder="原样"
                @input="setNumber(paragraph, 'leftIndent', $event)"
              />
              <span>pt</span>
            </div>
          </div>

          <div class="setting-field">
            <label :for="`${id}-right-indent`">右缩进</label>
            <div class="unit-input">
              <input
                :id="`${id}-right-indent`"
                :value="paragraph.rightIndent"
                type="number"
                min="0"
                max="720"
                step="0.5"
                placeholder="原样"
                @input="setNumber(paragraph, 'rightIndent', $event)"
              />
              <span>pt</span>
            </div>
          </div>
        </div>
      </div>

      <!-- 3. 分页控制（全部直出，无折叠） -->
      <div class="prop-group is-last">
        <div class="prop-group-label">分页控制</div>
        <div class="pagination-list">
          <div v-for="[key, label] in paginationFields" :key="key" class="pagination-row">
            <span class="pagination-label">{{ label }}</span>
            <div class="tri-segment is-compact" role="group" :aria-label="label">
              <button
                type="button"
                :class="{ 'is-active': toggleValue(paragraph[key]) === '' }"
                @click="setPaginationValue(key, '')"
              >原样</button>
              <button
                type="button"
                :class="{ 'is-active': toggleValue(paragraph[key]) === 'on' }"
                @click="setPaginationValue(key, 'on')"
              >开</button>
              <button
                type="button"
                :class="{ 'is-active': toggleValue(paragraph[key]) === 'off' }"
                @click="setPaginationValue(key, 'off')"
              >关</button>
            </div>
          </div>
        </div>
      </div>
    </template>
  </fieldset>
</template>

<style scoped>
.inspector-fields {
  border: 0;
  margin: 0;
  padding: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  clip-path: inset(50%);
  overflow: hidden;
}

.prop-group {
  display: flex;
  flex-direction: column;
  gap: 11px;
  padding: 12px 0;
  border-bottom: 1px solid var(--studio-border);
}

.prop-group:first-of-type {
  padding-top: 2px;
}

.prop-group-label {
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--studio-muted);
}

.inspector-row-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 9px;
}

.setting-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.setting-field > label,
.setting-field > span {
  font-size: 11px;
  font-weight: 500;
  color: var(--studio-muted);
}

.setting-field :is(select, input[type='text']) {
  width: 100%;
  height: 31px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid var(--studio-control-border);
  background: var(--studio-elevated-pill);
  color: var(--studio-text);
  font-size: 12px;
  transition: border-color 0.14s ease;
}

.setting-field :is(select, input[type='text']):focus {
  outline: none;
  border-color: var(--studio-border-strong);
}

/* 带右侧等宽单位的精密数字框 */
.unit-input {
  position: relative;
  display: flex;
  align-items: center;
  height: 31px;
  border-radius: 7px;
  border: 1px solid var(--studio-control-border);
  background: var(--studio-elevated-pill);
  padding: 0 8px;
  transition: border-color 0.14s ease;
}

.unit-input:focus-within {
  border-color: var(--studio-border-strong);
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
  flex-shrink: 0;
  user-select: none;
}

/* 三态紧凑分段控件（替代粗糙原生下拉） */
.tri-segment {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 2px;
  padding: 2px;
  height: 31px;
  border-radius: 7px;
  background: var(--studio-control-bg);
  border: 1px solid var(--studio-border);
}

.tri-segment.is-compact {
  width: 128px;
  height: 26px;
}

.tri-segment button {
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--studio-muted);
  font-size: 11px;
  font-weight: 500;
  padding: 0 4px;
  transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}

.tri-segment button:hover {
  color: var(--studio-text);
}

.tri-segment button.is-active {
  background: var(--studio-elevated-pill);
  border-color: var(--studio-control-border);
  color: var(--studio-text);
  box-shadow: 0 1px 2px rgba(17, 17, 20, 0.06);
}

.tri-segment button.is-bold-glyph {
  font-family: var(--font-serif-display);
  font-weight: 700;
}

.tri-segment button.is-italic-glyph {
  font-family: var(--font-serif-display);
  font-style: italic;
}

.inline-emphasis-setting {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin: 0;
  padding: 7px 10px;
  border: 1px solid var(--studio-border);
  border-radius: 7px;
  background: var(--studio-subtle);
  font-size: 11.5px;
  color: var(--studio-text);
}

.inline-emphasis-setting legend {
  font-size: 10.5px;
  color: var(--studio-muted);
  padding: 0 4px;
}

.inline-emphasis-setting input {
  accent-color: var(--studio-accent);
}

.field-top-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.field-top-bar label {
  font-size: 11px;
  font-weight: 500;
  color: var(--studio-muted);
}

.mini-presets {
  display: inline-flex;
  gap: 3px;
}

.mini-presets button {
  border: 0;
  border-radius: 4px;
  background: transparent;
  padding: 1px 4px;
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 600;
  color: var(--studio-muted);
  transition: color 0.12s ease, background 0.12s ease;
}

.mini-presets button:hover,
.mini-presets button.is-active {
  color: var(--studio-accent);
  background: var(--studio-accent-soft);
}

.word-toolbar {
  display: flex;
  align-items: center;
  padding: 2px;
  border-radius: 7px;
  background: var(--studio-control-bg);
  border: 1px solid var(--studio-border);
}

.word-btn-group.is-align {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 2px;
}

.word-tool-btn {
  height: 27px;
  border-radius: 5px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--studio-muted);
  display: inline-grid;
  place-items: center;
  transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}

.word-tool-btn:hover {
  color: var(--studio-text);
}

.word-tool-btn.is-on {
  background: var(--studio-elevated-pill);
  border-color: var(--studio-control-border);
  color: var(--studio-text);
  box-shadow: 0 1px 2px rgba(17, 17, 20, 0.06);
}

.prop-group.is-last {
  border-bottom: 0;
  padding-bottom: 4px;
}

.color-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.color-swatch {
  width: 31px !important;
  height: 31px !important;
  padding: 2px !important;
  border-radius: 7px;
  border: 1px solid var(--studio-control-border);
  background: var(--studio-elevated-pill);
  flex-shrink: 0;
  cursor: pointer;
}

.pagination-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding-top: 4px;
}

.pagination-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.pagination-label {
  font-size: 11.5px;
  color: var(--studio-text);
}
</style>
