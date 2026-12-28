import { useEffect, useState } from 'react'
import Documents from './pages/Documents'
import Settings from './pages/Settings'
import Workbench from './pages/Workbench'
import { applyTheme, readTheme, watchSystemTheme, type ThemeMode } from './theme'

type Route = { name: 'docs' } | { name: 'settings' } | { name: 'doc'; id: number }

const THEME_ICON: Record<ThemeMode, string> = { light: '☀', dark: '☾', system: '◐' }
const THEME_LABEL: Record<ThemeMode, string> = { light: '浅色', dark: '深色', system: '跟随系统' }
const THEME_NEXT: Record<ThemeMode, ThemeMode> = { light: 'dark', dark: 'system', system: 'light' }

function parseRoute(): Route {
  const h = window.location.hash.replace(/^#/, '')
  if (h.startsWith('/doc/')) {
    const id = Number(h.slice(5))
    if (Number.isFinite(id) && id > 0) return { name: 'doc', id }
  }
  if (h === '/settings') return { name: 'settings' }
  return { name: 'docs' }
}

export default function App() {
  const [route, setRoute] = useState<Route>(parseRoute())
  const [theme, setTheme] = useState<ThemeMode>(readTheme())

  const routeKey = route.name === 'doc' ? `doc-${route.id}` : route.name

  useEffect(() => {
    applyTheme(theme)
  }, [theme])

  useEffect(() => watchSystemTheme(theme), [theme])

  useEffect(() => {
    const onHash = () => setRoute(parseRoute())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const go = (hash: string) => {
    window.location.hash = hash
  }

  // 切页时回到顶部：否则从滚动过的文档库点进设置，会停在新页中间，看着像「页面位置变了」
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [routeKey])

  const themeTitle = `主题：${THEME_LABEL[theme]}（点击切到${THEME_LABEL[THEME_NEXT[theme]]}）`

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand" onClick={() => go('#/')} role="button" tabIndex={0}>
          <span className="logo" aria-hidden="true">
            <svg viewBox="0 0 64 64">
              <defs>
                <linearGradient id="dgLogoGrad" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stopColor="#FF5E3A" />
                  <stop offset="100%" stopColor="#FF9500" />
                </linearGradient>
              </defs>
              <rect width="64" height="64" rx="16" fill="url(#dgLogoGrad)" />
              <rect x="15" y="13" width="26" height="34" rx="5" fill="#FFFFFF" fillOpacity="0.3" />
              <line x1="20" y1="21" x2="34" y2="21" stroke="#FFFFFF" strokeOpacity="0.7" strokeWidth="2.6" strokeLinecap="round" />
              <line x1="20" y1="27" x2="30" y2="27" stroke="#FFFFFF" strokeOpacity="0.7" strokeWidth="2.6" strokeLinecap="round" />
              <path d="M27 38L39 30M27 38L43 44M39 30L43 44" stroke="#FFFFFF" strokeWidth="2.8" strokeLinecap="round" />
              <circle cx="27" cy="38" r="4.2" fill="#FFFFFF" />
              <circle cx="39" cy="30" r="4.2" fill="#FFFFFF" />
              <circle cx="43" cy="44" r="4.2" fill="#FFFFFF" />
            </svg>
          </span>
          <div className="brand-text">
            <div className="brand-name">DocGraph</div>
            <div className="brand-sub">需求文档可视化分析</div>
          </div>
        </div>

        <div className="topbar-right">
          <button
            className="theme-btn"
            title={themeTitle}
            aria-label={`主题：${THEME_LABEL[theme]}`}
            onClick={() => setTheme(THEME_NEXT[theme])}
          >
            <span aria-hidden="true">{THEME_ICON[theme]}</span>
            <span className="theme-btn-label">{THEME_LABEL[theme]}</span>
          </button>
          <button
            className={route.name === 'settings' ? 'icon-btn active' : 'icon-btn'}
            title="设置"
            aria-label="设置"
            aria-current={route.name === 'settings' ? 'page' : undefined}
            onClick={() => go('#/settings')}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="3.1" />
              <path d="M19.2 13.6a7.6 7.6 0 0 0 0-3.2l1.6-1.2-1.6-2.8-1.9.8a7.7 7.7 0 0 0-2.8-1.6L14.2 3h-3.2l-.3 2.6a7.7 7.7 0 0 0-2.8 1.6l-1.9-.8-1.6 2.8 1.6 1.2a7.6 7.6 0 0 0 0 3.2l-1.6 1.2 1.6 2.8 1.9-.8a7.7 7.7 0 0 0 2.8 1.6l.3 2.6h3.2l.3-2.6a7.7 7.7 0 0 0 2.8-1.6l1.9.8 1.6-2.8z" />
            </svg>
          </button>
        </div>
      </header>

      <main
        key={routeKey}
        className={route.name === 'doc' ? 'main main-flush' : route.name === 'docs' ? 'main main-bleed' : 'main'}
      >
        {route.name === 'docs' && <Documents />}
        {route.name === 'settings' && <Settings />}
        {route.name === 'doc' && <Workbench docId={route.id} />}
      </main>
    </div>
  )
}
