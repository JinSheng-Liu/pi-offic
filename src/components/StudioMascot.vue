<script setup lang="ts">
import { onMounted, onUnmounted, ref, useId } from 'vue'

withDefaults(
  defineProps<{
    size?: number
    excited?: boolean
  }>(),
  {
    size: 50,
    excited: false,
  },
)

// 五圆并集解析交点闭合路径（108×108 坐标系，严格贴合参考图蓬松比例与底颊微凹弧度）
const CLOUD_PATH =
  'M 27.67 26.26 A 26 26 0 0 1 78.40 24.80 A 23.8 23.8 0 0 1 89.00 70.01 A 21.4 21.4 0 0 1 55.75 88.22 A 21.4 21.4 0 0 1 22.31 72.72 A 23.8 23.8 0 0 1 27.67 26.26 Z'

const rawMaskId = useId()
const footMaskId = `mascot-cloud-mask-${rawMaskId.replace(/[^a-zA-Z0-9_-]/g, '')}`

const rootRef = ref<HTMLElement | null>(null)
const eyeOffsetX = ref(0)
const eyeOffsetY = ref(0)
const hopping = ref(false)

let targetX = 0
let targetY = 0
let rafId = 0
let hopTimer = 0

function stepEyeFollow() {
  rafId = 0
  const dx = targetX - eyeOffsetX.value
  const dy = targetY - eyeOffsetY.value
  if (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05) {
    eyeOffsetX.value = targetX
    eyeOffsetY.value = targetY
    return
  }
  eyeOffsetX.value = Number((eyeOffsetX.value + dx * 0.18).toFixed(2))
  eyeOffsetY.value = Number((eyeOffsetY.value + dy * 0.18).toFixed(2))
  rafId = requestAnimationFrame(stepEyeFollow)
}

function handlePointerMove(event: PointerEvent) {
  const el = rootRef.value
  if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const rect = el.getBoundingClientRect()
  if (!rect.width) return
  const cx = rect.left + rect.width / 2
  const cy = rect.top + rect.height / 2
  const vx = (event.clientX - cx) / Math.max(180, window.innerWidth * 0.28)
  const vy = (event.clientY - cy) / Math.max(160, window.innerHeight * 0.28)
  const clamp = (n: number, lim: number) => Math.max(-lim, Math.min(lim, n))
  targetX = Number(clamp(vx * 4.2, 4.2).toFixed(2))
  targetY = Number(clamp(vy * 2.8, 2.8).toFixed(2))
  if (!rafId) rafId = requestAnimationFrame(stepEyeFollow)
}

function resetEyes() {
  targetX = 0
  targetY = 0
  if (!rafId) rafId = requestAnimationFrame(stepEyeFollow)
}

function triggerHop() {
  if (hopping.value) return
  hopping.value = true
  hopTimer = window.setTimeout(() => {
    hopping.value = false
    hopTimer = 0
  }, 580)
}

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
    :class="{ 'is-excited': excited, 'is-hopping': hopping }"
    :style="{ width: `${size}px`, height: `${size}px` }"
    aria-hidden="true"
    @click="triggerHop"
  >
    <span class="mascot-hover-lift">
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
              stroke-width="3.6"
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
                    stroke-width="4.5"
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
                    stroke-width="4.5"
                  />
                </g>
              </g>
            </g>

            <!-- 蓬松五圆云团主轮廓 -->
            <path
              class="mascot-cloud"
              :d="CLOUD_PATH"
              stroke="currentColor"
              stroke-width="4.6"
              stroke-linecap="round"
              stroke-linejoin="round"
            />

            <!-- 阻尼跟随光标的竖胶囊双目（局部 (0,0) 中心缩放眨眼，无跨浏览器原点漂移） -->
            <g :transform="`translate(${eyeOffsetX}, ${eyeOffsetY})`">
              <g transform="translate(45.8, 51.5)">
                <g class="mascot-eye-blink">
                  <rect x="-3.4" y="-7.6" width="6.8" height="15.2" rx="3.4" fill="currentColor" />
                </g>
              </g>

              <g transform="translate(65.6, 51.5)">
                <g class="mascot-eye-blink">
                  <rect x="-3.4" y="-7.6" width="6.8" height="15.2" rx="3.4" fill="currentColor" />
                </g>
              </g>
            </g>
          </g>
        </g>
      </svg>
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

.mascot-hover-lift {
  width: 100%;
  height: 100%;
  display: inline-flex;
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
}

.mascot-foot-anim {
  transform-origin: 0px 0px;
}

.mascot-eye-blink {
  transform-origin: 0px 0px;
  animation: mascot-blink 6.8s ease-in-out infinite;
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
