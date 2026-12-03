<script lang="ts">
export const THEME_TOGGLE_VARIANTS = ['sun-moon', 'pill', 'switch', 'orb'] as const
export type ThemeToggleVariant = (typeof THEME_TOGGLE_VARIANTS)[number]
export type ThemeToggleValue = 'light' | 'dark' | 'system'
export type ThemeToggleSize = 'sm' | 'md' | 'lg'
</script>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useId, type Component } from 'vue'
import { Monitor, Moon, Sun } from '@lucide/vue'

interface SizeConfig {
  glyph: number
  icon: number
  knob: number
  orb: number
  pad: number
  segmentHeight: number
  segmentPadX: number
  fontSize: number
}

const SIZES: Record<ThemeToggleSize, SizeConfig> = {
  sm: {
    glyph: 42,
    icon: 14,
    knob: 26,
    orb: 58,
    pad: 3,
    segmentHeight: 32,
    segmentPadX: 12,
    fontSize: 12,
  },
  md: {
    glyph: 58,
    icon: 16,
    knob: 34,
    orb: 82,
    pad: 4,
    segmentHeight: 40,
    segmentPadX: 16,
    fontSize: 14,
  },
  lg: {
    glyph: 74,
    icon: 20,
    knob: 44,
    orb: 104,
    pad: 5,
    segmentHeight: 44,
    segmentPadX: 20,
    fontSize: 14,
  },
}

interface OptionEntry {
  value: ThemeToggleValue
  label: string
  zhLabel: string
  icon: Component
}

const THEME_OPTIONS: OptionEntry[] = [
  { value: 'light', label: 'Light', zhLabel: '浅色模式', icon: Sun },
  { value: 'dark', label: 'Dark', zhLabel: '深色模式', icon: Moon },
  { value: 'system', label: 'System', zhLabel: '跟随系统', icon: Monitor },
]

// Variant 1 — sun-moon: exact SmoothUI geometry & carving mask coordinates
const VIEWBOX = 24
const CENTER = 12
const RAY_ANGLES = [0, 45, 90, 135, 180, 225, 270, 315] as const
const RAY_INNER = 7.3
const RAY_OUTER = 10.3
const RAY_STAGGER_MS = 25
const RAY_WIDTH = 1.7
const RAY_RETRACTED_SCALE = 0.12

const MASK_STATE: Record<ThemeToggleValue, { cx: number; cy: number; r: number }> = {
  light: { cx: 38, cy: 4, r: 9 },
  dark: { cx: 17.6, cy: 8, r: 8.6 },
  system: { cx: 52, cy: 12, r: 40 },
}

const DISC_RADIUS: Record<ThemeToggleValue, number> = {
  light: 5,
  dark: 8.2,
  system: 7,
}

const RAY_ROTATION: Record<ThemeToggleValue, number> = {
  light: 0,
  dark: 60,
  system: 30,
}

// Variant 3 — switch: crisp gallery-white to obsidian track matching 文序 studio theme
const TRACK_LAYERS: Record<ThemeToggleValue, string> = {
  light: 'linear-gradient(180deg, #f5f5f7 0%, #e9e9ee 56%, #dcdce2 100%)',
  dark: 'linear-gradient(180deg, #2b2b2f 0%, #1b1b1e 55%, #101012 100%)',
  system:
    'linear-gradient(102deg, #f3f3f6 0%, #e4e4ea 36%, #28282c 64%, #121214 100%)',
}

const TRACK_LAYER_ORDER: ThemeToggleValue[] = ['light', 'dark', 'system']

const STAR_POSITIONS = [
  { left: 0.14, size: 2, top: 0.26 },
  { left: 0.29, size: 2, top: 0.64 },
  { left: 0.45, size: 2, top: 0.22 },
  { left: 0.58, size: 2, top: 0.7 },
  { left: 0.72, size: 2, top: 0.36 },
  { left: 0.86, size: 2, top: 0.58 },
] as const

// Variant 4 — orb: exact SmoothUI sphere gradients, specular & craters
const ORB_BODY: Record<ThemeToggleValue, string> = {
  light:
    'radial-gradient(circle at 34% 28%, #fffbeb 0%, #fde68a 24%, #fbbf24 54%, #ea580c 86%, #9a3412 100%)',
  dark:
    'radial-gradient(circle at 32% 26%, #a8b6cd 0%, #64748b 20%, #334155 52%, #0f172a 82%, #020617 100%)',
  system:
    'radial-gradient(circle at 50% 24%, #fef3c7 0%, #fbbf24 30%, #64748b 56%, #1e293b 84%, #020617 100%)',
}

const ORB_LAYER_ORDER: ThemeToggleValue[] = ['light', 'dark', 'system']

const SPECULAR: Record<ThemeToggleValue, { opacity: number; x: number; y: number }> = {
  light: { opacity: 0.92, x: 0.17, y: 0.11 },
  dark: { opacity: 0.3, x: 0.58, y: 0.2 },
  system: { opacity: 0.62, x: 0.38, y: 0.09 },
}

const CRATERS = [
  { left: 0.5, size: 0.2, top: 0.3 },
  { left: 0.28, size: 0.13, top: 0.58 },
  { left: 0.6, size: 0.1, top: 0.66 },
] as const

const props = withDefaults(
  defineProps<{
    /** Controlled theme value */
    theme?: ThemeToggleValue
    /** Default theme for uncontrolled usage */
    defaultTheme?: ThemeToggleValue
    /** Visual treatment of the control */
    variant?: ThemeToggleVariant
    /** Size preset matching SmoothUI */
    size?: ThemeToggleSize
    /** Optional SVG glyph pixel override for compact toolbars (sun-moon) */
    glyphSize?: number
    /** Whether to include a third "system" option */
    showSystem?: boolean
    /** Optional visible caption above control */
    label?: string
    /** Custom accessible label */
    ariaLabel?: string
    /** Disabled state */
    disabled?: boolean
  }>(),
  {
    theme: undefined,
    defaultTheme: 'light',
    variant: 'sun-moon',
    size: 'md',
    glyphSize: undefined,
    showSystem: false,
    label: '',
    ariaLabel: '',
    disabled: false,
  },
)

const emit = defineEmits<{
  'update:theme': [value: ThemeToggleValue]
  themeChange: [value: ThemeToggleValue]
}>()

const rawId = useId()
const uid = rawId.replace(/[^a-zA-Z0-9_-]/g, '')
const maskId = `theme-toggle-mask-${uid}`

const mounted = ref(false)
const reducedMotion = ref(false)
let motionMedia: MediaQueryList | null = null

function updateMotionPref(event?: MediaQueryListEvent) {
  reducedMotion.value = event ? event.matches : Boolean(motionMedia?.matches)
}

onMounted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    motionMedia = window.matchMedia('(prefers-reduced-motion: reduce)')
    reducedMotion.value = motionMedia.matches
    motionMedia.addEventListener?.('change', updateMotionPref)
  }
  mounted.value = true
})

onUnmounted(() => {
  motionMedia?.removeEventListener?.('change', updateMotionPref)
})

const canAnimate = computed(() => mounted.value && !reducedMotion.value)

const internalTheme = ref<ThemeToggleValue>(props.defaultTheme)
const isControlled = computed(() => props.theme !== undefined)
const rawTheme = computed<ThemeToggleValue>(() =>
  isControlled.value ? props.theme! : internalTheme.value,
)

const options = computed<OptionEntry[]>(() =>
  props.showSystem ? THEME_OPTIONS : THEME_OPTIONS.slice(0, 2),
)

const activeTheme = computed<ThemeToggleValue>(() =>
  !props.showSystem && rawTheme.value === 'system' ? 'light' : rawTheme.value,
)

const selectedIndex = computed(() => {
  const idx = options.value.findIndex((opt) => opt.value === activeTheme.value)
  return idx >= 0 ? idx : 0
})

const selectedOption = computed(() => options.value[selectedIndex.value]!)
const nextOption = computed(
  () => options.value[(selectedIndex.value + 1) % options.value.length]!,
)
const isDark = computed(() => activeTheme.value === 'dark')

const sizeConfig = computed(() => SIZES[props.size])
const effectiveGlyphSize = computed(() => props.glyphSize ?? sizeConfig.value.glyph)

const trackWidth = computed(
  () => sizeConfig.value.knob * options.value.length + sizeConfig.value.pad * 2,
)
const trackHeight = computed(
  () => sizeConfig.value.knob + sizeConfig.value.pad * 2,
)

const optionRefs = ref<(HTMLButtonElement | null)[]>([])

function registerOptionRef(index: number, el: unknown) {
  optionRefs.value[index] = el instanceof HTMLButtonElement ? el : null
}

function selectTheme(next: ThemeToggleValue) {
  if (props.disabled) return
  if (!isControlled.value) {
    internalTheme.value = next
  }
  emit('update:theme', next)
  emit('themeChange', next)
}

function step(delta: number) {
  const list = options.value
  const nextIndex = (selectedIndex.value + delta + list.length) % list.length
  selectTheme(list[nextIndex]!.value)
}

function handleCycleKeyDown(event: KeyboardEvent) {
  if (props.disabled) return
  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
    event.preventDefault()
    step(1)
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
    event.preventDefault()
    step(-1)
  }
}

function handleOptionKeyDown(event: KeyboardEvent, index: number) {
  if (props.disabled) return
  const list = options.value
  let nextIndex = index
  switch (event.key) {
    case 'ArrowRight':
    case 'ArrowDown':
      nextIndex = (index + 1) % list.length
      break
    case 'ArrowLeft':
    case 'ArrowUp':
      nextIndex = (index - 1 + list.length) % list.length
      break
    case 'Home':
      nextIndex = 0
      break
    case 'End':
      nextIndex = list.length - 1
      break
    default:
      return
  }
  event.preventDefault()
  selectTheme(list[nextIndex]!.value)
  optionRefs.value[nextIndex]?.focus()
}

const groupLabel = computed(() => props.ariaLabel || props.label || '主题模式')
const cycleLabel = computed(() => {
  if (props.ariaLabel) return props.ariaLabel
  return `切换${nextOption.value.zhLabel}`
})
const binaryPressed = computed(() => (props.showSystem ? undefined : isDark.value))

// Precomputed sun ray coordinates
const rayGeometry = RAY_ANGLES.map((angle, index) => {
  const rad = (angle * Math.PI) / 180
  return {
    angle,
    index,
    x1: +(CENTER + Math.cos(rad) * RAY_INNER).toFixed(3),
    y1: +(CENTER + Math.sin(rad) * RAY_INNER).toFixed(3),
    x2: +(CENTER + Math.cos(rad) * RAY_OUTER).toFixed(3),
    y2: +(CENTER + Math.sin(rad) * RAY_OUTER).toFixed(3),
  }
})

const maskState = computed(() => MASK_STATE[activeTheme.value])
const discRadius = computed(() => DISC_RADIUS[activeTheme.value])
const rayRotation = computed(() => RAY_ROTATION[activeTheme.value])

function rayStyle(angle: number, index: number) {
  const val = activeTheme.value
  let opacity = 1
  let scale = 1
  if (val === 'dark') {
    opacity = 0
    scale = RAY_RETRACTED_SCALE
  } else if (val === 'system') {
    const isLit = angle > 90 && angle < 270
    opacity = isLit ? 1 : 0
    scale = isLit ? 1 : RAY_RETRACTED_SCALE
  }
  return {
    opacity,
    transform: `scale(${scale})`,
    transitionDelay: canAnimate.value ? `${index * RAY_STAGGER_MS}ms` : '0ms',
  }
}

const starOpacity = computed(() => {
  if (activeTheme.value === 'dark') return 1
  return activeTheme.value === 'system' ? 0.55 : 0
})

const orbSpecular = computed(() => SPECULAR[activeTheme.value])

const knobIconComponent = computed<Component>(() => {
  if (activeTheme.value === 'dark') return Moon
  if (activeTheme.value === 'system') return Monitor
  return Sun
})
</script>

<template>
  <div class="tt-shell" :class="{ 'is-animated': canAnimate }">
    <span v-if="label" class="tt-caption">{{ label }}</span>

    <!-- Variant 1: sun-moon (SmoothUI exact amber-500 sun -> indigo-400 carved crescent) -->
    <button
      v-if="variant === 'sun-moon'"
      type="button"
      class="tt-cycle-btn"
      :disabled="disabled"
      :aria-label="cycleLabel"
      :aria-pressed="binaryPressed"
      :title="cycleLabel"
      @click="step(1)"
      @keydown="handleCycleKeyDown"
    >
      <svg
        aria-hidden="true"
        class="tt-sun-moon-svg"
        :class="`is-${activeTheme}`"
        :width="effectiveGlyphSize"
        :height="effectiveGlyphSize"
        :viewBox="`0 0 ${VIEWBOX} ${VIEWBOX}`"
        fill="none"
      >
        <mask
          :id="maskId"
          maskUnits="userSpaceOnUse"
          x="0"
          y="0"
          :width="VIEWBOX"
          :height="VIEWBOX"
        >
          <rect x="0" y="0" :width="VIEWBOX" :height="VIEWBOX" fill="white" />
          <circle
            class="tt-mask-circle"
            :cx="maskState.cx"
            :cy="maskState.cy"
            :r="maskState.r"
            :style="{
              cx: `${maskState.cx}px`,
              cy: `${maskState.cy}px`,
              r: `${maskState.r}px`,
            }"
            fill="black"
          />
        </mask>

        <circle
          class="tt-disc-circle"
          :cx="CENTER"
          :cy="CENTER"
          :r="discRadius"
          :style="{ r: `${discRadius}px` }"
          fill="currentColor"
          :mask="`url(#${maskId})`"
        />

        <g
          class="tt-rays-group"
          :style="{ transform: `rotate(${rayRotation}deg)` }"
        >
          <line
            v-for="ray in rayGeometry"
            :key="ray.angle"
            class="tt-ray-line"
            :x1="ray.x1"
            :y1="ray.y1"
            :x2="ray.x2"
            :y2="ray.y2"
            stroke="currentColor"
            :stroke-width="RAY_WIDTH"
            stroke-linecap="round"
            :style="rayStyle(ray.angle, ray.index)"
          />
        </g>
      </svg>
    </button>

    <!-- Variant 2: pill (SmoothUI segmented control with sliding elevated thumb) -->
    <div
      v-else-if="variant === 'pill'"
      class="tt-pill"
      :class="{ 'is-disabled': disabled }"
      role="radiogroup"
      :aria-label="groupLabel"
      :style="{ '--tt-cols': options.length }"
    >
      <span
        aria-hidden="true"
        class="tt-pill-thumb"
        :style="{
          width: `calc((100% - 8px - ${(options.length - 1) * 4}px) / ${options.length})`,
          transform: `translateX(calc(${selectedIndex} * (100% + 4px)))`,
        }"
      />
      <button
        v-for="(option, index) in options"
        :key="option.value"
        :ref="(el) => registerOptionRef(index, el)"
        type="button"
        role="radio"
        class="tt-pill-option"
        :class="{ 'is-active': index === selectedIndex }"
        :style="{
          height: `${sizeConfig.segmentHeight}px`,
          paddingInline: `${sizeConfig.segmentPadX}px`,
          fontSize: `${sizeConfig.fontSize}px`,
        }"
        :aria-checked="index === selectedIndex"
        :tabindex="index === selectedIndex ? 0 : -1"
        :disabled="disabled"
        @click="selectTheme(option.value)"
        @keydown="(e) => handleOptionKeyDown(e, index)"
      >
        <component
          :is="option.icon"
          :size="sizeConfig.icon"
          class="tt-pill-icon"
          :class="index === selectedIndex ? `is-active-${option.value}` : ''"
          aria-hidden="true"
        />
        <span class="tt-pill-label">{{ option.label }}</span>
      </button>
    </div>

    <!-- Variant 3: switch (SmoothUI sky-to-night gradient track + micro-stars + glossy knob) -->
    <template v-else-if="variant === 'switch'">
      <button
        v-if="!showSystem"
        type="button"
        class="tt-switch-trigger"
        :disabled="disabled"
        :aria-label="cycleLabel"
        :aria-pressed="isDark"
        :title="cycleLabel"
        @click="selectTheme(isDark ? 'light' : 'dark')"
      >
        <span
          aria-hidden="true"
          class="tt-switch-track"
          :style="{ width: `${trackWidth}px`, height: `${trackHeight}px` }"
        >
          <span
            v-for="layer in TRACK_LAYER_ORDER"
            :key="layer"
            class="tt-switch-layer"
            :style="{
              background: TRACK_LAYERS[layer],
              opacity: layer === activeTheme ? 1 : 0,
            }"
          />
          <span
            v-for="(star, starIdx) in STAR_POSITIONS"
            :key="`${star.left}-${star.top}`"
            class="tt-switch-star"
            :style="{
              left: `${Math.round(star.left * trackWidth)}px`,
              top: `${Math.round(star.top * trackHeight)}px`,
              width: `${star.size}px`,
              height: `${star.size}px`,
              opacity: starOpacity,
              transform: `scale(${starOpacity > 0 ? 1 : 0.4})`,
              transitionDelay: canAnimate ? `${starIdx * RAY_STAGGER_MS}ms` : '0ms',
            }"
          />
          <span class="tt-switch-track-rim" :class="`is-${activeTheme}`" />
          <span
            class="tt-switch-knob"
            :style="{
              width: `${sizeConfig.knob}px`,
              height: `${sizeConfig.knob}px`,
              left: `${sizeConfig.pad}px`,
              top: `${sizeConfig.pad}px`,
              transform: `translateX(${selectedIndex * sizeConfig.knob}px)`,
            }"
          >
            <span class="tt-switch-knob-spec" />
            <Transition :name="canAnimate ? 'tt-knob-icon' : ''" mode="out-in">
              <span :key="activeTheme" class="tt-switch-knob-icon-wrap">
                <component
                  :is="knobIconComponent"
                  :size="sizeConfig.icon"
                  class="tt-switch-knob-icon"
                  :class="`is-${activeTheme}`"
                />
              </span>
            </Transition>
          </span>
        </span>
      </button>

      <div
        v-else
        class="tt-switch-group"
        role="radiogroup"
        :aria-label="groupLabel"
      >
        <span
          aria-hidden="true"
          class="tt-switch-track"
          :style="{ width: `${trackWidth}px`, height: `${trackHeight}px` }"
        >
          <span
            v-for="layer in TRACK_LAYER_ORDER"
            :key="layer"
            class="tt-switch-layer"
            :style="{
              background: TRACK_LAYERS[layer],
              opacity: layer === activeTheme ? 1 : 0,
            }"
          />
          <span
            v-for="(star, starIdx) in STAR_POSITIONS"
            :key="`${star.left}-${star.top}`"
            class="tt-switch-star"
            :style="{
              left: `${Math.round(star.left * trackWidth)}px`,
              top: `${Math.round(star.top * trackHeight)}px`,
              width: `${star.size}px`,
              height: `${star.size}px`,
              opacity: starOpacity,
              transform: `scale(${starOpacity > 0 ? 1 : 0.4})`,
              transitionDelay: canAnimate ? `${starIdx * RAY_STAGGER_MS}ms` : '0ms',
            }"
          />
          <span class="tt-switch-track-rim" :class="`is-${activeTheme}`" />
          <span
            class="tt-switch-knob"
            :style="{
              width: `${sizeConfig.knob}px`,
              height: `${sizeConfig.knob}px`,
              left: `${sizeConfig.pad}px`,
              top: `${sizeConfig.pad}px`,
              transform: `translateX(${selectedIndex * sizeConfig.knob}px)`,
            }"
          >
            <span class="tt-switch-knob-spec" />
            <Transition :name="canAnimate ? 'tt-knob-icon' : ''" mode="out-in">
              <span :key="activeTheme" class="tt-switch-knob-icon-wrap">
                <component
                  :is="knobIconComponent"
                  :size="sizeConfig.icon"
                  class="tt-switch-knob-icon"
                  :class="`is-${activeTheme}`"
                />
              </span>
            </Transition>
          </span>
        </span>
        <div class="tt-switch-hits" :style="{ padding: `${sizeConfig.pad}px` }">
          <button
            v-for="(option, index) in options"
            :key="option.value"
            :ref="(el) => registerOptionRef(index, el)"
            type="button"
            role="radio"
            class="tt-switch-hit"
            :style="{ width: `${sizeConfig.knob}px` }"
            :aria-checked="index === selectedIndex"
            :aria-label="option.zhLabel"
            :title="option.zhLabel"
            :tabindex="index === selectedIndex ? 0 : -1"
            :disabled="disabled"
            @click="selectTheme(option.value)"
            @keydown="(e) => handleOptionKeyDown(e, index)"
          />
        </div>
      </div>
    </template>

    <!-- Variant 4: orb (SmoothUI lit sphere with craters + travelling specular highlight) -->
    <button
      v-else
      type="button"
      class="tt-cycle-btn"
      :disabled="disabled"
      :aria-label="cycleLabel"
      :aria-pressed="binaryPressed"
      :title="cycleLabel"
      @click="step(1)"
      @keydown="handleCycleKeyDown"
    >
      <span
        aria-hidden="true"
        class="tt-orb-wrap"
        :style="{ width: `${sizeConfig.orb}px`, height: `${sizeConfig.orb}px` }"
      >
        <span class="tt-orb-sphere">
          <span
            v-for="layer in ORB_LAYER_ORDER"
            :key="layer"
            class="tt-orb-layer"
            :style="{
              background: ORB_BODY[layer],
              opacity: layer === activeTheme ? 1 : 0,
            }"
          />
          <span
            v-for="crater in CRATERS"
            :key="`${crater.left}-${crater.top}`"
            class="tt-orb-crater"
            :style="{
              left: `${sizeConfig.orb * crater.left}px`,
              top: `${sizeConfig.orb * crater.top}px`,
              width: `${sizeConfig.orb * crater.size}px`,
              height: `${sizeConfig.orb * crater.size}px`,
              opacity: activeTheme === 'dark' ? 0.32 : 0,
            }"
          />
          <span
            class="tt-orb-specular"
            :style="{
              width: `${sizeConfig.orb * 0.32}px`,
              height: `${sizeConfig.orb * 0.24}px`,
              filter: `blur(${Math.round(sizeConfig.orb * 0.06)}px)`,
              opacity: orbSpecular.opacity,
              transform: `translate(${sizeConfig.orb * orbSpecular.x}px, ${sizeConfig.orb * orbSpecular.y}px)`,
            }"
          />
          <span class="tt-orb-shading" />
          <span class="tt-orb-rim" />
        </span>
      </span>
    </button>

    <span class="tt-sr-only" aria-live="polite">
      已选择{{ selectedOption.zhLabel }}
    </span>
  </div>
</template>

<style scoped>
.tt-shell {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  --tt-spring: cubic-bezier(0.22, 1.12, 0.36, 1);
  --tt-ease-out: cubic-bezier(0.23, 1, 0.32, 1);
}

.tt-caption {
  font-size: 13px;
  font-weight: 500;
  color: var(--studio-text);
}

.tt-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

/* ==================== Shared Cycle Trigger (sun-moon & orb) ==================== */
.tt-cycle-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 4px;
  border: 0;
  border-radius: 9999px;
  background: transparent;
  cursor: pointer;
  user-select: none;
  transition: transform 0.15s ease-out;
}

.tt-cycle-btn:hover:not(:disabled) {
  transform: scale(1.04);
}

.tt-cycle-btn:active:not(:disabled) {
  transform: scale(0.95);
}

.tt-cycle-btn:focus-visible {
  outline: 2px solid var(--studio-accent);
  outline-offset: 4px;
}

.tt-cycle-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

/* ==================== Variant 1: sun-moon (Exact SmoothUI Colors) ==================== */
.tt-sun-moon-svg {
  display: block;
  overflow: visible;
}

.tt-shell.is-animated .tt-sun-moon-svg {
  transition: color 0.3s ease;
}

.tt-sun-moon-svg.is-light {
  color: #f59e0b; /* Tailwind amber-500 */
}

.tt-sun-moon-svg.is-dark {
  color: #818cf8; /* Tailwind indigo-400 */
}

.tt-sun-moon-svg.is-system {
  color: var(--studio-text);
}

.tt-shell.is-animated .tt-mask-circle {
  transition:
    cx 0.35s var(--tt-spring),
    cy 0.35s var(--tt-spring),
    r 0.35s var(--tt-spring);
}

.tt-shell.is-animated .tt-disc-circle {
  transition: r 0.35s var(--tt-spring);
}

.tt-rays-group {
  transform-origin: 12px 12px;
}

.tt-shell.is-animated .tt-rays-group {
  transition: transform 0.35s var(--tt-spring);
}

.tt-ray-line {
  transform-origin: 12px 12px;
}

.tt-shell.is-animated .tt-ray-line {
  transition:
    opacity 0.25s var(--tt-spring),
    transform 0.25s var(--tt-spring);
}

/* ==================== Variant 2: pill ==================== */
.tt-pill {
  position: relative;
  display: inline-grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  align-items: center;
  gap: 4px;
  padding: 4px;
  border-radius: 9999px;
  border: 1px solid var(--studio-control-border);
  background: var(--studio-subtle);
  box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.08);
  user-select: none;
}

.tt-pill.is-disabled {
  opacity: 0.5;
}

.tt-pill-thumb {
  position: absolute;
  top: 4px;
  bottom: 4px;
  left: 4px;
  border-radius: 9999px;
  background: var(--studio-surface);
  box-shadow:
    0 1px 2px rgba(0, 0, 0, 0.16),
    0 8px 18px -8px rgba(0, 0, 0, 0.45),
    inset 0 0 0 1px color-mix(in srgb, var(--studio-text) 10%, transparent);
  pointer-events: none;
}

.tt-shell.is-animated .tt-pill-thumb {
  transition: transform 0.25s var(--tt-spring);
}

.tt-pill-option {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  border: 0;
  border-radius: 9999px;
  background: transparent;
  font-weight: 500;
  color: var(--studio-muted);
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.2s ease;
}

.tt-pill-option:hover:not(:disabled):not(.is-active) {
  color: var(--studio-text);
}

.tt-pill-option.is-active {
  color: var(--studio-text);
}

.tt-pill-option:focus-visible {
  outline: 2px solid var(--studio-accent);
  outline-offset: 2px;
}

.tt-pill-icon {
  flex-shrink: 0;
  transition: color 0.2s ease;
}

.tt-pill-icon.is-active-light {
  color: #f59e0b; /* amber-500 */
}

.tt-pill-icon.is-active-dark {
  color: #818cf8; /* indigo-400 */
}

.tt-pill-icon.is-active-system {
  color: var(--studio-text);
}

/* ==================== Variant 3: switch ==================== */
.tt-switch-trigger {
  display: inline-flex;
  padding: 0;
  border: 0;
  border-radius: 9999px;
  background: transparent;
  cursor: pointer;
}

.tt-switch-trigger:focus-visible {
  outline: 2px solid var(--studio-accent);
  outline-offset: 2px;
}

.tt-switch-trigger:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.tt-switch-group {
  position: relative;
  display: inline-flex;
  align-items: center;
  border-radius: 9999px;
  user-select: none;
}

.tt-switch-track {
  position: relative;
  display: block;
  overflow: hidden;
  border-radius: 9999px;
}

.tt-switch-layer {
  position: absolute;
  inset: 0;
}

.tt-shell.is-animated .tt-switch-layer {
  transition: opacity 0.3s var(--tt-ease-out);
}

.tt-switch-star {
  position: absolute;
  border-radius: 9999px;
  background: #f5f5f7;
}

.tt-shell.is-animated .tt-switch-star {
  transition:
    opacity 0.25s var(--tt-spring),
    transform 0.25s var(--tt-spring);
}

.tt-switch-track-rim {
  position: absolute;
  inset: 0;
  border-radius: 9999px;
  pointer-events: none;
  box-shadow:
    inset 0 2px 6px rgba(0, 0, 0, 0.5),
    inset 0 -1px 0 rgba(255, 255, 255, 0.16);
  transition: box-shadow 0.3s var(--tt-ease-out);
}

.tt-switch-track-rim.is-light {
  box-shadow:
    inset 0 1.5px 4px rgba(38, 30, 20, 0.22),
    inset 0 -1px 0 rgba(255, 255, 255, 0.65),
    inset 0 0 0 1px rgba(38, 30, 20, 0.09);
}

.tt-switch-track-rim.is-system {
  box-shadow:
    inset 0 2px 5px rgba(20, 18, 15, 0.36),
    inset 0 -1px 0 rgba(255, 255, 255, 0.24),
    inset 0 0 0 1px rgba(255, 255, 255, 0.08);
}

.tt-switch-knob {
  position: absolute;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  background: linear-gradient(180deg, #ffffff 0%, #ededf1 100%);
  box-shadow:
    0 2px 6px rgba(17, 17, 20, 0.24),
    inset 0 -2px 4px rgba(17, 17, 20, 0.08),
    inset 0 2px 3px rgba(255, 255, 255, 0.96);
}

.tt-shell.is-animated .tt-switch-knob {
  transition: transform 0.3s var(--tt-spring);
}

.tt-switch-knob-spec {
  position: absolute;
  top: 12%;
  left: 18%;
  width: 33%;
  height: 25%;
  border-radius: 9999px;
  background: rgba(255, 255, 255, 0.95);
  filter: blur(2px);
  pointer-events: none;
}

.tt-switch-knob-icon-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.tt-switch-knob-icon.is-light {
  color: var(--studio-accent); /* 印泥朱砂点缀 */
}

.tt-switch-knob-icon.is-dark {
  color: #292724; /* 暖炭墨色 */
}

.tt-switch-knob-icon.is-system {
  color: #4a4742; /* 暖石墨灰 */
}

.tt-knob-icon-enter-active,
.tt-knob-icon-leave-active {
  transition:
    opacity 0.18s var(--tt-spring),
    transform 0.18s var(--tt-spring);
}

.tt-knob-icon-enter-from {
  opacity: 0;
  transform: rotate(120deg) scale(0.4);
}

.tt-knob-icon-leave-to {
  opacity: 0;
  transform: rotate(-120deg) scale(0.4);
}

.tt-switch-hits {
  position: absolute;
  inset: 0;
  display: flex;
  box-sizing: border-box;
}

.tt-switch-hit {
  height: 100%;
  border: 0;
  border-radius: 9999px;
  background: transparent;
  cursor: pointer;
}

.tt-switch-hit:focus-visible {
  outline: 2px solid #ffffff;
  outline-offset: 1px;
}

/* ==================== Variant 4: orb ==================== */
.tt-orb-wrap {
  position: relative;
  display: block;
  pointer-events: none;
}

.tt-orb-sphere {
  position: absolute;
  inset: 0;
  overflow: hidden;
  border-radius: 9999px;
}

.tt-orb-layer {
  position: absolute;
  inset: 0;
}

.tt-shell.is-animated .tt-orb-layer {
  transition: opacity 0.3s var(--tt-ease-out);
}

.tt-orb-crater {
  position: absolute;
  border-radius: 9999px;
  background: #020617; /* slate-950 */
  filter: blur(2px);
}

.tt-shell.is-animated .tt-orb-crater {
  transition: opacity 0.3s var(--tt-ease-out);
}

.tt-orb-specular {
  position: absolute;
  top: 0;
  left: 0;
  border-radius: 50%;
  background: #ffffff;
}

.tt-shell.is-animated .tt-orb-specular {
  transition:
    opacity 0.4s var(--tt-ease-out),
    transform 0.4s var(--tt-ease-out);
}

.tt-orb-shading {
  position: absolute;
  inset: 0;
  border-radius: 9999px;
  box-shadow:
    inset -10px -14px 28px rgba(0, 0, 0, 0.5),
    inset 8px 10px 22px rgba(255, 255, 255, 0.16);
}

.tt-orb-rim {
  position: absolute;
  inset: 0;
  border-radius: 9999px;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.2);
}

@media (prefers-reduced-motion: reduce) {
  .tt-cycle-btn,
  .tt-sun-moon-svg,
  .tt-mask-circle,
  .tt-disc-circle,
  .tt-rays-group,
  .tt-ray-line,
  .tt-pill-thumb,
  .tt-switch-layer,
  .tt-switch-star,
  .tt-switch-knob,
  .tt-orb-layer,
  .tt-orb-crater,
  .tt-orb-specular {
    transition: none !important;
  }

  .tt-cycle-btn:hover,
  .tt-cycle-btn:active {
    transform: none !important;
  }
}
</style>
