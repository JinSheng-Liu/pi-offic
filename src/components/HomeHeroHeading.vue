<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import StudioMascot, { type MascotGaze, type MascotMood } from './StudioMascot.vue'

type HeroStage =
  | 'idle'
  | 'dragging-source'
  | 'dragging-reference'
  | 'ready-source'
  | 'ready-reference'
  | 'ready-both'
  | 'launching'

type AlignPhase = 'draft' | 'sweeping' | 'locked'

const props = withDefaults(
  defineProps<{
    isMobile?: boolean
    hasFile?: boolean
    hasReference?: boolean
    draggingSlot?: 'source' | 'reference' | null
    launching?: boolean
  }>(),
  {
    isMobile: false,
    hasFile: false,
    hasReference: false,
    draggingSlot: null,
    launching: false,
  },
)

const stage = computed<HeroStage>(() => {
  if (props.launching) return 'launching'
  if (props.draggingSlot === 'source') return 'dragging-source'
  if (props.draggingSlot === 'reference') return 'dragging-reference'
  if (props.hasFile && props.hasReference) return 'ready-both'
  if (props.hasFile) return 'ready-source'
  if (props.hasReference) return 'ready-reference'
  return 'idle'
})

const mascotGaze = computed<MascotGaze>(() => {
  if (props.draggingSlot === 'source') return 'left-down'
  if (props.draggingSlot === 'reference') return 'right-down'
  return 'auto'
})

const copy = computed(() => {
  switch (stage.value) {
    case 'launching':
      return {
        prefix: '正在为你',
        focus: '整理版面',
        spec: 'WORKING',
        mood: 'excited' as MascotMood,
      }
    case 'dragging-source':
      return {
        prefix: '松手，把文稿',
        focus: '交给文序',
        spec: 'DROP · 01',
        mood: 'eager' as MascotMood,
      }
    case 'dragging-reference':
      return {
        prefix: '松手，装入',
        focus: '排版样稿',
        spec: 'DROP · 02',
        mood: 'eager' as MascotMood,
      }
    case 'ready-both':
      return {
        prefix: '文稿与版式已',
        focus: '齐备就绪',
        spec: 'READY · 01+02',
        mood: 'happy' as MascotMood,
      }
    case 'ready-source':
      return {
        prefix: '稿件已入档，',
        focus: '随时开排',
        spec: 'READY · 01',
        mood: 'happy' as MascotMood,
      }
    case 'ready-reference':
      return {
        prefix: '版式已就位，',
        focus: '放入文稿',
        spec: 'SPEC · 02',
        mood: 'curious' as MascotMood,
      }
    default:
      return {
        prefix: '把文稿交给',
        focus: '文序',
        spec: '宋体 · 归序',
        mood: 'idle' as MascotMood,
      }
  }
})

// 明显但克制的“未排版活字草稿”偏移：先散后齐，一眼看清归序瞬间
const draftScatterPresets = [
  { x: '-2px', y: '-11px', r: '-7.5deg', s: '0.92' },
  { x: '1px', y: '9px', r: '6deg', s: '1.06' },
  { x: '-1px', y: '-8px', r: '5deg', s: '0.95' },
  { x: '2px', y: '10px', r: '-6.5deg', s: '1.05' },
  { x: '-1.5px', y: '-9px', r: '4.5deg', s: '0.94' },
  { x: '1.5px', y: '8px', r: '-5.5deg', s: '1.04' },
]

const focusScatterPresets = [
  { x: '-2px', y: '9px', r: '-5deg', s: '0.94' },
  { x: '2px', y: '-10px', r: '6.5deg', s: '1.07' },
  { x: '-1.5px', y: '8px', r: '-4.5deg', s: '0.95' },
  { x: '1.5px', y: '-8px', r: '5deg', s: '1.05' },
]

const headingRef = ref<HTMLElement | null>(null)
const titleRef = ref<HTMLElement | null>(null)
const phase = ref<AlignPhase>('locked')
const sweepTick = ref(0)

// 实时游标卡尺 + 磁吸字浪状态（仅在 pointerenter 时缓存一次坐标，pointermove 零重排）
const hoveringHeading = ref(false)
const caliperX = ref(0)
const caliperReadout = ref(0)
const glyphLifts = ref<number[]>([])

let cachedHeadingLeft = 0
let cachedHeadingWidth = 0
let cachedGlyphCenters: number[] = []
let phaseTimerA = 0
let phaseTimerB = 0

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

const prefixGlyphs = computed(() =>
  Array.from(copy.value.prefix).map((char, idx) => {
    const preset = draftScatterPresets[idx % draftScatterPresets.length]!
    return {
      char,
      globalIndex: idx,
      style: {
        '--dx': preset.x,
        '--dy': preset.y,
        '--dr': preset.r,
        '--ds': preset.s,
        '--stagger': `${idx * 56}ms`,
        '--lift': `${glyphLifts.value[idx] ?? 0}px`,
      },
    }
  }),
)

const focusGlyphs = computed(() => {
  const baseIdx = Array.from(copy.value.prefix).length
  return Array.from(copy.value.focus).map((char, idx) => {
    const preset = focusScatterPresets[idx % focusScatterPresets.length]!
    const gIdx = baseIdx + idx
    return {
      char,
      globalIndex: gIdx,
      style: {
        '--dx': preset.x,
        '--dy': preset.y,
        '--dr': preset.r,
        '--ds': preset.s,
        '--stagger': `${(baseIdx + idx) * 56 + 20}ms`,
        '--lift': `${glyphLifts.value[gIdx] ?? 0}px`,
      },
    }
  })
})

function clearPhaseTimers() {
  if (phaseTimerA) {
    clearTimeout(phaseTimerA)
    phaseTimerA = 0
  }
  if (phaseTimerB) {
    clearTimeout(phaseTimerB)
    phaseTimerB = 0
  }
}

/**
 * 播放两段式“草稿散落 → 朱砂卡尺左向右扫过逐字弹回基线 → 角标咔哒锁紧”编排。
 */
function playTypesetChoreography(draftHoldMs = 260) {
  if (prefersReducedMotion()) {
    phase.value = 'locked'
    return
  }
  clearPhaseTimers()
  phase.value = 'draft'
  sweepTick.value += 1

  phaseTimerA = window.setTimeout(() => {
    phase.value = 'sweeping'
    phaseTimerA = 0
    const totalGlyphs = Array.from(copy.value.prefix).length + Array.from(copy.value.focus).length
    const sweepTotalMs = Math.max(780, totalGlyphs * 56 + 520)
    phaseTimerB = window.setTimeout(() => {
      phase.value = 'locked'
      phaseTimerB = 0
    }, sweepTotalMs)
  }, draftHoldMs)
}

function measureHoverGeometry() {
  const head = headingRef.value
  const title = titleRef.value
  if (!head || !title) return
  const headRect = head.getBoundingClientRect()
  cachedHeadingLeft = headRect.left
  cachedHeadingWidth = headRect.width
  const nodes = title.querySelectorAll<HTMLElement>('.hero-glyph')
  cachedGlyphCenters = Array.from(nodes).map((node) => {
    const r = node.getBoundingClientRect()
    return r.left + r.width / 2
  })
}

function onHeadingEnter(event: PointerEvent) {
  if (props.isMobile || prefersReducedMotion()) return
  hoveringHeading.value = true
  measureHoverGeometry()
  onHeadingMove(event)
}

function onHeadingMove(event: PointerEvent) {
  if (!hoveringHeading.value || !cachedHeadingWidth) return
  const relX = Math.max(0, Math.min(cachedHeadingWidth, event.clientX - cachedHeadingLeft))
  caliperX.value = Number(relX.toFixed(1))
  caliperReadout.value = Math.round(relX)

  // 计算每个字距游标的水平距离，形成柔顺的活字磁吸波浪
  const radius = 64
  glyphLifts.value = cachedGlyphCenters.map((cx) => {
    const dist = Math.abs(event.clientX - cx)
    if (dist >= radius) return 0
    const t = Math.cos((dist / radius) * (Math.PI / 2))
    return Number((-5.2 * t * t).toFixed(2))
  })
}

function onHeadingLeave() {
  hoveringHeading.value = false
  glyphLifts.value = []
}

function replayOnClick() {
  glyphLifts.value = []
  playTypesetChoreography(210)
}

watch(stage, async (next, prev) => {
  if (next === prev) return
  glyphLifts.value = []
  if (!prefersReducedMotion()) {
    clearPhaseTimers()
    phase.value = 'draft'
  }
  await nextTick()
  if (hoveringHeading.value) measureHoverGeometry()
  // 拖拽态与装入态短停即扫线归序，干脆利落
  playTypesetChoreography(next.startsWith('dragging') ? 95 : 165)
})

onMounted(() => {
  if (!prefersReducedMotion()) {
    phase.value = 'draft'
  }
  // 首屏待字形就绪后立即演出一次清晰可见的“活字归序”
  requestAnimationFrame(() => {
    playTypesetChoreography(300)
  })
})

onUnmounted(() => {
  clearPhaseTimers()
})
</script>

<template>
  <div
    ref="headingRef"
    class="home-hero-heading"
    :class="[
      `is-stage-${stage}`,
      `is-phase-${phase}`,
      {
        'is-hovering': hoveringHeading,
        'is-dragging-active': Boolean(draggingSlot),
        'is-ready-active': hasFile || hasReference,
      },
    ]"
    title="点击重演活字归序排印"
    @pointerenter="onHeadingEnter"
    @pointermove="onHeadingMove"
    @pointerleave="onHeadingLeave"
    @click="replayOnClick"
  >
    <!-- 顶线与基线排印辅助尺（从中心向两侧拉出） -->
    <span class="hero-guide hero-guide-cap" aria-hidden="true" />
    <span class="hero-guide hero-guide-base" aria-hidden="true">
      <span class="hero-guide-metric">BASELINE · 0px</span>
    </span>

    <!-- 两段式归序演出时的朱砂垂直扫描卡尺 -->
    <span
      v-if="phase === 'sweeping'"
      :key="`sweep-${sweepTick}`"
      class="hero-caliper-sweep"
      aria-hidden="true"
    >
      <span class="hero-caliper-beam" />
      <span class="hero-caliper-badge">ALIGN</span>
    </span>

    <!-- 悬停时的实时跟随游标卡尺 -->
    <span
      class="hero-live-caliper"
      :class="{ 'is-visible': hoveringHeading && phase === 'locked' }"
      :style="{ transform: `translate3d(${caliperX}px, 0, 0)` }"
      aria-hidden="true"
    >
      <span class="hero-live-caliper-readout">X·{{ caliperReadout }}</span>
    </span>

    <StudioMascot
      :size="isMobile ? 33 : 40"
      :mood="copy.mood"
      :gaze="mascotGaze"
      :excited="launching"
    />

    <h1 ref="titleRef" class="home-hero-title">
      <span class="visually-hidden">{{ copy.prefix }}{{ copy.focus }}</span>
      <span class="hero-phrase-wrap" aria-hidden="true">
        <span class="hero-prefix-group">
          <span
            v-for="glyph in prefixGlyphs"
            :key="`${stage}-p-${glyph.globalIndex}`"
            class="hero-glyph-shell"
            :style="glyph.style"
          >
            <span class="hero-glyph">{{ glyph.char }}</span>
          </span>
        </span>

        <span class="hero-specimen">
          <span class="hero-crop hero-crop-tl" />
          <span class="hero-crop hero-crop-tr" />
          <span class="hero-crop hero-crop-bl" />
          <span class="hero-crop hero-crop-br" />
          <span class="hero-specimen-tag">{{ copy.spec }}</span>
          <span class="hero-specimen-text">
            <span
              v-for="glyph in focusGlyphs"
              :key="`${stage}-f-${glyph.globalIndex}`"
              class="hero-glyph-shell"
              :style="glyph.style"
            >
              <span class="hero-glyph">{{ glyph.char }}</span>
            </span>
          </span>
        </span>
      </span>
    </h1>
  </div>
</template>

<style scoped>
.home-hero-heading {
  --hero-guide-color: color-mix(in srgb, var(--studio-text) 16%, transparent);
  --hero-crop-color: color-mix(in srgb, var(--studio-accent) 48%, var(--studio-border-strong));
  /* 物理弹性过冲曲线（先落位略过冲再干脆定格，带 standard cubic-bezier 降级） */
  --hero-spring: linear(
    0,
    0.018 1.6%,
    0.072 3.5%,
    0.265 7.2%,
    0.885 18%,
    1.092 26.5%,
    1.115 31.2%,
    1.045 43%,
    0.985 57%,
    1.006 74%,
    1
  );

  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 18px 22px 14px;
  cursor: pointer;
  user-select: none;
}

/* ==================== 1. 排印顶线 / 基线辅助尺 ==================== */
.hero-guide {
  position: absolute;
  inset-inline: -18px;
  height: 1px;
  pointer-events: none;
  opacity: 0;
  transform: scaleX(0.35);
  transform-origin: center;
  background-image: repeating-linear-gradient(
    90deg,
    var(--hero-guide-color) 0 4px,
    transparent 4px 8px
  );
  mask-image: linear-gradient(90deg, transparent, black 12%, black 88%, transparent);
  transition:
    opacity 0.28s ease,
    transform 0.42s cubic-bezier(0.22, 1, 0.36, 1);
}

.hero-guide-cap {
  top: 16px;
}

.hero-guide-base {
  bottom: 12px;
}

.hero-guide-metric {
  position: absolute;
  right: 12px;
  bottom: 3px;
  font-family: var(--font-mono);
  font-size: 8.5px;
  font-weight: 500;
  letter-spacing: 0.08em;
  color: var(--studio-muted);
  opacity: 0.78;
  white-space: nowrap;
}

.home-hero-heading.is-hovering .hero-guide,
.home-hero-heading.is-dragging-active .hero-guide,
.home-hero-heading.is-phase-draft .hero-guide,
.home-hero-heading.is-phase-sweeping .hero-guide {
  opacity: 1;
  transform: scaleX(1);
}

.home-hero-heading.is-dragging-active,
.home-hero-heading.is-phase-sweeping {
  --hero-guide-color: color-mix(in srgb, var(--studio-accent) 36%, transparent);
}

/* ==================== 2. 朱砂垂直扫描卡尺（扫过即归序） ==================== */
.hero-caliper-sweep {
  position: absolute;
  inset-block: 10px 6px;
  left: 0;
  width: 100%;
  pointer-events: none;
  z-index: 6;
  overflow: visible;
}

.hero-caliper-beam {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: 1.5px;
  background: linear-gradient(
    180deg,
    transparent,
    var(--studio-accent) 18%,
    var(--studio-accent) 82%,
    transparent
  );
  box-shadow: -14px 0 18px 2px color-mix(in srgb, var(--studio-accent) 26%, transparent);
}

.hero-caliper-badge {
  position: absolute;
  bottom: -11px;
  right: calc(100% + 4px);
  font-family: var(--font-mono);
  font-size: 8px;
  font-weight: 600;
  letter-spacing: 0.1em;
  color: var(--studio-accent);
  white-space: nowrap;
}

/* ==================== 3. 悬停实时游标卡尺 ==================== */
.hero-live-caliper {
  position: absolute;
  top: 12px;
  bottom: 8px;
  left: 0;
  width: 1px;
  pointer-events: none;
  z-index: 5;
  opacity: 0;
  background: linear-gradient(
    180deg,
    transparent,
    color-mix(in srgb, var(--studio-accent) 55%, transparent) 22%,
    color-mix(in srgb, var(--studio-accent) 55%, transparent) 78%,
    transparent
  );
  transition: opacity 0.2s ease;
  will-change: transform;
}

.hero-live-caliper.is-visible {
  opacity: 1;
}

.hero-live-caliper-readout {
  position: absolute;
  bottom: -11px;
  left: 4px;
  font-family: var(--font-mono);
  font-size: 8px;
  font-weight: 500;
  letter-spacing: 0.05em;
  color: var(--studio-accent);
  opacity: 0.85;
  white-space: nowrap;
}

/* ==================== 4. 排印标题、逐字活字层与裁切角标 ==================== */
.home-hero-title {
  margin: 0;
  min-height: 1.42em;
  display: inline-flex;
  align-items: center;
  font-family: var(--font-serif-display);
  font-size: clamp(1.58rem, 1.32rem + 0.65vw, 2.08rem);
  font-weight: 600;
  letter-spacing: 0.015em;
  color: var(--studio-text);
  line-height: 1.28;
}

.hero-phrase-wrap {
  display: inline-flex;
  align-items: baseline;
  white-space: nowrap;
}

.hero-prefix-group,
.hero-specimen-text {
  display: inline-flex;
  align-items: baseline;
}

/* 外壳承载归序状态（草稿散落 → 扫线弹簧归位），内层承载悬停磁吸波浪 */
.hero-glyph-shell {
  display: inline-block;
  transform: translate3d(0, 0, 0) rotate(0deg) scale(1);
}

.hero-glyph {
  display: inline-block;
  transform: translate3d(0, var(--lift, 0px), 0);
  transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
  will-change: transform;
}

.hero-specimen {
  position: relative;
  display: inline-flex;
  align-items: baseline;
  margin-inline-start: 4px;
  padding: 2px 8px 3px;
  border-radius: 3px;
  transition: background-color 0.28s ease;
}

.home-hero-heading.is-hovering .hero-specimen,
.home-hero-heading.is-dragging-active .hero-specimen,
.home-hero-heading.is-phase-sweeping .hero-specimen {
  background-color: color-mix(in srgb, var(--studio-accent) 7.5%, transparent);
}

.hero-specimen-text {
  color: var(--studio-text);
  transition: color 0.24s ease;
}

.home-hero-heading.is-dragging-active .hero-specimen-text,
.home-hero-heading.is-stage-launching .hero-specimen-text {
  color: var(--studio-accent);
}

/* 四角排印裁切标 ⌜ ⌝ ⌞ ⌟ */
.hero-crop {
  position: absolute;
  width: 6px;
  height: 6px;
  pointer-events: none;
  border-color: var(--hero-crop-color);
  opacity: 0.78;
  transition:
    border-color 0.25s ease,
    opacity 0.25s ease,
    transform 0.46s cubic-bezier(0.22, 1, 0.36, 1);
}

.hero-crop-tl {
  top: 0;
  left: 0;
  border-top: 1.2px solid;
  border-left: 1.2px solid;
}

.hero-crop-tr {
  top: 0;
  right: 0;
  border-top: 1.2px solid;
  border-right: 1.2px solid;
}

.hero-crop-bl {
  bottom: 0;
  left: 0;
  border-bottom: 1.2px solid;
  border-left: 1.2px solid;
}

.hero-crop-br {
  bottom: 0;
  right: 0;
  border-bottom: 1.2px solid;
  border-right: 1.2px solid;
}

.home-hero-heading.is-hovering .hero-crop,
.home-hero-heading.is-dragging-active .hero-crop,
.home-hero-heading.is-ready-active .hero-crop,
.home-hero-heading.is-phase-sweeping .hero-crop {
  border-color: var(--studio-accent);
  opacity: 1;
}

.hero-specimen-tag {
  position: absolute;
  top: -13px;
  right: 2px;
  font-family: var(--font-mono);
  font-size: 8.5px;
  font-weight: 500;
  line-height: 1;
  letter-spacing: 0.06em;
  color: var(--studio-muted);
  opacity: 0.7;
  white-space: nowrap;
  pointer-events: none;
  transition:
    color 0.24s ease,
    opacity 0.24s ease,
    transform 0.35s cubic-bezier(0.22, 1, 0.36, 1);
}

.home-hero-heading.is-hovering .hero-specimen-tag,
.home-hero-heading.is-dragging-active .hero-specimen-tag,
.home-hero-heading.is-stage-launching .hero-specimen-tag,
.home-hero-heading.is-phase-sweeping .hero-specimen-tag {
  color: var(--studio-accent);
  opacity: 1;
}

.home-hero-heading.is-ready-active .hero-specimen-tag {
  color: var(--studio-success);
  opacity: 0.95;
}

/* ==================== 5. 空间动效编排（仅在 no-preference 启用） ==================== */
@media (prefers-reduced-motion: no-preference) {
  /* 阶段一（draft）：活字散落错位，四角裁切标大幅外张 */
  .home-hero-heading.is-phase-draft .hero-glyph-shell {
    transform: translate3d(var(--dx, 0px), var(--dy, 0px), 0) rotate(var(--dr, 0deg))
      scale(var(--ds, 1));
    opacity: 0.68;
    transition:
      transform 0.2s cubic-bezier(0.22, 1, 0.36, 1),
      opacity 0.16s ease;
  }

  .home-hero-heading.is-phase-draft .hero-crop-tl {
    transform: translate(-10px, -8px);
    opacity: 0.38;
  }
  .home-hero-heading.is-phase-draft .hero-crop-tr {
    transform: translate(10px, -8px);
    opacity: 0.38;
  }
  .home-hero-heading.is-phase-draft .hero-crop-bl {
    transform: translate(-10px, 8px);
    opacity: 0.38;
  }
  .home-hero-heading.is-phase-draft .hero-crop-br {
    transform: translate(10px, 8px);
    opacity: 0.38;
  }
  .home-hero-heading.is-phase-draft .hero-specimen-tag {
    transform: translateY(-4px);
    opacity: 0.35;
  }

  /* 阶段二（sweeping）：随朱砂卡尺从左向右逐字触发物理弹簧归位 + 裁切标咔哒夹紧 */
  .home-hero-heading.is-phase-sweeping .hero-glyph-shell {
    transform: translate3d(0, 0, 0) rotate(0deg) scale(1);
    opacity: 1;
    transition-property: transform, opacity;
    transition-duration: 0.66s, 0.24s;
    transition-delay: var(--stagger, 0ms), var(--stagger, 0ms);
    transition-timing-function: cubic-bezier(0.22, 1, 0.36, 1), ease-out;
    transition-timing-function: var(--hero-spring), ease-out;
  }

  .home-hero-heading.is-phase-sweeping .hero-crop {
    transition-property: transform, border-color, opacity;
    transition-duration: 0.56s, 0.25s, 0.25s;
    transition-delay: 300ms, 280ms, 280ms;
    transition-timing-function: cubic-bezier(0.22, 1, 0.36, 1), ease, ease;
    transition-timing-function: var(--hero-spring), ease, ease;
  }

  .home-hero-heading.is-phase-sweeping .hero-caliper-sweep {
    animation: hero-caliper-scan 0.58s cubic-bezier(0.32, 0.04, 0.22, 1) forwards;
  }

  @keyframes hero-caliper-scan {
    0% {
      transform: translate3d(16%, 0, 0);
      opacity: 0;
    }
    12% {
      opacity: 1;
    }
    84% {
      opacity: 1;
    }
    100% {
      transform: translate3d(96%, 0, 0);
      opacity: 0;
    }
  }

  /* 锁定态悬停：裁切标呼吸外扩 2px */
  .home-hero-heading.is-phase-locked.is-hovering .hero-crop-tl,
  .home-hero-heading.is-phase-locked.is-dragging-active .hero-crop-tl {
    transform: translate(-2px, -2px);
  }
  .home-hero-heading.is-phase-locked.is-hovering .hero-crop-tr,
  .home-hero-heading.is-phase-locked.is-dragging-active .hero-crop-tr {
    transform: translate(2px, -2px);
  }
  .home-hero-heading.is-phase-locked.is-hovering .hero-crop-bl,
  .home-hero-heading.is-phase-locked.is-dragging-active .hero-crop-bl {
    transform: translate(-2px, 2px);
  }
  .home-hero-heading.is-phase-locked.is-hovering .hero-crop-br,
  .home-hero-heading.is-phase-locked.is-dragging-active .hero-crop-br {
    transform: translate(2px, 2px);
  }
}

@media (max-width: 520px) {
  .home-hero-heading {
    gap: 10px;
    padding: 16px 8px 11px;
  }

  .hero-guide {
    inset-inline: 0;
  }

  .hero-guide-metric,
  .hero-live-caliper {
    display: none;
  }

  .hero-specimen {
    padding: 2px 6px 2px;
  }
}
</style>
