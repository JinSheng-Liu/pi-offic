<script setup lang="ts">
import { ref } from 'vue'
import App from './App.vue'
import StudioAccount from './components/StudioAccount.vue'
import StudioSignIn from './components/StudioSignIn.vue'
import { provideStudioAccount } from './composables/useStudioAccount'

const { canEnter, entered, session, workspaceId, workspaceEmail } = provideStudioAccount()
const workspace = ref<InstanceType<typeof App> | null>(null)

function canSignIn(email: string) {
  return email.toLowerCase() === workspaceEmail.value || !workspace.value?.hasUnsavedChanges()
}
</script>

<template>
  <App v-if="entered" v-show="canEnter" :key="workspaceId" ref="workspace" />
  <StudioSignIn v-if="!canEnter" :can-sign-in="canSignIn" />
  <StudioAccount v-if="session" :before-logout="() => workspace?.prepareLogout() ?? false" />
</template>
