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

function setEmphasis(key: 'bold' | 'italic', event: Event) {
  const value = (event.target as HTMLSelectElement).value
  const hadEmphasis = font.value.bold !== undefined || font.value.italic !== undefined
  if (!value) delete font.value[key]
  else {
    if (!hadEmphasis && !props.fontOnly) rule.value.preserveInlineEmphasis = true
    font.value[key] = value === 'on'
  }
  if (font.value.bold === undefined && font.value.italic === undefined) delete rule.value.preserveInlineEmphasis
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
  ['keepNext', '与下段同页'], ['keepLines', '段中不分页'],
  ['pageBreakBefore', '段前分页'], ['widowControl', '孤行控制'],
] as const

const emphasisFields = [['bold', '段落字重', '加粗', '常规'], ['italic', '段落字形', '斜体', '正体']] as const
const toggleValue = (value?: boolean) => value === undefined ? '' : value ? 'on' : 'off'

function setPagination(key: typeof paginationFields[number][0], event: Event) {
  const value = (event.target as HTMLSelectElement).value
  if (!value) delete paragraph.value[key]
  else paragraph.value[key] = value === 'on'
}
</script>

<template>
  <fieldset class="inspector-fields">
    <legend class="sr-only">{{ props.label }}格式设置</legend>

    <!-- 1. Word 风格核心字体行：字体 + 中文字号 -->
    <div class="inspector-row-2">
      <div class="setting-field">
        <label :for="`${id}-font`">字体</label>
        <select :id="`${id}-font`" v-model="fontSelectValue">
          <option value="">保持原字体</option>
          <option v-for="item in ZH_FONT_OPTIONS" :key="item" :value="item">{{ item }}</option>
          <option value="__custom__">自定义字体…</option>
        </select>
      </div>

      <div class="setting-field">
        <label :for="`${id}-size`">字号</label>
        <select :id="`${id}-size`" v-model="sizeSelectValue">
          <option value="">保持原字号</option>
          <option v-for="item in ZH_FONT_SIZES" :key="item.label" :value="String(item.pt)">
            {{ item.label }}
          </option>
          <option value="__custom__">
            {{ customSizeOpen && font.size !== undefined ? `${font.size}pt（自定义）` : '自定义字号…' }}
          </option>
        </select>
      </div>
    </div>

    <!-- 自定义字体 / 自定义字号按需展开 -->
    <div v-if="customFontOpen || customSizeOpen" class="inspector-row-2">
      <div v-if="customFontOpen" class="setting-field">
        <label :for="`${id}-custom-font`">输入字体名称</label>
        <input
          :id="`${id}-custom-font`"
          v-model.trim="font.name"
          maxlength="100"
          placeholder="如：华文仿宋"
        />
      </div>
      <div v-if="customSizeOpen" class="setting-field">
        <label :for="`${id}-custom-size`">字号 (pt)</label>
        <input
          :id="`${id}-custom-size`"
          :value="font.size"
          type="number"
          min="1"
          max="200"
          step="0.5"
          placeholder="如 13.5"
          @input="setNumber(font, 'size', $event)"
        />
      </div>
    </div>

    <div class="inspector-row-2">
      <div v-for="[key, label, enabled, disabled] in emphasisFields" :key="key" class="setting-field">
        <label :for="`${id}-${key}`">{{ props.fontOnly ? (key === 'bold' ? '字重' : '字形') : label }}</label>
        <select :id="`${id}-${key}`" :value="toggleValue(font[key])" @change="setEmphasis(key, $event)">
          <option value="">保持原有</option>
          <option value="on">{{ enabled }}</option>
          <option value="off">{{ disabled }}</option>
        </select>
      </div>
    </div>
    <fieldset v-if="!props.fontOnly && (font.bold !== undefined || font.italic !== undefined)" class="inline-emphasis-setting">
      <legend>段内加粗与斜体</legend>
      <label><input type="radio" :name="`${id}-emphasis`" :checked="rule.preserveInlineEmphasis" @change="rule.preserveInlineEmphasis = true" /> 保留原有局部强调</label>
      <label><input type="radio" :name="`${id}-emphasis`" :checked="!rule.preserveInlineEmphasis" @change="delete rule.preserveInlineEmphasis" /> 按设置统一整段</label>
    </fieldset>

    <template v-if="!props.fontOnly">
    <div class="setting-field">
      <div class="field-top-bar"><span>段落对齐</span></div>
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
            <AlignLeft :size="15" />
          </button>
          <button
            type="button"
            class="word-tool-btn"
            :class="{ 'is-on': paragraph.alignment === 'Centered' }"
            title="居中对齐"
            aria-label="居中对齐"
            @click="toggleAlign('Centered')"
          >
            <AlignCenter :size="15" />
          </button>
          <button
            type="button"
            class="word-tool-btn"
            :class="{ 'is-on': paragraph.alignment === 'Right' }"
            title="右对齐"
            aria-label="右对齐"
            @click="toggleAlign('Right')"
          >
            <AlignRight :size="15" />
          </button>
          <button
            type="button"
            class="word-tool-btn"
            :class="{ 'is-on': paragraph.alignment === 'Justified' }"
            title="两端对齐"
            aria-label="两端对齐"
            @click="toggleAlign('Justified')"
          >
            <AlignJustify :size="15" />
          </button>
        </div>
      </div>
    </div>

    <!-- 3. 缩进与行距（说人话下拉） -->
    <div class="inspector-row-2">
      <div class="setting-field">
        <label :for="`${id}-indent-mode`">首行缩进</label>
        <select :id="`${id}-indent-mode`" v-model="indentMode">
          <option value="keep">保持原缩进</option>
          <option value="none">无缩进 (0)</option>
          <option value="twoChars">首行缩进 2 字符</option>
          <option value="customChars">自定义字符数…</option>
          <option value="custom">自定义磅值…</option>
        </select>
      </div>

      <div class="setting-field">
        <label :for="`${id}-spacing`">行距</label>
        <select :id="`${id}-spacing`" v-model="spacingPreset">
          <option value="keep">保持原行距</option>
          <option value="mul:1">单倍行距</option>
          <option value="mul:1.25">1.25 倍行距</option>
          <option value="mul:1.5">1.5 倍行距</option>
          <option value="mul:2">2 倍行距</option>
          <option value="fix:20">固定 20 磅</option>
          <option value="fix:22">固定 22 磅</option>
          <option value="fix:28">固定 28 磅（公文）</option>
          <option value="custom-mul">自定义多倍…</option>
          <option value="custom-fix">自定义固定值…</option>
          <option value="minimum">最小值…</option>
        </select>
      </div>
    </div>

    <div
      v-if="['custom', 'customChars'].includes(indentMode) || ['custom-mul', 'custom-fix', 'minimum'].includes(spacingPreset)"
      class="inspector-row-2"
    >
      <div v-if="indentMode === 'custom'" class="setting-field">
        <label :for="`${id}-indent-val`">缩进值 (pt)</label>
        <input
          :id="`${id}-indent-val`"
          :value="paragraph.firstLineIndent"
          type="number"
          min="-720"
          max="720"
          step="0.5"
          @input="setNumber(paragraph, 'firstLineIndent', $event)"
        />
      </div>

      <div v-if="indentMode === 'customChars'" class="setting-field">
        <label :for="id + '-indent-chars'">缩进字符数</label>
        <input
          :id="id + '-indent-chars'"
          :value="paragraph.firstLineIndentChars"
          type="number"
          min="-100"
          max="100"
          step="0.01"
          @change="setNumber(paragraph, 'firstLineIndentChars', $event)"
        />
      </div>

      <div v-if="spacingPreset === 'custom-mul'" class="setting-field">
        <label :for="`${id}-mul-val`">行距倍数</label>
        <input
          :id="`${id}-mul-val`"
          v-model.number="paragraph.lineSpacingMultiple"
          type="number"
          min="1"
          max="10"
          step="0.05"
          required
        />
      </div>

      <div v-if="spacingPreset === 'custom-fix'" class="setting-field">
        <label :for="`${id}-fix-val`">固定行距（磅）</label>
        <input
          :id="`${id}-fix-val`"
          v-model.number="paragraph.lineSpacing"
          type="number"
          min="1"
          max="720"
          step="0.5"
          required
        />
      </div>
      <div v-if="spacingPreset === 'minimum'" class="setting-field">
        <label :for="`${id}-min-line-val`">最小行距（磅）</label>
        <input :id="`${id}-min-line-val`" v-model.number="paragraph.lineSpacingAtLeast" type="number" min="0.05" max="720" step="0.05" required />
      </div>
    </div>

    <!-- 4. 段前与段后距 -->
    <div class="inspector-row-2">
      <div class="setting-field">
        <div class="field-top-bar">
          <label :for="`${id}-before`">段前距 (pt)</label>
          <div class="mini-presets">
            <button type="button" @click="paragraph.spaceBefore = 0">0</button>
            <button type="button" @click="paragraph.spaceBefore = 6">6</button>
            <button type="button" @click="paragraph.spaceBefore = 12">12</button>
          </div>
        </div>
        <input
          :id="`${id}-before`"
          :value="paragraph.spaceBefore"
          type="number"
          min="0"
          max="720"
          step="0.5"
          placeholder="保持原样"
          @input="setNumber(paragraph, 'spaceBefore', $event)"
        />
      </div>

      <div class="setting-field">
        <div class="field-top-bar">
          <label :for="`${id}-after`">段后距 (pt)</label>
          <div class="mini-presets">
            <button type="button" @click="paragraph.spaceAfter = 0">0</button>
            <button type="button" @click="paragraph.spaceAfter = 6">6</button>
            <button type="button" @click="paragraph.spaceAfter = 12">12</button>
          </div>
        </div>
        <input
          :id="`${id}-after`"
          :value="paragraph.spaceAfter"
          type="number"
          min="0"
          max="720"
          step="0.5"
          placeholder="保持原样"
          @input="setNumber(paragraph, 'spaceAfter', $event)"
        />
      </div>
    </div>
    </template>

    <details class="advanced-box">
      <summary class="advanced-section-title">{{ props.fontOnly ? '高级字体格式' : '高级格式与分页' }}</summary>
      <div class="advanced-body">
        <div class="inspector-row-2">
          <div class="setting-field">
            <label :for="`${id}-latin`">西文字体覆盖</label>
            <input
              :id="`${id}-latin`"
              v-model.trim="font.latinName"
              :list="`${id}-latin-list`"
              maxlength="100"
              placeholder="如 Times New Roman"
            />
            <datalist :id="`${id}-latin-list`">
              <option v-for="item in LATIN_FONT_OPTIONS" :key="item" :value="item" />
            </datalist>
          </div>

          <div class="setting-field">
            <label :for="`${id}-color`">文字颜色</label>
            <div class="color-row">
              <input
                :id="`${id}-color`"
                :value="font.color || '#141413'"
                type="color"
                class="color-swatch"
                @input="font.color = ($event.target as HTMLInputElement).value.toUpperCase()"
              />
              <input
                v-model.trim="font.color"
                aria-label="文字颜色十六进制值"
                type="text"
                maxlength="7"
                placeholder="留空不改"
              />
            </div>
          </div>
        </div>

        <div v-if="!props.fontOnly" class="inspector-row-2">
          <div class="setting-field">
            <label :for="`${id}-left-indent`">左缩进 (pt)</label>
            <input
              :id="`${id}-left-indent`"
              :value="paragraph.leftIndent"
              type="number"
              min="0"
              max="720"
              step="0.5"
              placeholder="留空不改"
              @input="setNumber(paragraph, 'leftIndent', $event)"
            />
          </div>

          <div class="setting-field">
            <label :for="`${id}-right-indent`">右缩进 (pt)</label>
            <input
              :id="`${id}-right-indent`"
              :value="paragraph.rightIndent"
              type="number"
              min="0"
              max="720"
              step="0.5"
              placeholder="留空不改"
              @input="setNumber(paragraph, 'rightIndent', $event)"
            />
          </div>
        </div>

        <div class="setting-field">
          <label :for="`${id}-underline`">下划线</label>
          <select :id="`${id}-underline`" v-model="font.underline">
            <option :value="undefined">保持原有</option>
            <option value="None">无</option>
            <option value="Single">单线</option>
            <option value="Double">双线</option>
            <option value="Dotted">点线</option>
            <option value="Dash">虚线</option>
            <option value="Wave">波浪线</option>
          </select>
        </div>
        <div v-if="!props.fontOnly" class="inspector-row-2">
          <div v-for="[key, label] in paginationFields" :key="key" class="setting-field">
            <label :for="`${id}-${key}`">{{ label }}</label>
            <select :id="`${id}-${key}`" :value="toggleValue(paragraph[key])" @change="setPagination(key, $event)">
              <option value="">保持原有</option>
              <option value="on">启用</option>
              <option value="off">关闭</option>
            </select>
          </div>
        </div>
      </div>
    </details>
  </fieldset>
</template>

<style scoped>
.inline-emphasis-setting {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin: 0;
  padding: 6px 10px 8px;
  border: 1px solid var(--studio-control-border);
  border-radius: 8px;
  font-size: 12px;
}

.inline-emphasis-setting input {
  accent-color: var(--studio-accent);
}

.inspector-fields {
  border: 0;
  margin: 0;
  padding: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  clip-path: inset(50%);
  overflow: hidden;
}

.inspector-row-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.field-top-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.field-hint {
  font-size: 11px;
  font-weight: 500;
  color: var(--studio-accent);
}

.mini-presets {
  display: inline-flex;
  gap: 5px;
}

.mini-presets button {
  border: 0;
  background: transparent;
  padding: 0 2px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 600;
  color: var(--studio-muted);
}

.mini-presets button:hover {
  color: var(--studio-accent);
}

/* Word 风格紧凑图标工具条 */
.word-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px;
  border-radius: 11px;
  background: var(--studio-subtle);
  border: 1px solid var(--studio-control-border);
}

.word-btn-group {
  display: flex;
  align-items: center;
  gap: 3px;
}

.word-btn-group.is-align {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(4, 1fr);
}

.word-tool-btn {
  height: 30px;
  min-width: 34px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--studio-muted);
  display: inline-grid;
  place-items: center;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}

.word-tool-btn:hover {
  background: var(--studio-control-hover);
  color: var(--studio-text);
}

.word-tool-btn.is-on {
  background: var(--studio-accent-soft);
  border-color: rgba(200, 35, 44, 0.3);
  color: var(--studio-accent);
}

.advanced-box {
  border-top: 1px solid var(--studio-border);
  padding-top: 12px;
}

.advanced-section-title {
  font-size: 11.5px;
  font-weight: 700;
  color: var(--studio-muted);
  cursor: pointer;
}

.advanced-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-top: 10px;
}

.color-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.color-swatch {
  width: 34px !important;
  height: 36px !important;
  padding: 3px !important;
  flex-shrink: 0;
  cursor: pointer;
}

</style>
