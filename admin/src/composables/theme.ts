import { computed, ref } from 'vue'

export type ColorSchemePreference = 'light' | 'dark' | null

const STORAGE_KEY = 'wenxu-admin-color-scheme'
const media = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-color-scheme: dark)')
  : null

function readStored(): ColorSchemePreference {
  try {
    const val = localStorage.getItem(STORAGE_KEY)
    return val === 'light' || val === 'dark' ? val : null
  } catch {
    return null
  }
}

const storedScheme = ref<ColorSchemePreference>(readStored())
const systemDark = ref(Boolean(media?.matches))

function syncMeta(pref: ColorSchemePreference) {
  if (typeof document === 'undefined') return
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')
  if (meta) meta.content = pref ?? 'light dark'
}

if (media) {
  media.addEventListener('change', (event) => {
    systemDark.value = event.matches
  })
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return
    storedScheme.value = event.newValue === 'light' || event.newValue === 'dark' ? event.newValue : null
    syncMeta(storedScheme.value)
  })
}

export const effectiveScheme = computed<'light' | 'dark'>(() => {
  if (storedScheme.value) return storedScheme.value
  return systemDark.value ? 'dark' : 'light'
})

export const isSystemScheme = computed(() => storedScheme.value === null)

export function toggleColorScheme() {
  const target: 'light' | 'dark' = effectiveScheme.value === 'dark' ? 'light' : 'dark'
  const systemCurrent: 'light' | 'dark' = systemDark.value ? 'dark' : 'light'
  const next: ColorSchemePreference = target === systemCurrent ? null : target
  storedScheme.value = next
  syncMeta(next)
  try {
    if (next === null) localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, next)
  } catch {
    // Storage blocked; theme still applies to current session.
  }
}
