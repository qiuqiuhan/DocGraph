import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import Documents from './pages/Documents'
import Settings from './pages/Settings'
import Workbench from './pages/Workbench'
import { api } from './api'
import { applyTheme, readTheme, watchSystemTheme, type ThemeMode } from './theme'

type Route = { name: 'docs' } | { name: 'all' } | { name: 'settings' } | { name: 'doc'; id: number }

const THEME_ICON: Record<ThemeMode, string> = { light: '☀', dark: '☾', system: '◐' }
const THEME_LABEL: Record<ThemeMode, string> = { light: '浅色', dark: '深色', system: '跟随系统' }
const THEME_NEXT: Record<ThemeMode, ThemeMode> = { light: 'dark', dark: 'system', system: 'light' }

function parseRoute(): Route {
  const h = window.location.hash.replace(/^#/, '')
  if (h.startsWith('/doc/')) {
    const id = Number(h.slice(5))
    if (Number.isFinite(id) && id > 0) return { name: 'doc', id }
  }
  if (h === '/all') return { name: 'all' }
  if (h === '/settings') return { name: 'settings' }
  return { name: 'docs' }
}

export default function App() {
  const [route, setRoute] = useState<Route>(parseRoute())
  const [version, setVersion] = useState('')
  const [theme, setTheme] = useState<ThemeMode>(readTheme())
  const navRef = useRef<HTMLElement>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  const [pill, setPill] = useState({ left: 0, width: 0, ready: false })

  const routeKey = route.name === 'doc' ? `doc-${route.id}` : route.name
  const activeIndex = route.name === 'settings' ? 1 : 0

  useEffect(() => {
    applyTheme(theme)
  }, [theme])

  useEffect(() => watchSystemTheme(theme), [theme])

  useEffect(() => {
    const onHash = () => setRoute(parseRoute())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => {
    api
      .health()
      .then((h) => setVersion(h.version))
      .catch(() => {})
  }, [])

  const go = (hash: string) => {
    window.location.hash = hash
  }

  // 切页时回到顶部：否则从滚动过的文档库点进设置，会停在新页中间，看着像「页面位置变了」
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [routeKey])

  // 顶部分段控件的滑块跟着当前页滑动
  const syncPill = () => {
    const nav = navRef.current
    const el = itemRefs.current[activeIndex]
    if (!nav || !el) return
    const nb = nav.getBoundingClientRect()
    const eb = el.getBoundingClientRect()
    setPill({ left: eb.left - nb.left, width: eb.width, ready: true })
  }

  useLayoutEffect(() => {
    syncPill()
  }, [activeIndex])

  useEffect(() => {
    const onResize = () => syncPill()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [activeIndex])

  const themeTitle = `主题：${THEME_LABEL[theme]}（点击切到${THEME_LABEL[THEME_NEXT[theme]]}）`

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand" onClick={() => go('#/')} role="button" tabIndex={0}>
          <span className="logo" aria-hidden="true">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M2.6 6.6a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v10.8a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2z" />
              <path d="M5.4 9.4h3.8M5.4 12.6h3.8" />
              <circle cx="17.4" cy="15" r="3.4" />
              <path d="M19.8 17.4l1.6 1.6" />
            </svg>
          </span>
          <div className="brand-text">
            <div className="brand-name">DocGraph</div>
            <div className="brand-sub">需求文档可视化分析</div>
          </div>
        </div>

        <nav className="nav" ref={navRef} aria-label="主导航">
          <span
            className={pill.ready ? 'nav-pill ready' : 'nav-pill'}
            aria-hidden="true"
            style={{ transform: `translateX(${pill.left}px)`, width: pill.width, opacity: pill.ready ? 1 : 0 }}
          />
          <button
            ref={(el) => {
              itemRefs.current[0] = el
            }}
            className={route.name !== 'settings' ? 'nav-item active' : 'nav-item'}
            aria-current={route.name !== 'settings' ? 'page' : undefined}
            onClick={() => go('#/')}
          >
            文档库
          </button>
          <button
            ref={(el) => {
              itemRefs.current[1] = el
            }}
            className={route.name === 'settings' ? 'nav-item active' : 'nav-item'}
            aria-current={route.name === 'settings' ? 'page' : undefined}
            onClick={() => go('#/settings')}
          >
            设置
          </button>
        </nav>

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
          <div className="version">{version ? `v${version}` : ''}</div>
        </div>
      </header>

      <main key={routeKey} className={route.name === 'doc' ? 'main main-flush' : 'main'}>
        {route.name === 'docs' && <Documents />}
        {route.name === 'all' && <Documents all />}
        {route.name === 'settings' && <Settings />}
        {route.name === 'doc' && <Workbench docId={route.id} />}
      </main>
    </div>
  )
}
