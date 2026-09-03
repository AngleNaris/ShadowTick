export type ThemeMode = 'dark' | 'light'

const THEME_KEY = 'shadowtick.theme.v1'
const ACCENT_KEY = 'shadowtick.accent.v1'
export const DEFAULT_ACCENT = '#7bdff2'

export const isHexColor = (value: string) => /^#[0-9a-f]{6}$/i.test(value)

export const readThemeMode = (): ThemeMode =>
  localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark'

export const readAccentColor = () => {
  const stored = localStorage.getItem(ACCENT_KEY) ?? ''
  return isHexColor(stored) ? stored.toLowerCase() : DEFAULT_ACCENT
}

export const applyTheme = (mode: ThemeMode, accent: string) => {
  const safeAccent = isHexColor(accent) ? accent.toLowerCase() : DEFAULT_ACCENT
  document.documentElement.dataset.theme = mode
  document.documentElement.style.colorScheme = mode
  document.documentElement.style.setProperty('--user-accent', safeAccent)
}

export const saveTheme = (mode: ThemeMode, accent: string) => {
  const safeAccent = isHexColor(accent) ? accent.toLowerCase() : DEFAULT_ACCENT
  localStorage.setItem(THEME_KEY, mode)
  localStorage.setItem(ACCENT_KEY, safeAccent)
  applyTheme(mode, safeAccent)
}

export const applyStoredTheme = () => applyTheme(readThemeMode(), readAccentColor())
