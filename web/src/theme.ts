const KEY = 'docgraph.theme'

export type ThemeMode = 'light' | 'dark' | 'system'

export function readTheme(): ThemeMode {
  try {
    const v = localStorage.getItem(KEY)
    if (v === 'light' || v === 'dark' || v === 'system') return v
  } catch {
    /* localStorage 不可用时按跟随系统处理 */
  }
  return 'system'
}

function prefersDark(): boolean {
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

export function resolveDark(mode: ThemeMode): boolean {
  return mode === 'dark' || (mode === 'system' && prefersDark())
}

export function applyTheme(mode: ThemeMode, persist = true) {
  const dark = resolveDark(mode)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  document.documentElement.dataset.themeMode = mode
  if (persist) {
    try {
      localStorage.setItem(KEY, mode)
    } catch {
      /* 忽略存储异常，主题仍在本次会话生效 */
    }
  }
}

// 供 index.html 的首屏脚本复用同一套判定，避免刷新时先闪一下浅色
export function watchSystemTheme(mode: ThemeMode): () => void {
  const mq = window.matchMedia('(prefers-color-scheme: dark)')
  const onChange = () => {
    if (mode === 'system') applyTheme('system', false)
  }
  mq.addEventListener('change', onChange)
  return () => mq.removeEventListener('change', onChange)
}