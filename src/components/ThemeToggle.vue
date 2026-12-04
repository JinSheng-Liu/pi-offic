<script lang="ts">
export const THEME_TOGGLE_VARIANTS = ['switch'] as const
export type ThemeToggleVariant = (typeof THEME_TOGGLE_VARIANTS)[number]
export type ThemeToggleValue = 'light' | 'dark' | 'system'
export type ThemeToggleSize = 'sm' | 'md' | 'lg'
</script>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, type Component } from 'vue'
import { Monitor, Moon, Sun } from '@lucide/vue'

interface SizeConfig {
  icon: number
  knob: number
  pad: number
}

const SIZES: Record<ThemeToggleSize, SizeConfig> = {
  sm: { icon: 14, knob: 26, pad: 3 },
  md: { icon: 16, knob: 34, pad: 4 },
  lg: { icon: 20, knob: 44, pad: 5 },
}

interface OptionEntry {
  value: ThemeToggleValue
  zhLabel: string
  icon: Component
}

const THEME_OPTIONS: OptionEntry[] = [
  { value: 'light', zhLabel: '浅色模式', icon: Sun },
  { value: 'dark', zhLabel: '深色模式', icon: Moon },
  { value: 'system', zhLabel: '跟随系统', icon: Monitor },
]

const TRACK_LAYERS: Record<ThemeToggleValue, string> = {
  light: 'linear-gradient(180deg, #f5f5f7 0%, #e9e9ee 56%, #dcdce2 100%)',
  dark: 'linear-gradient(180deg, #2b2b2f 0%, #1b1b1e 55%, #101012 100%)',
  system: 'linear-gradient(102deg, #f3f3f6 0%, #e4e4ea 36%, #28282c 64%, #121214 100%)',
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

const props = withDefaults(
  defineProps<{
    theme?: ThemeToggleValue
    defaultTheme?: ThemeToggleValue
    variant?: ThemeToggleVariant
    size?: ThemeToggleSize
    showSystem?: boolean
    label?: string
    ariaLabel?: string
    disabled?: boolean
  }>(),
  {
    theme: undefined,
    defaultTheme: 'light',
    variant: 'switch',
    size: 'sm',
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
const rawTheme = computed<ThemeToggleValue>(() => (isControlled.value ? props.theme! : internalTheme.value))
const options = computed<OptionEntry[]>(() => (props.showSystem ? THEME_OPTIONS : THEME_OPTIONS.slice(0, 2)))
const activeTheme = computed<ThemeToggleValue>(() => (!props.showSystem && rawTheme.value === 'system' ? 'light' : rawTheme.value))

const selectedIndex = computed(() => {
  const idx = options.value.findIndex((opt) => opt.value === activeTheme.value)
  return idx >= 0 ? idx : 0
})

const selectedOption = computed(() => options.value[selectedIndex.value]!)
const nextOption = computed(() => options.value[(selectedIndex.value + 1) % options.value.length]!)
const isDark = computed(() => activeTheme.value === 'dark')

const sizeConfig = computed(() => SIZES[props.size])
const trackWidth = computed(() => sizeConfig.value.knob * options.value.length + sizeConfig.value.pad * 2)
const trackHeight = computed(() => sizeConfig.value.knob + sizeConfig.value.pad * 2)
const starOpacity = computed(() => (activeTheme.value === 'dark' ? 1 : activeTheme.value === 'system' ? 0.55 : 0))
const knobIconComponent = computed<Component>(() => selectedOption.value.icon)
const groupLabel = computed(() => props.ariaLabel || props.label || '主题模式')
const cycleLabel = computed(() => props.ariaLabel || `切换${nextOption.value.zhLabel}`)

const optionRefs = ref<(HTMLButtonElement | null)[]>([])

function registerOptionRef(index: number, el: unknown) {
  optionRefs.value[index] = el instanceof HTMLButtonElement ? el : null
}

function selectTheme(next: ThemeToggleValue) {
  if (props.disabled) return
  if (!isControlled.value) internalTheme.value = next
  emit('update:theme', next)
  emit('themeChange', next)
}

function handleOptionKeyDown(event: KeyboardEvent, index: number) {
  if (props.disabled) return
  const list = options.value
  let nextIndex = index
  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (index + 1) % list.length
  else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (index - 1 + list.length) % list.length
  else if (event.key === 'Home') nextIndex = 0
  else if (event.key === 'End') nextIndex = list.length - 1
  else return
  event.preventDefault()
  selectTheme(list[nextIndex]!.value)
  optionRefs.value[nextIndex]?.focus()
}
</script>

<template>
  <div class="tt-shell" :class="{ 'is-animated': canAnimate }">
    <span v-if="label" class="tt-caption">{{ label }}</span>

    <component
      :is="showSystem ? 'div' : 'button'"
      :type="showSystem ? undefined : 'button'"
      :class="showSystem ? 'tt-switch-group' : 'tt-switch-trigger'"
      :role="showSystem ? 'radiogroup' : undefined"
      :aria-label="showSystem ? groupLabel : cycleLabel"
      :aria-pressed="showSystem ? undefined : isDark"
      :title="showSystem ? undefined : cycleLabel"
      :disabled="showSystem ? undefined : disabled"
      @click="showSystem ? undefined : selectTheme(isDark ? 'light' : 'dark')"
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
          :style="{ background: TRACK_LAYERS[layer], opacity: layer === activeTheme ? 1 : 0 }"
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
            transitionDelay: canAnimate ? `${starIdx * 25}ms` : '0ms',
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

      <div v-if="showSystem" class="tt-switch-hits" :style="{ padding: `${sizeConfig.pad}px` }">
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
    </component>

    <span class="tt-sr-only" aria-live="polite">已选择{{ selectedOption.zhLabel }}</span>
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
  transition: opacity 0.25s var(--tt-spring), transform 0.25s var(--tt-spring);
}

.tt-switch-track-rim {
  position: absolute;
  inset: 0;
  border-radius: 9999px;
  pointer-events: none;
  box-shadow: inset 0 2px 6px rgba(0, 0, 0, 0.5), inset 0 -1px 0 rgba(255, 255, 255, 0.16);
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
  color: var(--studio-accent);
}

.tt-switch-knob-icon.is-dark {
  color: #292724;
}

.tt-switch-knob-icon.is-system {
  color: #4a4742;
}

.tt-knob-icon-enter-active,
.tt-knob-icon-leave-active {
  transition: opacity 0.18s var(--tt-spring), transform 0.18s var(--tt-spring);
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

@media (prefers-reduced-motion: reduce) {
  .tt-switch-layer,
  .tt-switch-star,
  .tt-switch-knob {
    transition: none !important;
  }
}
</style>
