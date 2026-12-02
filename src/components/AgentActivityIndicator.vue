<script setup lang="ts">
withDefaults(defineProps<{ size?: number; spinning?: boolean }>(), {
  size: 16,
  spinning: true,
})

// 复用《前端组件.md》的 C1 圆环，保留八点轨道、逐点延迟和原有节奏。
const stageSize = 28
const ringCount = 8
const ringRadius = 8
const ringDuration = 1600
const dots = Array.from({ length: ringCount }, (_, index) => {
  const angle = (index / ringCount) * Math.PI * 2 - Math.PI / 2
  return {
    x: Math.cos(angle) * ringRadius + 'px',
    y: Math.sin(angle) * ringRadius + 'px',
    delay: -((ringCount - 1 - index) / ringCount) * ringDuration + 'ms',
  }
})
</script>

<template>
  <span
    class="activity-indicator"
    :class="{ 'is-spinning': spinning }"
    :style="{ width: size + 'px', height: size + 'px', '--orb-k': size / stageSize }"
    aria-hidden="true"
  >
    <span class="ring">
      <span
        v-for="(dot, index) in dots"
        :key="index"
        class="ring-dot"
        :style="{ '--orb-rx': dot.x, '--orb-ry': dot.y, animationDelay: dot.delay }"
      />
    </span>
  </span>
</template>

<style scoped>
.activity-indicator {
  position: relative;
  display: inline-block;
  flex: none;
  --orb-ring-rest: 0.22;
}

.ring {
  position: absolute;
  inset: 0;
  transform: scale(var(--orb-k));
}

.ring-dot {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 3px;
  height: 3px;
  margin: -1.5px 0 0 -1.5px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.7;
  transform: translate(var(--orb-rx), var(--orb-ry));
}

@media (prefers-color-scheme: dark) {
  .activity-indicator { --orb-ring-rest: 0.3; }
}

@media (prefers-reduced-motion: no-preference) {
  .is-spinning .ring-dot { animation: orb-ring-chase 1.6s linear infinite both; }
}

@keyframes orb-ring-chase {
  0%, 11% {
    opacity: 1;
  }
  12.5%, 100% {
    opacity: var(--orb-ring-rest);
  }
}
</style>
