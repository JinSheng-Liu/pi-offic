<script setup lang="ts">
import { LoaderCircle, X } from '@lucide/vue'
import WorkspaceDialog from './WorkspaceDialog.vue'

const settingsOpen = defineModel<boolean>('settingsOpen', { required: true })
const modelBaseUrl = defineModel<string>('modelBaseUrl', { required: true })
const modelName = defineModel<string>('modelName', { required: true })
const modelApiKey = defineModel<string>('modelApiKey', { required: true })
const deleteDialogOpen = defineModel<boolean>('deleteDialogOpen', { required: true })
defineProps<{ modelConfigured: boolean; settingsSaving: boolean; deletingId: string; deleteName: string | null }>()
const emit = defineEmits<{ saveSettings: []; confirmDelete: [] }>()
</script>

<template>
  <WorkspaceDialog v-model:open="settingsOpen" label="模型设置" :busy="settingsSaving">
    <form class="settings-dialog" aria-labelledby="settings-title" @submit.prevent="emit('saveSettings')">
      <header class="settings-header">
        <h2 id="settings-title">模型服务设置</h2>
        <button class="icon-button" type="button" aria-label="关闭" @click="settingsOpen = false">
          <X :size="16" />
        </button>
      </header>
      <label class="setting-field">
        <span>服务地址</span>
        <input v-model="modelBaseUrl" type="url" required placeholder="https://api.openai.com/v1" />
      </label>
      <label class="setting-field">
        <span>模型名称</span>
        <input v-model="modelName" required maxlength="100" placeholder="gpt-4o-mini" />
      </label>
      <label class="setting-field">
        <span>API 密钥</span>
        <input
          v-model="modelApiKey"
          type="password"
          autocomplete="new-password"
          maxlength="500"
          :placeholder="modelConfigured ? '留空以保持当前密钥' : '输入服务 API 密钥'"
        />
      </label>
      <p class="settings-privacy">
        设置仅在本次运行期间有效。
      </p>
      <footer class="settings-actions">
        <button class="button button-quiet" type="button" @click="settingsOpen = false">取消</button>
        <button
          class="button button-primary"
          type="submit"
          :disabled="settingsSaving || (!modelApiKey && !modelConfigured)"
        >
          <LoaderCircle v-if="settingsSaving" :size="14" class="spin" />
          <span>保存设置</span>
        </button>
      </footer>
    </form>
  </WorkspaceDialog>

  <!-- 永久删除文稿确认弹窗 -->
  <WorkspaceDialog v-model:open="deleteDialogOpen" label="永久删除文稿" :busy="Boolean(deletingId)">
    <div v-if="deleteName !== null" class="settings-dialog delete-dialog" aria-labelledby="delete-doc-title">
      <header class="settings-header">
        <div>
          <h2 id="delete-doc-title">永久删除文稿？</h2>
          <p>
            删除“{{ deleteName }}”后无法恢复。
          </p>
        </div>
        <button
          class="icon-button"
          type="button"
          aria-label="关闭"
          :disabled="Boolean(deletingId)"
          @click="deleteDialogOpen = false"
        >
          <X :size="16" />
        </button>
      </header>
      <footer class="settings-actions">
        <button
          class="button button-quiet"
          type="button"
          :disabled="Boolean(deletingId)"
          @click="deleteDialogOpen = false"
        >
          取消
        </button>
        <button
          class="button button-primary"
          type="button"
          :disabled="Boolean(deletingId)"
          @click="emit('confirmDelete')"
        >
          <LoaderCircle v-if="deletingId" :size="14" class="spin" />
          <span>{{ deletingId ? '正在删除…' : '永久删除' }}</span>
        </button>
      </footer>
    </div>
  </WorkspaceDialog>
</template>
