<script setup lang="ts">
import { MessageSquare } from '@lucide/vue'
import { ref, useId } from 'vue'
import { useStudioAccount } from '../composables/useStudioAccount'
import { accountRequest } from '../lib/studio-account'
import WorkspaceDialog from './WorkspaceDialog.vue'

const props = defineProps<{ workspaceId: string }>()
const { showDetails } = useStudioAccount()
const id = useId()
const maxLength = 2000
const open = ref(false)
const draft = ref('')
const busy = ref(false)
const sent = ref(false)
const invalid = ref(false)
const error = ref('')

function show() {
  sent.value = false
  invalid.value = false
  error.value = ''
  open.value = true
}

async function submit() {
  if (busy.value) return
  if (sent.value) {
    open.value = false
    return
  }
  const message = draft.value.trim()
  invalid.value = !message
  if (invalid.value) return
  busy.value = true
  error.value = ''
  try {
    await accountRequest('feedback', 'POST', { message }, props.workspaceId)
    sent.value = true
    draft.value = ''
  } catch (cause) {
    const failure = cause as { status?: number; message?: string }
    if (failure.status === 401) showDetails(401)
    error.value = failure.status && failure.message ? failure.message : '反馈暂未提交，请稍后重试。'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <button class="button button-quiet feedback-trigger" type="button" aria-haspopup="dialog" @click="show">
    <MessageSquare :size="16" aria-hidden="true" />
    <span>反馈</span>
  </button>
  <WorkspaceDialog v-model:open="open" :labelled-by="id + '-title'" :busy="busy">
    <form class="feedback-form" @submit.prevent="submit">
      <h2 :id="id + '-title'">意见反馈</h2>
      <div v-if="!sent" class="feedback-field">
        <label :for="id + '-message'">反馈内容</label>
        <textarea
          :id="id + '-message'"
          v-model="draft"
          rows="5"
          :maxlength="maxLength"
          :readonly="busy"
          :aria-invalid="invalid || undefined"
          :aria-describedby="id + '-hint' + (invalid ? ' ' + id + '-invalid' : '')"
          placeholder="请描述遇到的问题或想改进的地方"
          required
          autofocus
          @input="invalid = false"
        />
        <small :id="id + '-hint'">最多 2,000 字，发送给文序管理员。</small>
        <p v-if="invalid" :id="id + '-invalid'" class="error-note" role="alert">请输入反馈内容。</p>
      </div>
      <p class="feedback-status" role="status">{{ sent ? '反馈已提交。' : busy ? '正在提交反馈…' : '' }}</p>
      <p v-if="error" class="error-note" role="alert">{{ error }}</p>
      <div class="feedback-actions">
        <button v-if="!sent" class="button button-quiet" type="button" :disabled="busy" @click="open = false">取消</button>
        <button class="button button-primary" type="submit" :disabled="busy">{{ sent ? '完成' : '提交反馈' }}</button>
      </div>
    </form>
  </WorkspaceDialog>
</template>

<style scoped>
.feedback-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 36px;
  padding: 0 10px;
  white-space: nowrap;
}

.feedback-form {
  display: grid;
  gap: 14px;
  width: min(440px, calc(100vw - 32px));
  max-height: min(560px, calc(100dvh - 32px));
  overflow: auto;
  padding: 22px;
}

.feedback-form h2 { margin: 0; font-size: 20px; font-weight: 600; }
.feedback-form p { margin: 0; }
.feedback-status:empty { position: absolute; }
.feedback-field { display: grid; gap: 7px; }
.feedback-field label { font-weight: 500; }
.feedback-field small { color: var(--studio-muted); }
.feedback-field textarea {
  min-width: 0;
  min-height: 112px;
  padding: 10px 12px;
  border: 1px solid var(--studio-border-strong);
  border-radius: 8px;
  background: var(--studio-surface);
  color: inherit;
  font: inherit;
  resize: vertical;
}
.feedback-field textarea:focus-visible { outline: 2px solid var(--studio-focus); outline-offset: 2px; }
.feedback-field textarea::placeholder { color: var(--studio-muted); opacity: 1; }
.feedback-actions { display: flex; justify-content: flex-end; gap: 8px; }
</style>
