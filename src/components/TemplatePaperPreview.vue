<script setup lang="ts">
import { computed } from 'vue'
import type { TemplateDraft, TemplateRuleId, TextRuleId, TextTemplateRule } from '../layoutTemplates'
import { formatShortSize, resolveFontFamilyCss } from '../lib/template-presets'

const props = defineProps<{
  rules: TemplateDraft['rules']
  selected?: TemplateRuleId | 'automation'
  interactive?: boolean
  thumbnail?: boolean
}>()

const emit = defineEmits<{
  select: [target: TemplateRuleId | 'automation']
}>()

const twipsToMm = (val?: number, fallback = 25.4) =>
  val !== undefined ? Number(((val * 25.4) / 1440).toFixed(1)) : fallback

const isLandscape = computed(() => props.rules.page?.page?.orientation === 'landscape')

const pageWidthMm = computed(() =>
  twipsToMm(props.rules.page?.page?.widthTwips, isLandscape.value ? 297 : 210),
)
const pageHeightMm = computed(() =>
  twipsToMm(props.rules.page?.page?.heightTwips, isLandscape.value ? 210 : 297),
)

const marginMm = computed(() => ({
  top: twipsToMm(props.rules.page?.margins?.top, 25.4),
  right: twipsToMm(props.rules.page?.margins?.right, 31.7),
  bottom: twipsToMm(props.rules.page?.margins?.bottom, 25.4),
  left: twipsToMm(props.rules.page?.margins?.left, 31.7),
  gutter: twipsToMm(props.rules.page?.margins?.gutter, 0),
}))

const paperMaxWidthPx = computed(() =>
  Math.min(isLandscape.value ? 620 : 540, Math.round((960 * pageWidthMm.value) / pageHeightMm.value)),
)

// 真实 A4 宽度物理缩放（210mm = 595.28pt → 540px ≈ 0.907px/pt）
const ptToPxScale = computed(() => {
  const pageWidthPt = (pageWidthMm.value * 72) / 25.4
  return paperMaxWidthPx.value / pageWidthPt
})

const sheetStyle = computed(() => {
  const width = pageWidthMm.value
  const height = pageHeightMm.value
  const margin = (mm: number) => `calc(var(--paper-render-width) * ${mm / width})`
  return {
    aspectRatio: `${width} / ${height}`,
    '--paper-max-width': `${paperMaxWidthPx.value}px`,
    '--paper-top': margin(marginMm.value.top),
    '--paper-bottom': margin(marginMm.value.bottom),
    '--paper-left': margin(marginMm.value.left + marginMm.value.gutter),
    '--paper-right': margin(marginMm.value.right),
    '--paper-gutter-start': margin(marginMm.value.left),
    '--paper-gutter-width': margin(marginMm.value.gutter),
  }
})

const alignCssMap: Record<string, 'left' | 'center' | 'right' | 'justify'> = {
  Left: 'left',
  Centered: 'center',
  Right: 'right',
  Justified: 'justify',
}
const underlineCssMap = { Single: 'solid', Double: 'double', Dotted: 'dotted', Dash: 'dashed', Wave: 'wavy' } as const

function buildTextStyle(role: TextRuleId, defaults: { size: number; bold?: boolean; align?: string }) {
  const rule: TextTemplateRule | undefined = props.rules[role]
  const underline = rule?.font?.underline
  const sizePt = rule?.font?.size ?? defaults.size
  const scale = ptToPxScale.value
  const fontSizePx = Number((sizePt * scale).toFixed(1))
  const lineHeight =
    rule?.paragraph?.lineSpacing !== undefined
      ? `${Number((rule.paragraph.lineSpacing * scale).toFixed(1))}px`
      : rule?.paragraph?.lineSpacingMultiple !== undefined
        ? String(rule.paragraph.lineSpacingMultiple)
        : rule?.paragraph?.lineSpacingAtLeast !== undefined
          ? `${Math.max(fontSizePx * 1.18, rule.paragraph.lineSpacingAtLeast * scale).toFixed(1)}px`
          : '1.5'
  const indentPx =
    rule?.paragraph?.firstLineIndentChars !== undefined
      ? `${rule.paragraph.firstLineIndentChars}em`
      : rule?.paragraph?.firstLineIndent !== undefined
        ? `${Number((rule.paragraph.firstLineIndent * scale).toFixed(1))}px`
        : '0px'
  const marginTop =
    rule?.paragraph?.spaceBefore !== undefined
      ? `${Number((rule.paragraph.spaceBefore * scale).toFixed(1))}px`
      : role.startsWith('heading')
        ? '8px'
        : '0px'
  const marginBottom =
    rule?.paragraph?.spaceAfter !== undefined
      ? `${Number((rule.paragraph.spaceAfter * scale).toFixed(1))}px`
      : role === 'body'
        ? '6px'
        : '4px'

  return {
    fontFamily: resolveFontFamilyCss(rule?.font?.name, rule?.font?.latinName),
    fontSize: `${fontSizePx}px`,
    fontWeight:
      rule?.font?.bold === true ? 700 : rule?.font?.bold === false ? 400 : defaults.bold ? 600 : 400,
    fontStyle: rule?.font?.italic === true ? 'italic' : 'normal',
    color: rule?.font?.color || '#181715',
    textDecorationLine: underline && underline !== 'None' ? 'underline' : 'none',
    textDecorationStyle: underline && underline !== 'None' ? underlineCssMap[underline] : undefined,
    textAlign: (rule?.paragraph?.alignment && alignCssMap[rule.paragraph.alignment]) || defaults.align || 'left',
    textIndent: indentPx,
    marginTop,
    marginBottom,
    lineHeight,
    paddingLeft: rule?.paragraph?.leftIndent ? `${Math.round(rule.paragraph.leftIndent * scale)}px` : undefined,
    paddingRight: rule?.paragraph?.rightIndent ? `${Math.round(rule.paragraph.rightIndent * scale)}px` : undefined,
  } as Record<string, string | number | undefined>
}

const headingPrefix = computed(() => {
  if (props.rules.numbering?.scheme === 'chinese') {
    return { h1: '一、', h2: '（一）', h3: '1. ' }
  }
  if (props.rules.numbering?.scheme === 'decimal') return { h1: '1 ', h2: '1.1 ', h3: '1.1.1 ' }
  return { h1: '', h2: '', h3: '' }
})

const showTitle = computed(() => !props.thumbnail || Boolean(props.rules.title))
const showSubtitle = computed(() => !props.thumbnail && Boolean(props.rules.subtitle || props.selected === 'subtitle'))
const showEnglishTitle = computed(() => !props.thumbnail && Boolean(props.rules.englishTitle || props.selected === 'englishTitle'))
const showTableBlock = computed(() => !props.thumbnail)
const showFigureCaption = computed(() => !props.thumbnail && Boolean(props.rules.figureCaption || props.selected === 'figureCaption'))
const showReferences = computed(() => !props.thumbnail)
const thesisExamples = [
  ['chineseAbstractHeading', '摘  要', 16, true, 'center'],
  ['chineseAbstract', '本文围绕文档版式规范与受控排版方法展开说明，验证多层级样式的一致性效果。', 11, false, 'justify'],
  ['englishAbstractHeading', 'ABSTRACT', 16, true, 'center'],
  ['englishAbstract', 'This study presents a controllable OOXML typesetting workflow and validates formatting consistency.', 11, false, 'justify'],
] as const
const sectionHeadingExamples = [
  ['contentsHeading', '目  录'],
  ['figureListHeading', '插图清单'],
  ['tableListHeading', '表格清单'],
  ['referencesHeading', '参考文献'],
  ['acknowledgmentsHeading', '致  谢'],
  ['appendixHeading', '附  录'],
  ['researchRecordHeading', '攻读学位期间发表的学术论文与研究成果'],
] as const
const keywordExamples = [
  { label: 'chineseKeywordLabel', value: 'chineseKeywords', prefix: '关键词：', text: '版式规范；文档排版' },
  { label: 'englishKeywordLabel', value: 'englishKeywords', prefix: 'Keywords:', text: ' typesetting; documents' },
] as const

function pick(target: TemplateRuleId | 'automation', event: Event) {
  if (!props.interactive) return
  event.stopPropagation()
  emit('select', target)
}
</script>

<template>
  <div
    class="preview-stage"
    :class="{ 'is-thumbnail': thumbnail, 'is-landscape': isLandscape }"
  >
    <div
      class="preview-sheet"
      :class="{
        'is-interactive': interactive,
        'is-page-selected': interactive && selected === 'page',
      }"
      :style="sheetStyle"
      @click="interactive && emit('select', 'page')"
    >
      <!-- 克制的页边距虚线参考框（仅选中页面设置时显露柔和边距值） -->
      <div class="preview-margin-guide" aria-hidden="true">
        <div class="margin-guide-rect" />
        <template v-if="interactive && selected === 'page'">
          <div v-if="marginMm.gutter" class="margin-gutter" />
          <span class="margin-tag is-top">上 {{ marginMm.top }}mm</span>
          <span class="margin-tag is-bottom">下 {{ marginMm.bottom }}mm</span>
          <span class="margin-tag is-left">左 {{ marginMm.left }}mm</span>
          <span class="margin-tag is-right">右 {{ marginMm.right }}mm</span>
        </template>
      </div>

      <!-- 页眉 -->
      <div
        v-if="!thumbnail"
        class="preview-header-bar"
        :class="{ 'is-selected': interactive && selected === 'automation' }"
        @click="pick('automation', $event)"
      >
        <span>页眉{{ rules.furniture?.titlePage ? ' · 首页不同' : '' }}{{ rules.furniture?.evenAndOddHeaders ? ' · 奇偶页不同' : '' }}</span>
      </div>

      <div class="preview-content">
        <div
          v-if="showTitle"
          class="preview-block"
          :class="{ 'is-selected': interactive && selected === 'title' }"
          @click="pick('title', $event)"
        >
          <p :style="buildTextStyle('title', { size: 22, bold: true, align: 'center' })">
            文序文档排版规范示例
          </p>
        </div>

        <div
          v-if="showSubtitle"
          class="preview-block"
          :class="{ 'is-selected': interactive && selected === 'subtitle' }"
          @click="pick('subtitle', $event)"
        >
          <p :style="buildTextStyle('subtitle', { size: 15, align: 'center' })">
            2026 年度格式规范实时样张
          </p>
        </div>

        <div
          v-if="showEnglishTitle"
          class="preview-block"
          :class="{ 'is-selected': interactive && selected === 'englishTitle' }"
          @click="pick('englishTitle', $event)"
        >
          <p :style="buildTextStyle('englishTitle', { size: 16, bold: true, align: 'center' })">
            Controllable Document Typesetting Specification
          </p>
        </div>

        <div
          v-if="rules.abstract || selected === 'abstract'"
          class="preview-block"
          :class="{ 'is-selected': interactive && selected === 'abstract' }"
          @click="pick('abstract', $event)"
        >
          <p :style="buildTextStyle('abstract', { size: 11 })">本文介绍样式规范及排版方法，并通过示例核对其应用效果。</p>
        </div>

        <template v-for="[role, example, defaultSize, defaultBold, defaultAlign] in thesisExamples" :key="role">
          <div
            v-if="rules[role] || selected === role"
            class="preview-block"
            :class="{ 'is-selected': interactive && selected === role }"
            @click="pick(role, $event)"
          >
            <p :style="buildTextStyle(role, { size: defaultSize, bold: defaultBold, align: defaultAlign })">{{ example }}</p>
          </div>
        </template>

        <template v-for="[role, example] in sectionHeadingExamples" :key="role">
          <div
            v-if="selected === role"
            class="preview-block"
            :class="{ 'is-selected': interactive && selected === role }"
            @click="pick(role, $event)"
          >
            <p :style="buildTextStyle(role, { size: 16, bold: true, align: 'center' })">{{ example }}</p>
          </div>
        </template>

        <template v-for="example in keywordExamples" :key="example.label">
          <div
            v-if="rules[example.label] || rules[example.value] || selected === example.label || selected === example.value"
            class="preview-block"
            :class="{ 'is-selected': interactive && (selected === example.label || selected === example.value) }"
          >
            <p>
              <span :style="buildTextStyle(example.label, { size: 11, bold: true })" @click="pick(example.label, $event)">{{ example.prefix }}</span>
              <span :style="buildTextStyle(example.value, { size: 11 })" @click="pick(example.value, $event)">{{ example.text }}</span>
            </p>
          </div>
        </template>

        <div
          class="preview-block"
          :class="{ 'is-selected': interactive && selected === 'heading1' }"
          @click="pick('heading1', $event)"
        >
          <p :style="buildTextStyle('heading1', { size: 16, bold: true })">
            {{ headingPrefix.h1 }}研究背景与排版目标
          </p>
        </div>

        <div
          class="preview-block"
          :class="{ 'is-selected': interactive && selected === 'heading2' }"
          @click="pick('heading2', $event)"
        >
          <p :style="buildTextStyle('heading2', { size: 14, bold: true })">
            {{ headingPrefix.h2 }}统一格式规范的价值
          </p>
        </div>

        <div
          class="preview-block"
          :class="{ 'is-selected': interactive && selected === 'body' }"
          @click="pick('body', $event)"
        >
          <p :style="buildTextStyle('body', { size: 12, align: 'justify' })">
            在论文、研究报告与正式公文撰写中，统一中西文字体、字号层级、首行缩进与行距往往耗时费力。将常用规范保存为模板后，即可在对话中直接引用并一键套用。
          </p>
        </div>

        <div
          class="preview-block"
          :class="{ 'is-selected': interactive && selected === 'heading3' }"
          @click="pick('heading3', $event)"
        >
          <p :style="buildTextStyle('heading3', { size: 12, bold: true })">
            {{ headingPrefix.h3 }}结构保护与核验机制
          </p>
        </div>

        <div
          v-if="rules.heading4 || selected === 'heading4'"
          class="preview-block"
          :class="{ 'is-selected': interactive && selected === 'heading4' }"
          @click="pick('heading4', $event)"
        >
          <p :style="buildTextStyle('heading4', { size: 11, bold: true })">实施步骤与结果验证</p>
        </div>

        <div
          class="preview-block"
          :class="{ 'is-selected': interactive && selected === 'body' }"
          @click="pick('body', $event)"
        >
          <p :style="buildTextStyle('body', { size: 12, align: 'justify' })">
            在右侧调整字体、行距与段落间距，这里会按 A4 实际比例实时呈现排版效果。
          </p>
        </div>

        <div v-if="showTableBlock" class="preview-table-wrap">
          <div
            class="preview-block"
            :class="{ 'is-selected': interactive && selected === 'tableCaption' }"
            @click="pick('tableCaption', $event)"
          >
            <p :style="buildTextStyle('tableCaption', { size: 10.5, bold: true, align: 'center' })">
              表 1-1 常用文档样式参数对照
            </p>
          </div>
          <div
            class="preview-block"
            :class="{ 'is-selected': interactive && selected === 'tableText' }"
            @click="pick('tableText', $event)"
          >
            <table
              class="preview-sample-table"
              :class="{ 'is-three-line': rules.tableLayout?.threeLine }"
              :style="buildTextStyle('tableText', { size: 10.5, align: 'center' })"
            >
              <thead>
                <tr>
                  <th>样式层级</th>
                  <th>字体</th>
                  <th>字号</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>正文</td>
                  <td>{{ rules.body?.font?.name || '宋体' }}</td>
                  <td>{{ formatShortSize(rules.body?.font?.size ?? 12) }}</td>
                </tr>
                <tr>
                  <td>一级标题</td>
                  <td>{{ rules.heading1?.font?.name || '黑体' }}</td>
                  <td>{{ formatShortSize(rules.heading1?.font?.size ?? 16) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div
          v-if="showFigureCaption"
          class="preview-block preview-fig-caption"
          :class="{ 'is-selected': interactive && selected === 'figureCaption' }"
          @click="pick('figureCaption', $event)"
        >
          <p :style="buildTextStyle('figureCaption', { size: 10.5, align: 'center' })">
            图 1-1 文档结构与排版核验示意
          </p>
        </div>

        <div
          v-if="showReferences"
          class="preview-block preview-ref-block"
          :class="{ 'is-selected': interactive && selected === 'references' }"
          @click="pick('references', $event)"
        >
          <p :style="buildTextStyle('references', { size: 10.5, align: 'left' })">
            [1] GB/T 9704—2012, 党政机关公文格式[S]. 北京: 中国标准出版社, 2012.
          </p>
        </div>
      </div>

      <div
        v-if="!thumbnail || rules.pageNumbers"
        class="preview-footer"
        :class="{ 'is-selected': interactive && selected === 'automation' }"
        :style="{ textAlign: alignCssMap[rules.pageNumbers?.alignment || 'Centered'] || 'center' }"
        @click="pick('automation', $event)"
      >
        <span>{{ rules.pageNumbers ? '— 1 —' : '页脚' }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.preview-stage {
  width: 100%;
  container-type: inline-size;
  display: flex;
  justify-content: center;
  align-items: flex-start;
}

.preview-sheet {
  --paper-render-width: min(100cqw, var(--paper-max-width));
  position: relative;
  width: var(--paper-render-width);
  min-width: 0;
  min-height: 0;
  box-sizing: border-box;
  padding: var(--paper-top) var(--paper-right) var(--paper-bottom) var(--paper-left);
  overflow: hidden;
  background: #ffffff;
  color: #181715;
  border-radius: 4px;
  border: 1px solid rgba(17, 17, 20, 0.08);
  font-synthesis: weight style;
  box-shadow:
    0 1px 2px rgba(17, 17, 20, 0.04),
    0 10px 28px -10px rgba(17, 17, 20, 0.1);
  display: flex;
  flex-direction: column;
  transition: padding 0.2s var(--ease-paper);
  user-select: none;
}

.preview-sheet * {
  font-synthesis: weight style;
}

.preview-sheet.is-interactive {
  cursor: pointer;
}

.preview-margin-guide {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.margin-guide-rect {
  position: absolute;
  inset: var(--paper-top) var(--paper-right) var(--paper-bottom) var(--paper-left);
  border: 1px dashed transparent;
  transition:
    top 0.2s var(--ease-paper),
    right 0.2s var(--ease-paper),
    bottom 0.2s var(--ease-paper),
    left 0.2s var(--ease-paper),
    border-color 0.16s ease;
}

.margin-gutter {
  position: absolute;
  inset: var(--paper-top) auto var(--paper-bottom) var(--paper-gutter-start);
  width: var(--paper-gutter-width);
  background: rgba(17, 17, 20, 0.05);
}

.preview-sheet.is-interactive .margin-guide-rect {
  border-color: rgba(17, 17, 20, 0.06);
}

.preview-sheet.is-page-selected .margin-guide-rect {
  border-color: rgba(17, 17, 20, 0.28);
}

.margin-tag {
  position: absolute;
  font-family: var(--font-mono);
  font-size: 9px;
  color: #6e6c68;
  background: rgba(255, 255, 255, 0.92);
  padding: 1px 4px;
  border-radius: 3px;
  white-space: nowrap;
}

.margin-tag.is-top { top: 6px; left: 50%; transform: translateX(-50%); }
.margin-tag.is-bottom { bottom: 6px; left: 50%; transform: translateX(-50%); }
.margin-tag.is-left { left: 5px; top: 50%; transform: translateY(-50%); }
.margin-tag.is-right { right: 5px; top: 50%; transform: translateY(-50%); }

.preview-header-bar {
  position: relative;
  margin: -10px 0 10px;
  padding-bottom: 3px;
  border-bottom: 0.75px solid #eceae4;
  font-size: 8.5px;
  color: #9e9a90;
  text-align: right;
  transition: color 0.14s ease, background 0.14s ease;
}

.preview-sheet.is-interactive .preview-header-bar:hover,
.preview-header-bar.is-selected {
  color: #181715;
  background: rgba(17, 17, 20, 0.04);
}

.preview-content {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  clip-path: inset(-4px -12px 0 -12px);
}

/* 极克制的 Notion/飞书风格段落选中反馈：不挤压正文宽度，在页边留白处显示 2px 细指示线 */
.preview-block {
  position: relative;
  z-index: 0;
}

.preview-block::before {
  content: '';
  position: absolute;
  inset: -1px -6px -1px -8px;
  border-radius: 3px;
  border-left: 2px solid transparent;
  background: transparent;
  pointer-events: none;
  z-index: -1;
  transition: background 0.14s ease, border-color 0.14s ease;
}

.preview-sheet.is-interactive .preview-block:hover::before {
  background: rgba(17, 17, 20, 0.035);
}

.preview-block.is-selected::before {
  background: rgba(184, 58, 46, 0.05);
  border-left-color: #b83a2e;
}

.preview-block p {
  margin: 0;
  word-break: break-word;
}

.preview-table-wrap {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.preview-sample-table {
  width: 100%;
  border-collapse: collapse;
}

.preview-sample-table th,
.preview-sample-table td {
  border: 1px solid #c4c1b8;
  padding: 3px 8px;
}

.preview-sample-table.is-three-line th,
.preview-sample-table.is-three-line td {
  border: 0;
}

.preview-sample-table.is-three-line thead tr {
  border-top: 1.5px solid #181715;
  border-bottom: 0.9px solid #181715;
}

.preview-sample-table.is-three-line tbody tr:last-child {
  border-bottom: 1.5px solid #181715;
}

.preview-fig-caption {
  margin-top: 8px;
}

.preview-ref-block {
  margin-top: 10px;
  padding-top: 7px;
  border-top: 0.75px solid #eceae4;
}

.preview-footer {
  margin-top: auto;
  padding-top: 8px;
  font-size: 9.5px;
  color: #8c8880;
  border-radius: 3px;
  transition: color 0.14s ease, background 0.14s ease;
}

.preview-sheet.is-interactive .preview-footer:hover,
.preview-footer.is-selected {
  color: #181715;
  background: rgba(17, 17, 20, 0.04);
}

/* 缩略图模式（供首页文件夹引用模板时使用） */
.preview-stage.is-thumbnail {
  width: 100%;
  height: 100%;
  overflow: hidden;
  align-items: flex-start;
  justify-content: flex-start;
}

.preview-stage.is-thumbnail .preview-sheet {
  --paper-render-width: var(--paper-max-width);
  border: 0;
  border-radius: 0;
  box-shadow: none;
  transform: scale(var(--thumb-scale, 0.52));
  transform-origin: top left;
  flex-shrink: 0;
}
</style>
