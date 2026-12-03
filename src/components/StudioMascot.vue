<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useId, watch } from 'vue'

export type MascotMood = 'idle' | 'eager' | 'happy' | 'curious' | 'excited'
export type MascotGaze = 'auto' | 'left-down' | 'right-down'

const props = withDefaults(
  defineProps<{
    size?: number
    excited?: boolean
    mood?: MascotMood
    gaze?: MascotGaze
  }>(),
  {
    size: 50,
    excited: false,
    mood: 'idle',
    gaze: 'auto',
  },
)

const resolvedMood = computed<MascotMood>(() => (props.excited ? 'excited' : props.mood))
const isCompact = computed(() => props.size <= 28)
const cloudStroke = computed(() => (isCompact.value ? 6.8 : 4.6))
const footStroke = computed(() => (isCompact.value ? 6.6 : 4.5))
const maskStroke = computed(() => (isCompact.value ? 4.4 : 3.6))
const eyeWidth = computed(() => (isCompact.value ? 8.4 : 6.8))
const eyeHeight = computed(() => (isCompact.value ? 17 : 15.2))
const happyEyeStroke = computed(() => (isCompact.value ? 6.4 : 5.2))

// 五圆并集解析交点闭合路径（108×108 坐标系，严格贴合参考图蓬松比例与底颊微凹弧度）
const CLOUD_PATH =
  'M 27.67 26.26 A 26 26 0 0 1 78.40 24.80 A 23.8 23.8 0 0 1 89.00 70.01 A 21.4 21.4 0 0 1 55.75 88.22 A 21.4 21.4 0 0 1 22.31 72.72 A 23.8 23.8 0 0 1 27.67 26.26 Z'

const rawMaskId = useId()
const footMaskId = `mascot-cloud-mask-${rawMaskId.replace(/[^a-zA-Z0-9_-]/g, '')}`

const rootRef = ref<HTMLElement | null>(null)
const eyeOffsetX = ref(0)
const eyeOffsetY = ref(0)
const bodyOffsetX = ref(0)
const bodyOffsetY = ref(0)
const bodyTilt = ref(0)
const hopping = ref(false)

let pointerEyeX = 0
let pointerEyeY = 0
let targetEyeX = 0
let targetEyeY = 0
let targetBodyX = 0
let targetBodyY = 0
let targetTilt = 0
let rafId = 0
let hopTimer = 0

function syncMotionTargets() {
  if (props.gaze === 'left-down') {
    targetEyeX = -4.6
    targetEyeY = 3.8
    targetBodyX = -2.4
    targetBodyY = 1.1
    targetTilt = -6.5
  } else if (props.gaze === 'right-down') {
    targetEyeX = 4.6
    targetEyeY = 3.8
    targetBodyX = 2.4
    targetBodyY = 1.1
    targetTilt = 6.5
  } else {
    targetEyeX = pointerEyeX
    targetEyeY = resolvedMood.value === 'eager' ? pointerEyeY + 2.2 : pointerEyeY
    targetBodyX = Number((pointerEyeX * 0.42).toFixed(2))
    targetBodyY = Number((pointerEyeY * 0.34).toFixed(2))
    targetTilt =
      resolvedMood.value === 'curious'
        ? -6.5
        : Number((pointerEyeX * 1.15).toFixed(2))
  }
  if (!rafId) rafId = requestAnimationFrame(stepPhysicsFollow)
}

function stepPhysicsFollow() {
  rafId = 0
  const dEx = targetEyeX - eyeOffsetX.value
  const dEy = targetEyeY - eyeOffsetY.value
  const dBx = targetBodyX - bodyOffsetX.value
  const dBy = targetBodyY - bodyOffsetY.value
  const dT = targetTilt - bodyTilt.value

  if (
    Math.abs(dEx) < 0.04 &&
    Math.abs(dEy) < 0.04 &&
    Math.abs(dBx) < 0.04 &&
    Math.abs(dBy) < 0.04 &&
    Math.abs(dT) < 0.05
  ) {
    eyeOffsetX.value = targetEyeX
    eyeOffsetY.value = targetEyeY
    bodyOffsetX.value = targetBodyX
    bodyOffsetY.value = targetBodyY
    bodyTilt.value = targetTilt
    return
  }

  // 双速阻尼：眼睛反应更敏捷（0.22），身体跟随略滞后（0.11）产生自然二次动态视差
  eyeOffsetX.value = Number((eyeOffsetX.value + dEx * 0.22).toFixed(2))
  eyeOffsetY.value = Number((eyeOffsetY.value + dEy * 0.22).toFixed(2))
  bodyOffsetX.value = Number((bodyOffsetX.value + dBx * 0.11).toFixed(2))
  bodyOffsetY.value = Number((bodyOffsetY.value + dBy * 0.11).toFixed(2))
  bodyTilt.value = Number((bodyTilt.value + dT * 0.12).toFixed(2))
  rafId = requestAnimationFrame(stepPhysicsFollow)
}

function handlePointerMove(event: PointerEvent) {
  const el = rootRef.value
  if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const rect = el.getBoundingClientRect()
  if (!rect.width) return
  const cx = rect.left + rect.width / 2
  const cy = rect.top + rect.height / 2
  const vx = (event.clientX - cx) / Math.max(170, window.innerWidth * 0.26)
  const vy = (event.clientY - cy) / Math.max(150, window.innerHeight * 0.26)
  const clamp = (n: number, lim: number) => Math.max(-lim, Math.min(lim, n))
  pointerEyeX = Number(clamp(vx * 4.5, 4.5).toFixed(2))
  pointerEyeY = Number(clamp(vy * 3.1, 3.1).toFixed(2))
  syncMotionTargets()
}

function resetEyes() {
  pointerEyeX = 0
  pointerEyeY = 0
  syncMotionTargets()
}

function triggerHop() {
  if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return
  }
  if (hopTimer) clearTimeout(hopTimer)
  hopping.value = false
  requestAnimationFrame(() => {
    hopping.value = true
    hopTimer = window.setTimeout(() => {
      hopping.value = false
      hopTimer = 0
    }, 620)
  })
}

watch([() => props.gaze, resolvedMood], ([_, nextMood], [__, prevMood]) => {
  syncMotionTargets()
  if (nextMood === 'happy' && prevMood !== 'happy') {
    triggerHop()
  }
})

const effectiveEyeY = computed(() => eyeOffsetY.value)
const bodyParallaxStyle = computed(() => ({
  transform: `translate3d(${bodyOffsetX.value}px, ${bodyOffsetY.value}px, 0) rotate(${bodyTilt.value}deg)`,
}))

onMounted(() => {
  window.addEventListener('pointermove', handlePointerMove, { passive: true })
  window.addEventListener('blur', resetEyes)
})

onUnmounted(() => {
  window.removeEventListener('pointermove', handlePointerMove)
  window.removeEventListener('blur', resetEyes)
  if (rafId) cancelAnimationFrame(rafId)
  if (hopTimer) clearTimeout(hopTimer)
})
</script>

<template>
  <span
    ref="rootRef"
    class="studio-mascot"
    :class="[
      `is-${resolvedMood}`,
      { 'is-excited': resolvedMood === 'excited', 'is-hopping': hopping },
    ]"
    :style="{ width: `${size}px`, height: `${size}px` }"
    aria-hidden="true"
    @click="triggerHop"
  >
    <span class="mascot-hover-lift">
      <span class="mascot-parallax" :style="bodyParallaxStyle">
      <svg
        class="mascot-svg"
        viewBox="0 0 108 108"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <!-- 真透明镂空遮罩：隐藏伸入云团内部的脚踝上半段，适配任意深浅或渐变背景 -->
          <mask
            :id="footMaskId"
            maskUnits="userSpaceOnUse"
            maskContentUnits="userSpaceOnUse"
            x="-20"
            y="-20"
            width="148"
            height="148"
          >
            <rect x="-20" y="-20" width="148" height="148" fill="white" />
            <path
              :d="CLOUD_PATH"
              fill="black"
              stroke="black"
              :stroke-width="maskStroke"
              stroke-linejoin="round"
            />
          </mask>
        </defs>

        <g class="mascot-hop-layer">
          <g class="mascot-breathe-layer">
            <!-- 双脚由云团轮廓精确遮罩裁剪，局部 (0,0) 锚定脚踝关节 -->
            <g :mask="`url(#${footMaskId})`">
              <g transform="translate(42.6, 87.5) rotate(4)">
                <g class="mascot-foot-anim mascot-foot-left">
                  <rect
                    x="-8.4"
                    y="-3.6"
                    width="16.8"
                    height="19.6"
                    rx="8.4"
                    stroke="currentColor"
                    :stroke-width="footStroke"
                  />
                </g>
              </g>

              <g transform="translate(70.4, 87.3) rotate(-4)">
                <g class="mascot-foot-anim mascot-foot-right">
                  <rect
                    x="-8.4"
                    y="-3.6"
                    width="16.8"
                    height="19.6"
                    rx="8.4"
                    stroke="currentColor"
                    :stroke-width="footStroke"
                  />
                </g>
              </g>
            </g>

            <!-- 蓬松五圆云团主轮廓 -->
            <path
              class="mascot-cloud"
              :d="CLOUD_PATH"
              stroke="currentColor"
              :stroke-width="cloudStroke"
              stroke-linecap="round"
              stroke-linejoin="round"
            />

            <!-- 阻尼跟随光标的双目（装入完成时呈现愉悦弯眼，拖拽时略睁大俯望） -->
            <g :transform="`translate(${eyeOffsetX}, ${effectiveEyeY})`">
              <template v-if="resolvedMood === 'happy'">
                <g transform="translate(45.6, 52.5)">
                  <path
                    d="M -6.2 2.2 Q 0 -5.6 6.2 2.2"
                    stroke="currentColor"
                    :stroke-width="happyEyeStroke"
                    stroke-linecap="round"
                    fill="none"
                  />
                </g>
                <g transform="translate(65.8, 52.5)">
                  <path
                    d="M -6.2 2.2 Q 0 -5.6 6.2 2.2"
                    stroke="currentColor"
                    :stroke-width="happyEyeStroke"
                    stroke-linecap="round"
                    fill="none"
                  />
                </g>
              </template>
              <template v-else>
                <g transform="translate(45.8, 51.5)">
                  <g class="mascot-eye-blink">
                    <rect
                      :x="-eyeWidth / 2"
                      :y="-eyeHeight / 2"
                      :width="eyeWidth"
                      :height="eyeHeight"
                      :rx="eyeWidth / 2"
                      fill="currentColor"
                    />
                  </g>
                </g>

                <g transform="translate(65.6, 51.5)">
                  <g class="mascot-eye-blink">
                    <rect
                      :x="-eyeWidth / 2"
                      :y="-eyeHeight / 2"
                      :width="eyeWidth"
                      :height="eyeHeight"
                      :rx="eyeWidth / 2"
                      fill="currentColor"
                    />
                  </g>
                </g>
              </template>
            </g>
          </g>
        </g>
      </svg>
      </span>
    </span>
  </span>
</template>

<style scoped>
.studio-mascot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: var(--studio-accent);
  cursor: pointer;
  user-select: none;
  transform: translateY(1px);
}

.mascot-hover-lift,
.mascot-parallax {
  width: 100%;
  height: 100%;
  display: inline-flex;
  transform-origin: center 75%;
}

.mascot-hover-lift {
  transition: transform 0.34s cubic-bezier(0.22, 1, 0.36, 1);
}

.studio-mascot:hover .mascot-hover-lift {
  transform: translateY(-2px);
}

.studio-mascot:active .mascot-hover-lift {
  transform: translateY(0.5px) scale(0.98);
}

.mascot-svg {
  width: 100%;
  height: 100%;
  overflow: visible;
}

.mascot-hop-layer {
  transform-origin: 54px 96px;
}

.mascot-breathe-layer {
  transform-origin: 54px 92px;
  @media (prefers-reduced-motion: no-preference) {
    animation: mascot-breathe 3.8s ease-in-out infinite;
  }
}

.mascot-foot-anim {
  transform-origin: 0px 0px;
}

.mascot-foot-left {
  @media (prefers-reduced-motion: no-preference) {
    animation: mascot-foot-idle-l 3.8s ease-in-out infinite;
  }
}

.mascot-foot-right {
  @media (prefers-reduced-motion: no-preference) {
    animation: mascot-foot-idle-r 3.8s ease-in-out infinite;
  }
}

.mascot-eye-blink {
  transform-origin: 0px 0px;
  @media (prefers-reduced-motion: no-preference) {
    animation: mascot-blink 5.8s ease-in-out infinite;
  }
}

.studio-mascot.is-eager .mascot-hover-lift {
  transform: translateY(-3px) scale(1.04);
}

.studio-mascot.is-curious .mascot-hover-lift {
  transform: rotate(-6deg);
}

.studio-mascot.is-happy .mascot-hop-layer {
  @media (prefers-reduced-motion: no-preference) {
    animation: mascot-nod 0.52s cubic-bezier(0.22, 1, 0.36, 1);
  }
}

.studio-mascot.is-eager .mascot-foot-left {
  @media (prefers-reduced-motion: no-preference) {
    animation: mascot-patter-l 0.44s ease-in-out infinite;
  }
}

.studio-mascot.is-eager .mascot-foot-right {
  @media (prefers-reduced-motion: no-preference) {
    animation: mascot-patter-r 0.44s ease-in-out infinite;
  }
}

/* 点击单次雀跃与发送任务连续雀跃 */
.studio-mascot.is-hopping .mascot-hop-layer {
  animation: mascot-hop-once 0.56s cubic-bezier(0.22, 1, 0.36, 1);
}

.studio-mascot.is-excited .mascot-hop-layer {
  animation: mascot-hop-once 0.46s ease-in-out infinite;
}

.studio-mascot.is-hopping .mascot-foot-left,
.studio-mascot.is-excited .mascot-foot-left {
  animation: mascot-patter-l 0.38s ease-in-out infinite;
}

.studio-mascot.is-hopping .mascot-foot-right,
.studio-mascot.is-excited .mascot-foot-right {
  animation: mascot-patter-r 0.38s ease-in-out infinite;
}

@keyframes mascot-breathe {
  0%,
  100% {
    transform: translateY(0) scale(1, 1);
  }
  50% {
    transform: translateY(-2.8px) scale(1.018, 0.985);
  }
}

@keyframes mascot-foot-idle-l {
  0%,
  100% {
    transform: translateY(0) rotate(1.5deg);
  }
  50% {
    transform: translateY(1.6px) rotate(-3.5deg);
  }
}

@keyframes mascot-foot-idle-r {
  0%,
  100% {
    transform: translateY(0) rotate(-1.5deg);
  }
  50% {
    transform: translateY(1.6px) rotate(3.5deg);
  }
}

@keyframes mascot-blink {
  0%,
  37%,
  41%,
  85%,
  88.5%,
  91.5%,
  95%,
  100% {
    transform: scaleY(1);
  }
  39%,
  87%,
  93.2% {
    transform: scaleY(0.1);
  }
}

@keyframes mascot-hop-once {
  0% {
    transform: translateY(0) scale(1.05, 0.94);
  }
  42% {
    transform: translateY(-9px) scale(0.96, 1.05);
  }
  76% {
    transform: translateY(0.8px) scale(1.03, 0.97);
  }
  100% {
    transform: translateY(0) scale(1, 1);
  }
}

@keyframes mascot-nod {
  0% {
    transform: translateY(0) scale(1, 1);
  }
  38% {
    transform: translateY(-4px) scale(0.98, 1.03);
  }
  72% {
    transform: translateY(1.2px) scale(1.02, 0.98);
  }
  100% {
    transform: translateY(0) scale(1, 1);
  }
}

@keyframes mascot-patter-l {
  0%,
  100% {
    transform: translateY(0) rotate(6deg);
  }
  50% {
    transform: translateY(-3.4px) rotate(-7deg);
  }
}

@keyframes mascot-patter-r {
  0%,
  100% {
    transform: translateY(-3.4px) rotate(7deg);
  }
  50% {
    transform: translateY(0) rotate(-6deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .mascot-hover-lift {
    transition: none !important;
  }
  .mascot-hop-layer,
  .mascot-breathe-layer,
  .mascot-foot-left,
  .mascot-foot-right,
  .mascot-eye-blink {
    animation: none !important;
  }
}
</style>
