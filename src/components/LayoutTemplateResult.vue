<script setup lang="ts">
import { ref, useId, watch } from 'vue'
import { confirmableRoles, templateRuleLabels } from '../layoutTemplates'
import type { TemplateDecision, TemplatePageDecision, TemplateRole, TemplateTaskResult } from '../layoutTemplates'

const props = defineProps<{ result: TemplateTaskResult; disabled?: boolean }>()
const emit = defineEmits<{ resume: [decisions: TemplateDecision[], pageDecision?: TemplatePageDecision] }>()
const id = useId()
const decisions = ref<Partial<Record<number, TemplateRole>>>({})
watch(() => props.result, ({ templateApplication }) => {
  decisions.value = templateApplication.pageConflict
    ? {}
    : Object.fromEntries((templateApplication.questions ?? []).map(({ index }) => [index, 'skip'] as const))
}, { immediate: true })

function resume(pageDecision?: TemplatePageDecision) {
  const chosen = Object.entries(decisions.value).flatMap(([index, role]) =>
    role ? [{ index: Number(index), role }] : [],
  )
  emit('resume', chosen, pageDecision)
}
</script>

<template>
  <section v-if="!result.templateApplication.rulesVerified || result.templateApplication.omitted || result.templateApplication.results.length"
    class="template-result" :class="{ 'is-compact': result.templateApplication.rulesVerified && !result.templateApplication.omitted }"
    aria-label="模板结果">
    <p v-if="result.templateApplication.unresolvedRequirements?.length" class="template-result-note">
      模板规则待补齐：{{ result.templateApplication.unresolvedRequirements.join('；') }}。已保存的修改保留，但不代表全部要求通过。
    </p>
    <p v-else-if="result.templateApplication.omitted" class="template-result-note">已跳过 {{ result.templateApplication.omitted }} 项不一致属性</p>
    <ul v-if="result.templateApplication.unresolvedRequirements?.length && result.templateApplication.requirementDetails" class="template-result-list">
      <li v-for="requirement in result.templateApplication.unresolvedRequirements" :key="requirement">
        {{ result.templateApplication.requirementDetails[requirement] || requirement }}
      </li>
    </ul>

    <details v-if="result.templateApplication.results.length" class="step-details">
      <summary>规则执行明细</summary>
      <ul class="template-result-list">
        <li v-for="rule in result.templateApplication.results" :key="rule.id" :data-state="rule.state">
          <span class="result-dot" />
          <strong>{{ rule.label }}</strong>
          <span class="result-reason">{{ rule.reason }}</span>
        </li>
      </ul>
    </details>
    <p v-if="result.templateApplication.pageConflict" class="template-result-note">{{ result.templateApplication.pageConflict.reason }}</p>

    <p v-if="!result.templateApplication.rulesVerified && result.templateApplication.question" class="template-result-note">
      {{ result.templateApplication.question }}
    </p>

    <details v-if="!result.templateApplication.rulesVerified && result.templateApplication.questions?.length" class="step-details">
      <summary>待确认段落（{{ result.templateApplication.questions.length }}）</summary>
      <div v-for="item in result.templateApplication.questions" :key="item.index" class="template-question">
        <label :for="`${id}-${item.index}`">第 {{ item.index + 1 }} 段 · {{ item.text }}</label>
        <select :id="`${id}-${item.index}`" v-model="decisions[item.index]" :disabled="disabled">
          <option v-if="result.templateApplication.pageConflict" :value="undefined">尚未确认</option>
          <option value="skip">保留原样</option>
          <option v-for="role in confirmableRoles" :key="role" :value="role">{{ templateRuleLabels[role] }}</option>
        </select>
      </div>
    </details>

    <div v-if="!result.templateApplication.rulesVerified && result.templateApplication.pageConflict" class="template-page-actions" role="group" aria-label="分节页面设置">
      <button v-if="result.templateApplication.pageConflict.canApply" class="button button-quiet button-compact" type="button" :disabled="disabled" @click="resume('apply')">
        按模板统一各节
      </button>
      <button class="button button-primary button-compact" type="button" :disabled="disabled" @click="resume('skip')">
        保留页面，仅继续其余项
      </button>
    </div>
    <p v-if="result.templateApplication.pageConflict && !result.templateApplication.rulesVerified" class="template-result-note">
      此操作只保留页面设置，不补齐字号或目录规则，也不代表版面验收通过。
    </p>
    <button v-else-if="!result.templateApplication.rulesVerified && (!result.templateApplication.unresolvedRequirements?.length || result.templateApplication.questions?.length || result.templateApplication.results.some(rule => rule.state === 'pending' || rule.state === 'awaitingVerification'))" class="button button-quiet button-compact"
      type="button" :disabled="disabled" @click="resume()">继续处理未完成项</button>
  </section>
</template>

<style scoped>
.template-page-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.template-result {
  flex: none;
  margin: 0 14px 8px;
  padding: 10px 12px;
  border: 1px solid var(--studio-border);
  border-radius: 12px;
  background: var(--studio-subtle);
  overflow: auto;
  max-height: min(32vh, 14rem);
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.template-result.is-compact {
  padding: 0;
  border: 0;
  background: transparent;
}

.template-result.is-compact .step-details {
  margin-top: 0;
}
.template-result-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.template-result-list li {
  display: flex;
  align-items: baseline;
  gap: 6px;
  line-height: 1.5;
}

.result-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--studio-muted);
  flex-shrink: 0;
  transform: translateY(-1px);
}

.template-result-list li[data-state='addressed'] .result-dot {
  background: var(--studio-success);
}

.template-result-list li[data-state='needsDecision'] .result-dot,
.template-result-list li[data-state='pending'] .result-dot {
  background: var(--studio-accent);
}

.result-reason {
  color: var(--studio-muted);
}

.template-result-note {
  margin: 0;
  color: var(--studio-accent);
  line-height: 1.5;
}

.template-question {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--studio-surface);
  border: 1px solid var(--studio-border);
}

.template-question label {
  font-size: 11.5px;
  color: var(--studio-text);
  line-height: 1.45;
}

.template-question select {
  width: fit-content;
  min-width: 132px;
  height: 30px;
  padding: 0 28px 0 10px;
  border-radius: 9px;
  border: 1px solid var(--studio-control-border);
  background-color: var(--studio-control-bg);
  color: var(--studio-text);
  font: inherit;
  font-size: 12px;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}

.template-question select:hover:not(:disabled) {
  background-color: var(--studio-control-hover);
  border-color: var(--studio-border-strong);
}
</style>
