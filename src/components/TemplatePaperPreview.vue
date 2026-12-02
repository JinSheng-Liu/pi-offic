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

const sheetStyle = computed(() => {
  const width = pageWidthMm.value
  const height = pageHeightMm.value
  const margin = (mm: number) => `calc(var(--paper-render-width) * ${mm / width})`
  return {
    aspectRatio: `${width} / ${height}`,
    '--paper-max-width': `${Math.min(isLandscape.value ? 620 : 540, 960 * width / height)}px`,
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
  // 540px 虚拟纸页相对 A4(595pt) 缩放约 0.907x，再略微放大保持屏幕清晰可读
  const fontSizePx = Number((sizePt * 1.12).toFixed(1))
  const lineHeight =
    rule?.paragraph?.lineSpacing !== undefined
      ? `${Number((rule.paragraph.lineSpacing * 1.12).toFixed(1))}px`
      : rule?.paragraph?.lineSpacingMultiple !== undefined
        ? String(rule.paragraph.lineSpacingMultiple)
        : rule?.paragraph?.lineSpacingAtLeast !== undefined
          ? `${Math.max(fontSizePx * 1.2, rule.paragraph.lineSpacingAtLeast * 1.12)}px`
          : '1.55'
  const indentPx = rule?.paragraph?.firstLineIndentChars !== undefined
      ? String(rule.paragraph.firstLineIndentChars) + 'em'
      : rule?.paragraph?.firstLineIndent !== undefined
      ? `${Number((rule.paragraph.firstLineIndent * 1.12).toFixed(1))}px`
      : '0px'
  const marginTop =
    rule?.paragraph?.spaceBefore !== undefined
      ? `${Number((rule.paragraph.spaceBefore * 1.05).toFixed(1))}px`
      : role.startsWith('heading')
        ? '10px'
        : '0px'
  const marginBottom =
    rule?.paragraph?.spaceAfter !== undefined
      ? `${Number((rule.paragraph.spaceAfter * 1.05).toFixed(1))}px`
      : role === 'body'
        ? '6px'
        : '5px'

  return {
    fontFamily: resolveFontFamilyCss(rule?.font?.name, rule?.font?.latinName),
    fontSize: `${fontSizePx}px`,
    fontWeight:
      rule?.font?.bold === true ? 700 : rule?.font?.bold === false ? 400 : defaults.bold ? 500 : 400,
    fontStyle: rule?.font?.italic === true ? 'italic' : 'normal',
    color: rule?.font?.color || '#181715',
    textDecorationLine: underline && underline !== 'None' ? 'underline' : 'none',
    textDecorationStyle: underline && underline !== 'None' ? underlineCssMap[underline] : undefined,
    textAlign: (rule?.paragraph?.alignment && alignCssMap[rule.paragraph.alignment]) || defaults.align || 'left',
    textIndent: indentPx,
    marginTop,
    marginBottom,
    lineHeight,
    paddingLeft: rule?.paragraph?.leftIndent ? `${Math.round(rule.paragraph.leftIndent * 1.1)}px` : undefined,
    paddingRight: rule?.paragraph?.rightIndent ? `${Math.round(rule.paragraph.rightIndent * 1.1)}px` : undefined,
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
const showSubtitle = computed(() => !props.thumbnail || Boolean(props.rules.subtitle))
const showTableBlock = computed(() => !props.thumbnail)
const showFigureCaption = computed(() => !props.thumbnail)
const showReferences = computed(() => !props.thumbnail)
const thesisExamples = [
  ['chineseAbstract', '本文介绍研究方法，并总结主要结果。'],
  ['englishAbstract', 'This study describes the method and summarizes the findings.'],
] as const
const keywordExamples = [
  { label: 'chineseKeywordLabel', value: 'chineseKeywords', prefix: '关键词：', text: '排版；文档' },
  { label: 'englishKeywordLabel', value: 'englishKeywords', prefix: 'Keywords:', text: ' typography; documents' },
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
      <!-- 精确对应真实页边距的辅助虚线框 -->
      <div class="preview-margin-guide" aria-hidden="true">
        <div class="margin-guide-rect" />
        <template v-if="interactive && selected === 'page'">
          <div v-if="marginMm.gutter" class="margin-gutter" />
          <span class="margin-tag is-top">上 {{ marginMm.top }}mm</span>
          <span class="margin-tag is-bottom">下 {{ marginMm.bottom }}mm</span>
          <span class="margin-tag is-left">左 {{ marginMm.left }}mm<template v-if="marginMm.gutter"> + 装订线 {{ marginMm.gutter }}mm</template></span>
          <span class="margin-tag is-right">右 {{ marginMm.right }}mm</span>
        </template>
      </div>

      <!-- 页眉示例（交互模式下始终可见可点） -->
      <div
        v-if="!thumbnail"
        class="preview-header-bar"
        :class="{ 'is-selected': interactive && selected === 'automation' }"
        @click="pick('automation', $event)"
      >
        <span>页眉区域{{ rules.furniture?.titlePage ? ' · 首页不同' : '' }}{{ rules.furniture?.evenAndOddHeaders ? ' · 奇偶页不同' : '' }}</span>
      </div>

      <div class="preview-content">
        <!-- 文档标题 / 副标题（配置或选中时出现） -->
        <div
          v-if="showTitle"
          class="preview-block"
          :class="{ 'is-selected': interactive && selected === 'title' }"
          @click="pick('title', $event)"
        >
          <p :style="buildTextStyle('title', { size: 22, bold: true, align: 'center' })">
            文序智能排版规范示例文档
          </p>
        </div>

        <div
          v-if="showSubtitle"
          class="preview-block"
          :class="{ 'is-selected': interactive && selected === 'subtitle' }"
          @click="pick('subtitle', $event)"
        >
          <p :style="buildTextStyle('subtitle', { size: 15, align: 'center' })">
            2026 年度格式模板实时预览样张
          </p>
        </div>

        <div
          v-if="rules.abstract || selected === 'abstract'"
          class="preview-block"
          :class="{ 'is-selected': interactive && selected === 'abstract' }"
          @click="pick('abstract', $event)"
        >
          <p :style="buildTextStyle('abstract', { size: 11 })">本文介绍样式规范及排版方法，并通过实例核对其应用效果。</p>
        </div>

        <template v-for="[role, example] in thesisExamples" :key="role">
          <div v-if="rules[role] || selected === role" class="preview-block"
            :class="{ 'is-selected': interactive && selected === role }" @click="pick(role, $event)">
            <p :style="buildTextStyle(role, { size: 11 })">{{ example }}</p>
          </div>
        </template>
        <template v-for="example in keywordExamples" :key="example.label">
          <div v-if="rules[example.label] || rules[example.value] || selected === example.label || selected === example.value"
            class="preview-block" :class="{ 'is-selected': interactive && (selected === example.label || selected === example.value) }">
            <p>
              <span :style="buildTextStyle(example.label, { size: 11, bold: true })" @click="pick(example.label, $event)">{{ example.prefix }}</span>
              <span :style="buildTextStyle(example.value, { size: 11 })" @click="pick(example.value, $event)">{{ example.text }}</span>
            </p>
          </div>
        </template>

        <!-- 一级标题 -->
        <div
          class="preview-block"
          :class="{ 'is-selected': interactive && selected === 'heading1' }"
          @click="pick('heading1', $event)"
        >
          <p :style="buildTextStyle('heading1', { size: 16, bold: true })">
            {{ headingPrefix.h1 }}研究背景与排版目标
          </p>
        </div>

        <!-- 二级标题 -->
        <div
          class="preview-block"
          :class="{ 'is-selected': interactive && selected === 'heading2' }"
          @click="pick('heading2', $event)"
        >
          <p :style="buildTextStyle('heading2', { size: 14, bold: true })">
            {{ headingPrefix.h2 }}统一格式规范的价值
          </p>
        </div>

        <!-- 正文段落 1 -->
        <div
          class="preview-block"
          :class="{ 'is-selected': interactive && selected === 'body' }"
          @click="pick('body', $event)"
        >
          <p :style="buildTextStyle('body', { size: 12, align: 'justify' })">
            在日常论文、研究报告与正式公文撰写中，统一中西文字体、字号层级、首行缩进与行距往往耗时费力。将常用规范保存为命名模板后，即可在对话中直接引用并一键受控应用。
          </p>
        </div>

        <!-- 三级标题 -->
        <div
          class="preview-block"
          :class="{ 'is-selected': interactive && selected === 'heading3' }"
          @click="pick('heading3', $event)"
        >
          <p :style="buildTextStyle('heading3', { size: 12, bold: true })">
            {{ headingPrefix.h3 }}结构保护与核验机制
          </p>
        </div>

        <div v-if="rules.heading4 || selected === 'heading4'" class="preview-block"
          :class="{ 'is-selected': interactive && selected === 'heading4' }" @click="pick('heading4', $event)">
          <p :style="buildTextStyle('heading4', { size: 11, bold: true })">实施步骤与结果验证</p>
        </div>

        <!-- 正文段落 2 -->
        <div
          class="preview-block"
          :class="{ 'is-selected': interactive && selected === 'body' }"
          @click="pick('body', $event)"
        >
          <p :style="buildTextStyle('body', { size: 12, align: 'justify' })">
            应用模板时系统会自动跳过封面、目录与受保护区域，仅修改不合规的段落属性，并保留可随时撤销的版本快照，保证原文内容与结构完整。
          </p>
        </div>

        <!-- 表格及表题（配置或选中时出现） -->
        <div v-if="showTableBlock && !thumbnail" class="preview-table-wrap">
          <div
            class="preview-block"
            :class="{ 'is-selected': interactive && selected === 'tableCaption' }"
            @click="pick('tableCaption', $event)"
          >
            <p :style="buildTextStyle('tableCaption', { size: 10.5, bold: true, align: 'center' })">
              表 1-1 常用文档排版参数对照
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

        <!-- 示意插图 + 图题（交互模式下始终可见） -->
        <div v-if="showFigureCaption" class="preview-figure-wrap">
          <div class="preview-figure-box" aria-hidden="true">
            <span class="fig-bar" style="width: 36%" />
            <span class="fig-bar is-accent" style="width: 58%" />
            <span class="fig-bar" style="width: 44%" />
          </div>
          <div
            class="preview-block"
            :class="{ 'is-selected': interactive && selected === 'figureCaption' }"
            @click="pick('figureCaption', $event)"
          >
            <p :style="buildTextStyle('figureCaption', { size: 10.5, align: 'center' })">
              图 1-1 模板执行与回读核验流程示意图
            </p>
          </div>
        </div>

        <!-- 参考文献（交互模式下始终可见） -->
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

      <!-- 页脚页码预览（交互模式下始终可见可点） -->
      <div
        v-if="!thumbnail || rules.pageNumbers"
        class="preview-footer"
        :class="{ 'is-selected': interactive && selected === 'automation' }"
        :style="{ textAlign: alignCssMap[rules.pageNumbers?.alignment || 'Centered'] || 'center' }"
        @click="pick('automation', $event)"
      >
        <span>{{ rules.pageNumbers ? '— 1 —' : '页脚区域' }}</span>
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
  border-radius: 6px;
  font-synthesis: weight style;
  box-shadow:
    0 12px 36px rgba(20, 20, 19, 0.1),
    0 2px 8px rgba(20, 20, 19, 0.05);
  display: flex;
  flex-direction: column;
  transition: padding 0.22s var(--ease-paper), box-shadow 0.2s ease;
  user-select: none;
}

.preview-sheet * {
  font-synthesis: weight style;
}

.preview-sheet.is-interactive {
  cursor: pointer;
}

.preview-sheet.is-page-selected {
  box-shadow:
    0 0 0 2px var(--studio-accent),
    0 14px 38px rgba(200, 35, 44, 0.12);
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
  border-radius: 2px;
  transition:
    top 0.22s var(--ease-paper),
    right 0.22s var(--ease-paper),
    bottom 0.22s var(--ease-paper),
    left 0.22s var(--ease-paper),
    border-color 0.18s ease;
}

.margin-gutter {
  position: absolute;
  inset: var(--paper-top) auto var(--paper-bottom) var(--paper-gutter-start);
  width: var(--paper-gutter-width);
  background: rgb(200 35 44 / 8%);
}

.preview-sheet.is-interactive .margin-guide-rect {
  border-color: rgba(20, 20, 19, 0.08);
}

.preview-sheet.is-page-selected .margin-guide-rect {
  border-color: rgba(200, 35, 44, 0.45);
}

.preview-header-bar {
  position: relative;
  margin: -10px 0 12px;
  padding-bottom: 4px;
  border-bottom: 0.75px solid #e7e4dc;
  font-size: 9.5px;
  color: #9e9a90;
  text-align: right;
  border-radius: 3px;
  transition: color 0.15s ease, border-color 0.15s ease, background 0.15s ease;
}

.preview-sheet.is-interactive .preview-header-bar:hover,
.preview-header-bar.is-selected {
  color: var(--studio-accent);
  border-bottom-color: rgba(200, 35, 44, 0.4);
  background: rgba(200, 35, 44, 0.03);
}

.margin-tag {
  position: absolute;
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 600;
  color: var(--studio-accent);
  background: rgba(252, 236, 238, 0.94);
  padding: 1px 6px;
  border-radius: 999px;
}

.margin-tag.is-top { top: 6px; left: 50%; transform: translateX(-50%); }
.margin-tag.is-bottom { bottom: 6px; left: 50%; transform: translateX(-50%); }
.margin-tag.is-left { left: 6px; top: 50%; transform: translateY(-50%); }
.margin-tag.is-right { right: 6px; top: 50%; transform: translateY(-50%); }

.preview-content {
  position: relative;
  flex: 1;
  display: flex;
  flex-direction: column;
}

.preview-block {
  position: relative;
  border-radius: 4px;
  outline: 1.5px solid transparent;
  outline-offset: 3px;
  transition: outline-color 0.15s ease, background 0.15s ease;
}

.preview-sheet.is-interactive .preview-block:hover {
  outline-color: rgba(200, 35, 44, 0.28);
  background: rgba(200, 35, 44, 0.025);
}

.preview-block.is-selected {
  outline-color: var(--studio-accent) !important;
  background: rgba(200, 35, 44, 0.045) !important;
}

.preview-block p {
  margin: 0;
  word-break: break-word;
}

.preview-table-wrap {
  margin-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.preview-sample-table {
  width: 100%;
  border-collapse: collapse;
}

.preview-sample-table th,
.preview-sample-table td {
  border: 1px solid #b5b2aa;
  padding: 4px 8px;
}

.preview-sample-table.is-three-line th,
.preview-sample-table.is-three-line td {
  border: 0;
}

.preview-sample-table.is-three-line thead tr {
  border-top: 1.8px solid #181715;
  border-bottom: 1px solid #181715;
}

.preview-sample-table.is-three-line tbody tr:last-child {
  border-bottom: 1.8px solid #181715;
}

.preview-figure-wrap {
  margin-top: 12px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
}

.preview-figure-box {
  width: 62%;
  height: 44px;
  border-radius: 5px;
  border: 1px dashed #d6d2c9;
  background: #f8f7f4;
  padding: 8px 14px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 5px;
}

.fig-bar {
  display: block;
  height: 4px;
  border-radius: 2px;
  background: #d8d4cb;
}

.fig-bar.is-accent {
  background: rgba(200, 35, 44, 0.32);
}

.preview-ref-block {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 0.75px dashed #e6e3db;
}

.preview-footer {
  margin-top: auto;
  padding-top: 16px;
  font-size: 11px;
  color: #7c7870;
  border-radius: 4px;
  transition: color 0.15s ease, background 0.15s ease;
}

.preview-sheet.is-interactive .preview-footer:hover,
.preview-footer.is-selected {
  color: var(--studio-accent);
  background: rgba(200, 35, 44, 0.04);
}

/* 画廊微缩样张模式（无最小字号放大问题） */
.preview-stage.is-thumbnail {
  width: 100%;
  height: 100%;
  overflow: hidden;
  align-items: flex-start;
  justify-content: flex-start;
}

.preview-stage.is-thumbnail .preview-sheet {
  --paper-render-width: var(--paper-max-width);
  border-radius: 0;
  box-shadow: none;
  transform: scale(var(--thumb-scale, 0.32));
  transform-origin: top left;
  flex-shrink: 0;
}
</style>
