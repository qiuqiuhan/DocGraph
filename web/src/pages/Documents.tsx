import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, ApiError } from '../api'
import ConfirmDialog from '../components/ConfirmDialog'
import type { ChunkRow, Doc } from '../types'

type Filter = 'all' | 'done' | 'todo' | 'running'
type ViewMode = 'list' | 'grid'
type SortKey = 'updated' | 'name' | 'size'

const STATUS_LABEL: Record<string, string> = {
  uploaded: '待解析',
  parsing: '解析中',
  parsed: '待分析',
  analyzing: '分析中',
  completed: '已完成分析',
  failed: '失败',
}

// 有解析/分析任务在跑时轮询；uploaded 也算（解析任务刚入队时文档还是「待解析」）
const LIVE = new Set(['uploaded', 'parsing', 'analyzing'])
// 「处理中」筛选只算真正在跑的解析/分析
const RUNNING = new Set(['parsing', 'analyzing'])
const TODO = new Set(['uploaded', 'parsed', 'failed'])

const FILTERS: { key: Filter; label: string; dot?: 'done' | 'todo' | 'run' }[] = [
  { key: 'all', label: '全部文档' },
  { key: 'done', label: '已完成分析', dot: 'done' },
  { key: 'todo', label: '待分析', dot: 'todo' },
  { key: 'running', label: '处理中', dot: 'run' },
]

interface DocStats {
  roles: number
  features: number
  processes: number
  states: number
  fields: number
  issues: { title: string; detail: string }[]
}

function fmtSize(n: number) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

function fmtChars(n: number) {
  if (!n) return '0 字'
  if (n < 10000) return `${n} 字`
  return `${(n / 10000).toFixed(1)} 万字`
}

function fmtTime(iso: string) {
  if (!iso) return '-'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const p = (x: number) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

// 列表里的时间压短：当天只给时分，跨天给「月-日 时:分」
function fmtShortTime(iso: string) {
  if (!iso) return '-'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const p = (x: number) => String(x).padStart(2, '0')
  const now = new Date()
  const sameDay =
    d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  return sameDay ? `${p(d.getHours())}:${p(d.getMinutes())}` : `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function extOf(d: Doc) {
  return String(d.ext || '').replace(/^\./, '').toLowerCase()
}

function timeOf(iso: string) {
  const t = new Date(iso).getTime()
  return Number.isNaN(t) ? 0 : t
}

function statusInfo(d: Doc) {
  const label = STATUS_LABEL[d.status] ?? d.status
  if (d.status === 'completed') return { label, cls: 'b-done' }
  if (d.status === 'failed') return { label, cls: 'b-fail' }
  if (d.status === 'parsing' || d.status === 'analyzing') return { label, cls: 'b-run' }
  if (d.status === 'parsed') return { label, cls: 'b-todo' }
  return { label, cls: 'b-idle' }
}

// 从 extraction JSON 里数出六类要素；结构缺失时一律按 0 处理
function statsOf(ext: any): DocStats {
  const arr = (k: string) => (Array.isArray(ext?.[k]) ? ext[k] : [])
  const machineStates = arr('states').reduce(
    (s: number, sm: any) => s + (Array.isArray(sm?.states) ? sm.states.length : 0),
    0,
  )
  return {
    roles: arr('roles').length,
    features: arr('features').length,
    processes: arr('processes').length,
    states: machineStates || arr('states').length,
    fields: arr('fields').length,
    issues: arr('issues').map((i: any) => ({ title: i?.title || '未命名疑点', detail: i?.detail || '' })),
  }
}

export default function Documents() {
  const [docs, setDocs] = useState<Doc[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [uploading, setUploading] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [pending, setPending] = useState<Doc | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [analyzingId, setAnalyzingId] = useState<number | null>(null)

  // 左栏筛选 / 中栏搜索排序视图 / 右栏选中项
  const [filter, setFilter] = useState<Filter>('all')
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<SortKey>('updated')
  const [view, setView] = useState<ViewMode>('list')
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)

  // 每份文档的拆解统计（列表里的 角色/功能/疑点 小胶囊和右栏概览共用）
  const [stats, setStats] = useState<Record<number, DocStats | null>>({})
  const statsRef = useRef<Map<number, DocStats | null>>(new Map())

  // 原文预览
  const [source, setSource] = useState<{ doc: Doc; items: ChunkRow[] } | null>(null)
  const [sourceLoading, setSourceLoading] = useState(false)

  const fileRef = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    try {
      const res = await api.listDocs()
      setDocs(res.items)
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  // 有运行中的任务时轮询
  useEffect(() => {
    const active = docs.some((d) => LIVE.has(d.status))
    if (!active) return
    const timer = window.setInterval(load, 1500)
    return () => window.clearInterval(timer)
  }, [docs, load])

  const loadStats = useCallback(async (id: number) => {
    if (statsRef.current.has(id)) return
    statsRef.current.set(id, null)
    try {
      const vs = await api.versions(id)
      const cur = vs.items.find((v) => v.is_current) ?? vs.items[0]
      if (!cur) return
      const detail = await api.version(cur.id)
      let ext: any = null
      try {
        ext = JSON.parse(detail.extraction)
      } catch {
        ext = null
      }
      const s = statsOf(ext)
      statsRef.current.set(id, s)
      setStats((prev) => ({ ...prev, [id]: s }))
    } catch {
      // 没有版本或接口失败时保持 null：界面显示「尚未拆解」，不编造数字
      statsRef.current.set(id, null)
      setStats((prev) => ({ ...prev, [id]: null }))
    }
  }, [])

  // 已完成文档的统计预取（列表胶囊要用），最多 12 份，避免一次打太多请求
  useEffect(() => {
    docs
      .filter((d) => d.status === 'completed')
      .slice(0, 12)
      .forEach((d) => void loadStats(d.id))
  }, [docs, loadStats])

  // 分析从「分析中」变成「已完成」时，丢掉旧的空统计重新取一次
  const prevStatus = useRef<Record<number, string>>({})
  useEffect(() => {
    docs.forEach((d) => {
      const prev = prevStatus.current[d.id]
      if (d.status === 'completed' && prev && prev !== 'completed') {
        statsRef.current.delete(d.id)
        setStats((p) => {
          const next = { ...p }
          delete next[d.id]
          return next
        })
        void loadStats(d.id)
      }
      prevStatus.current[d.id] = d.status
    })
  }, [docs, loadStats])

  // 文档变化后保证右栏有一个合法选中项
  useEffect(() => {
    if (docs.length === 0) {
      if (selectedId !== null) setSelectedId(null)
      return
    }
    if (selectedId == null || !docs.some((d) => d.id === selectedId)) {
      setSelectedId(docs[0].id)
    }
  }, [docs, selectedId])

  useEffect(() => {
    if (!menuOpen) return
    const close = () => setMenuOpen(false)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [menuOpen])

  async function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return
    setUploading(true)
    setNotice('')
    for (const file of Array.from(files)) {
      try {
        const res = await api.upload(file)
        setNotice(`已上传「${res.document.file_name}」，正在解析…`)
      } catch (e) {
        if (e instanceof ApiError && e.code === 1003) {
          const name = e.data?.file_name ?? ''
          setNotice(`「${file.name}」已存在（同名记录：${name}），未重复存储；如需重传请先删除那条记录（失败状态的记录可直接覆盖重传）`)
        } else {
          setError(e instanceof Error ? e.message : '上传失败')
        }
      }
    }
    setUploading(false)
    if (fileRef.current) fileRef.current.value = ''
    load()
  }

  async function handleDelete(doc: Doc) {
    setPending(doc)
  }

  async function confirmDelete() {
    const doc = pending
    if (!doc) return
    setDeleting(true)
    try {
      await api.remove(doc.id)
      statsRef.current.delete(doc.id)
      setStats((prev) => {
        const next = { ...prev }
        delete next[doc.id]
        return next
      })
      setPending(null)
      if (selectedId === doc.id) setSelectedId(null)
      load()
    } catch (e) {
      setError(e instanceof Error ? e.message : '删除失败')
    } finally {
      setDeleting(false)
    }
  }

  async function handleAnalyze(doc: Doc) {
    setAnalyzingId(doc.id)
    setError('')
    try {
      await api.analyze(doc.id)
      setNotice(`已开始分析「${doc.file_name}」，通常需要 30–120 秒`)
      load()
    } catch (e) {
      setError(e instanceof Error ? e.message : '分析失败')
    } finally {
      setAnalyzingId(null)
    }
  }

  async function handleRetry(doc: Doc) {
    try {
      await api.retry(doc.id)
      setNotice(`已重新提交「${doc.file_name}」`)
      load()
    } catch (e) {
      setError(e instanceof Error ? e.message : '重试失败')
    }
  }

  async function openSource(doc: Doc) {
    setSource({ doc, items: [] })
    setSourceLoading(true)
    try {
      const res = await api.chunks(doc.id, [])
      setSource({ doc, items: res.items })
    } catch (e) {
      setSource(null)
      setError(e instanceof Error ? e.message : '原文读取失败')
    } finally {
      setSourceLoading(false)
    }
  }

  const done = docs.filter((d) => d.status === 'completed').length
  const running = docs.filter((d) => RUNNING.has(d.status)).length
  const todo = docs.filter((d) => TODO.has(d.status)).length
  const totalChars = docs.reduce((s, d) => s + (d.char_count || 0), 0)
  const progress = docs.length ? Math.round((done / docs.length) * 100) : 0

  const formatCounts = useMemo(() => {
    const m: Record<string, number> = {}
    for (const d of docs) {
      const e = extOf(d)
      const key = e === 'markdown' ? 'md' : e
      m[key] = (m[key] || 0) + 1
    }
    return m
  }, [docs])

  const filtered = useMemo(() => {
    let list = docs
    if (filter === 'done') list = list.filter((d) => d.status === 'completed')
    if (filter === 'todo') list = list.filter((d) => TODO.has(d.status))
    if (filter === 'running') list = list.filter((d) => RUNNING.has(d.status))
    const qq = q.trim().toLowerCase()
    if (qq) list = list.filter((d) => d.file_name.toLowerCase().includes(qq))
    const next = [...list]
    next.sort((a, b) => {
      if (sort === 'name') return a.file_name.localeCompare(b.file_name, 'zh-Hans-CN')
      if (sort === 'size') return (b.size_bytes || 0) - (a.size_bytes || 0)
      return timeOf(b.updated_at) - timeOf(a.updated_at)
    })
    return next
  }, [docs, filter, q, sort])

  const sel = docs.find((d) => d.id === selectedId) ?? null
  const selStats = sel ? stats[sel.id] : undefined
  const selStatus = sel ? statusInfo(sel) : null
  const canOpen = !!sel && ['completed', 'analyzing', 'parsed'].includes(sel.status)
  const canViewSource = !!sel && sel.status !== 'uploaded' && sel.status !== 'parsing'

  const filterCount = (key: Filter) => {
    if (key === 'done') return done
    if (key === 'todo') return todo
    if (key === 'running') return running
    return docs.length
  }
  const activeLabel = FILTERS.find((f) => f.key === filter)?.label ?? '全部文档'

  // 右栏统计卡片：六类要素，疑点单独用暖色强调
  const tiles: { key: keyof DocStats; label: string; accent?: boolean }[] = [
    { key: 'roles', label: '角色' },
    { key: 'features', label: '功能' },
    { key: 'processes', label: '流程' },
    { key: 'states', label: '状态' },
    { key: 'fields', label: '字段' },
    { key: 'issues', label: '疑点', accent: true },
  ]
  const tileValue = (key: keyof DocStats) => {
    if (!selStats) return '—'
    return key === 'issues' ? selStats.issues.length : selStats[key]
  }

  const openGraph = (doc: Doc) => {
    window.location.hash = `#/doc/${doc.id}`
  }

  return (
    <div className="dl">
      {/* ---------------- 左栏：上传 + 分类 + 文件格式 + 总进度 ---------------- */}
      <aside className="dl-rail">
        <button className="btn primary dl-upload" disabled={uploading} onClick={() => fileRef.current?.click()}>
          {uploading ? '上传中…' : '＋ 上传文档'}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".txt,.md,.docx,.pdf"
          multiple
          hidden
          onChange={(e) => handleFiles(e.target.files)}
        />

        <div
          className={dragging ? 'dl-drop dragging' : 'dl-drop'}
          onDragOver={(e) => {
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault()
            setDragging(false)
            handleFiles(e.dataTransfer.files)
          }}
          onClick={() => fileRef.current?.click()}
          role="button"
          tabIndex={0}
        >
          <span className="dl-drop-ico" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 15V7" />
              <path d="M9 10.2 12 7l3 3.2" />
              <path d="M5.5 16.4A3.4 3.4 0 0 1 7.2 9.9 5 5 0 0 1 16.8 9.4a3.5 3.5 0 0 1 1.9 6.6" />
            </svg>
          </span>
          <strong>{uploading ? '正在上传…' : '拖拽文档到此处'}</strong>
          <span>支持 md, docx, txt, pdf ≤20MB</span>
        </div>

        <nav className="dl-nav" aria-label="文档筛选">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              className={filter === f.key ? 'dl-nav-item active' : 'dl-nav-item'}
              onClick={() => setFilter(f.key)}
              aria-pressed={filter === f.key}
            >
              {f.key === 'all' ? (
                <span className="dl-nav-ico" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M7 3.8h7.5l3.5 3.5v11a1.9 1.9 0 0 1-1.9 1.9H7a1.9 1.9 0 0 1-1.9-1.9V5.7A1.9 1.9 0 0 1 7 3.8Z" />
                    <path d="M14 3.8v3.7h3.8M8.6 12h6.8M8.6 15.4h4.6" />
                  </svg>
                </span>
              ) : (
                <i className={`dl-dot ${f.dot}`} aria-hidden="true" />
              )}
              <span className="dl-nav-label">{f.label}</span>
              <span className="dl-nav-count">{filterCount(f.key)}</span>
            </button>
          ))}
        </nav>

        <div className="dl-sep" />

        <div className="dl-label">文件格式</div>
        <div className="dl-formats">
          <div className="dl-fmt">
            <span className="file-ico sm md">MD</span>
            <span>Markdown</span>
            <span className="dl-fmt-count">{formatCounts.md || 0}</span>
          </div>
          <div className="dl-fmt">
            <span className="file-ico sm docx">W</span>
            <span>Word</span>
            <span className="dl-fmt-count">{(formatCounts.docx || 0) + (formatCounts.doc || 0)}</span>
          </div>
          {(formatCounts.pdf || 0) > 0 && (
            <div className="dl-fmt">
              <span className="file-ico sm pdf">PDF</span>
              <span>PDF</span>
              <span className="dl-fmt-count">{formatCounts.pdf}</span>
            </div>
          )}
          {(formatCounts.txt || 0) > 0 && (
            <div className="dl-fmt">
              <span className="file-ico sm">TXT</span>
              <span>文本</span>
              <span className="dl-fmt-count">{formatCounts.txt}</span>
            </div>
          )}
        </div>

        <div className="dl-total">
          <div className="dl-total-line">
            总计 <b>{docs.length}</b> 份 · <b>{fmtChars(totalChars)}</b>
          </div>
          <div className="dl-progress" role="img" aria-label={`分析进度 ${done}/${docs.length}`}>
            <span style={{ width: `${progress}%` }} />
          </div>
          <div className="dl-total-line muted">分析进度 {done}/{docs.length}</div>
        </div>
      </aside>

      {/* ---------------- 中栏：列表 ---------------- */}
      <section className="dl-center">
        <div className="dl-center-head">
          <div className="dl-title">
            <h1>{activeLabel}</h1>
            <span className="dl-count">{filtered.length}</span>
          </div>
          <div className="dl-tools">
            <label className="dl-search">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <circle cx="11" cy="11" r="6.4" />
                <path d="m15.6 15.6 3.4 3.4" />
              </svg>
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索文档…" />
            </label>
            <div className="dl-select">
              <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} aria-label="排序方式">
                <option value="updated">最近更新</option>
                <option value="name">按名称</option>
                <option value="size">按大小</option>
              </select>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <path d="m7 10 5 5 5-5" />
              </svg>
            </div>
            <div className="dl-view" role="group" aria-label="展示方式">
              <button
                className={view === 'grid' ? 'dl-view-btn active' : 'dl-view-btn'}
                title="网格视图"
                aria-pressed={view === 'grid'}
                onClick={() => setView('grid')}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                  <rect x="4" y="4" width="6.5" height="6.5" rx="1.4" />
                  <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.4" />
                  <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.4" />
                  <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.4" />
                </svg>
              </button>
              <button
                className={view === 'list' ? 'dl-view-btn active' : 'dl-view-btn'}
                title="列表视图"
                aria-pressed={view === 'list'}
                onClick={() => setView('list')}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                  <path d="M9 6.5h11M9 12h11M9 17.5h11" />
                  <circle cx="4.6" cy="6.5" r="0.9" fill="currentColor" stroke="none" />
                  <circle cx="4.6" cy="12" r="0.9" fill="currentColor" stroke="none" />
                  <circle cx="4.6" cy="17.5" r="0.9" fill="currentColor" stroke="none" />
                </svg>
              </button>
            </div>
          </div>
        </div>

        {error && (
          <div className="banner error dl-banner">
            <span>{error}</span>
            <button className="link" onClick={() => setError('')}>
              知道了
            </button>
          </div>
        )}
        {notice && (
          <div className="banner info dl-banner">
            <span>{notice}</span>
            <button className="link" onClick={() => setNotice('')}>
              知道了
            </button>
          </div>
        )}

        <div className="dl-body">
          {loading ? (
            <div className="dl-empty">
              <h3>加载中…</h3>
              <p>正在读取本地文档记录。</p>
            </div>
          ) : docs.length === 0 ? (
            <div className="dl-empty">
              <svg width="84" height="72" viewBox="0 0 92 80" fill="none" aria-hidden="true">
                <circle cx="46" cy="42" r="34" fill="currentColor" opacity="0.07" />
                <rect x="27" y="16" width="34" height="46" rx="6" fill="var(--surface)" stroke="currentColor" strokeWidth="1.5" />
                <path d="M34 28h20M34 35h20M34 42h12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity="0.5" />
                <path d="M68 16.5l2 4.6 4.6 2-4.6 2-2 4.6-2-4.6-4.6-2 4.6-2z" fill="currentColor" opacity="0.9" />
                <path d="M18 62c6.5 4 13 6 19.5 6" stroke="currentColor" strokeWidth="1.6" strokeDasharray="3 5" strokeLinecap="round" opacity="0.45" />
              </svg>
              <h3>还没有文档</h3>
              <p>上传一份需求文档，大约 30 秒后得到流程图、功能结构图、状态图，以及每个节点的原文依据。</p>
              <button className="btn primary" onClick={() => fileRef.current?.click()}>
                上传第一份文档
              </button>
            </div>
          ) : filtered.length === 0 ? (
            <div className="dl-empty">
              <h3>没有符合条件的文档</h3>
              <p>换个筛选条件，或清空搜索关键词试试。</p>
              <button
                className="btn"
                onClick={() => {
                  setQ('')
                  setFilter('all')
                }}
              >
                查看全部文档
              </button>
            </div>
          ) : (
            <div className={view === 'grid' ? 'dl-grid' : 'dl-list'}>
              {filtered.map((d) => {
                const info = statusInfo(d)
                const st = stats[d.id]
                const isSel = d.id === selectedId
                return (
                  <article
                    key={d.id}
                    className={`dl-row${isSel ? ' selected' : ''}${view === 'grid' ? ' as-grid' : ''}`}
                    onClick={() => setSelectedId(d.id)}
                    onDoubleClick={() => {
                      if (d.status === 'completed' || d.status === 'analyzing' || d.status === 'parsed') openGraph(d)
                    }}
                    tabIndex={0}
                    role="button"
                    aria-pressed={isSel}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        setSelectedId(d.id)
                      }
                    }}
                  >
                    <span className={`file-ico ${extOf(d)}`}>{extOf(d) || '?'}</span>
                    <div className="dl-row-main">
                      <div className="dl-row-name">
                        <span className="nm" title={d.file_name}>
                          {d.file_name}
                        </span>
                        <span className="dl-ext">{extOf(d).toUpperCase()}</span>
                        {/* 待分析/失败这类未完成状态紧跟文件名，已完成状态放到右侧操作区 */}
                        {d.status !== 'completed' && <span className={`badge ${info.cls}`}>{info.label}</span>}
                        {view === 'grid' && d.status === 'completed' && (
                          <span className={`badge ${info.cls}`}>{info.label}</span>
                        )}
                      </div>
                      <div className="dl-row-meta">
                        <span>{fmtSize(d.size_bytes)}</span>
                        <i aria-hidden="true">·</i>
                        <span>{fmtChars(d.char_count || 0)}</span>
                        <i aria-hidden="true">·</i>
                        <span>{fmtShortTime(d.updated_at)}</span>
                        {st && (
                          <span className="dl-chips">
                            <span className="dl-chip">角色 {st.roles}</span>
                            <span className="dl-chip">功能 {st.features}</span>
                            <span className="dl-chip">疑点 {st.issues.length}</span>
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="dl-row-side">
                      {view === 'list' && d.status === 'completed' && <span className={`badge ${info.cls}`}>{info.label}</span>}
                      {d.status === 'parsed' && (
                        <button
                          className="dl-act"
                          disabled={analyzingId === d.id}
                          onClick={(e) => {
                            e.stopPropagation()
                            handleAnalyze(d)
                          }}
                        >
                          {analyzingId === d.id ? '提交中…' : '开始分析'}
                        </button>
                      )}
                      {d.status === 'failed' && (
                        <button
                          className="dl-act"
                          onClick={(e) => {
                            e.stopPropagation()
                            handleRetry(d)
                          }}
                        >
                          重试
                        </button>
                      )}
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </div>
      </section>

      {/* ---------------- 右栏：详情预览 ---------------- */}
      <aside className="dl-panel">
        <div className="dl-panel-head">
          <h2>文档详情预览</h2>
          <div className="dl-panel-tools">
            <button
              className="dl-icon-btn"
              title="关闭预览"
              aria-label="关闭预览"
              onClick={() => setSelectedId(null)}
              disabled={!sel}
            >
              ✕
            </button>
            <div className="dl-menu-wrap">
              <button
                className="dl-icon-btn"
                title="更多操作"
                aria-label="更多操作"
                disabled={!sel}
                onClick={(e) => {
                  e.stopPropagation()
                  setMenuOpen((v) => !v)
                }}
              >
                ⋯
              </button>
              {menuOpen && sel && (
                <div className="dl-menu" onClick={(e) => e.stopPropagation()}>
                  <button
                    onClick={() => {
                      setMenuOpen(false)
                      openGraph(sel)
                    }}
                  >
                    打开可视化图谱
                  </button>
                  <button
                    onClick={() => {
                      setMenuOpen(false)
                      openSource(sel)
                    }}
                  >
                    查看原文
                  </button>
                  <button
                    className="danger"
                    onClick={() => {
                      setMenuOpen(false)
                      handleDelete(sel)
                    }}
                  >
                    删除文档
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {!sel ? (
          <div className="dl-panel-empty">
            <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M7 3.5h7l4 4v13H7z" />
              <path d="M14 3.5v4h4M9.5 11h5M9.5 14.5h5M9.5 18h3" />
            </svg>
            <p>在左侧选择一份文档，查看拆解概览与核心疑点。</p>
          </div>
        ) : (
          <>
            <div className="dl-panel-scroll">
            <div className="dl-doc-head">
              <span className={`file-ico ${extOf(sel)}`}>{extOf(sel) || '?'}</span>
              <h3 title={sel.file_name}>{sel.file_name}</h3>
            </div>
            <div className="dl-doc-meta">
              <span className={`badge ${selStatus?.cls}`}>{selStatus?.label}</span>
              <span className="dl-updated">更新于 {fmtTime(sel.updated_at)}</span>
            </div>

            <div className="dl-actions">
              <button className="btn primary" disabled={!canOpen} onClick={() => openGraph(sel)}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="6" cy="6.5" r="2.2" />
                  <circle cx="18" cy="6.5" r="2.2" />
                  <circle cx="12" cy="17.5" r="2.2" />
                  <path d="M8.2 6.5h7.6M7.2 8.4l3.6 7M16.8 8.4l-3.6 7" />
                </svg>
                打开可视化图谱
              </button>
              <button className="btn" disabled={!canViewSource} onClick={() => openSource(sel)}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M7 3.8h7.5l3.5 3.5v11a1.9 1.9 0 0 1-1.9 1.9H7a1.9 1.9 0 0 1-1.9-1.9V5.7A1.9 1.9 0 0 1 7 3.8Z" />
                  <path d="M14 3.8v3.7h3.8M8.6 12h6.8M8.6 15.4h4.6" />
                </svg>
                查看原文
              </button>
            </div>

            <section className="dl-sec">
              <div className="dl-sec-head">
                <h4>AI 拆解概览</h4>
              </div>
              <div className="dl-stats">
                {tiles.map((t) => (
                  <div key={t.key} className={t.accent ? 'dl-stat accent' : 'dl-stat'}>
                    <span>{t.label}</span>
                    <strong>{tileValue(t.key)}</strong>
                  </div>
                ))}
              </div>
              {selStats === undefined && sel.status === 'completed' && <p className="dl-note">正在读取拆解结果…</p>}
              {selStats === null && <p className="dl-note">这份文档还没有拆解结果，先完成分析再看概览。</p>}
              {selStats && selStats.issues.length === 0 && <p className="dl-note">本次拆解没有发现明显的逻辑疑点。</p>}
            </section>

            <section className="dl-sec">
              <div className="dl-sec-head">
                <h4>核心疑点摘要</h4>
                {!!selStats?.issues.length && (
                  <button className="link dl-sec-link" onClick={() => openSource(sel)}>
                    点回原文核对 ›
                  </button>
                )}
              </div>
              {selStats?.issues.length ? (
                <ol className="dl-issues">
                  {selStats.issues.slice(0, 3).map((it, i) => (
                    <li key={i} title={it.detail}>
                      <span className="dl-issue-idx">{i + 1}.</span>
                      <span>{it.title}</span>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="dl-note">{selStats ? '暂无疑点摘要。' : '完成分析后，这里会列出最需要人工确认的疑点。'}</p>
              )}
              {!!selStats && selStats.issues.length > 3 && (
                <p className="dl-note">另有 {selStats.issues.length - 3} 条疑点，可在可视化图谱的「结构化清单」中查看。</p>
              )}
            </section>
            </div>
            <div className="dl-panel-foot">
              <button className="btn dl-danger" onClick={() => handleDelete(sel)}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M5 7h14M9.5 7V5.2h5V7M7 7l.7 12h8.6L17 7" />
                  <path d="M10.3 10.5v5.6M13.7 10.5v5.6" />
                </svg>
                删除文档
              </button>
            </div>
          </>
        )}
      </aside>

      {/* 原文预览：按切片顺序列出，供快速核对 */}
      {source && (
        <div className="modal-mask" onClick={() => setSource(null)}>
          <div className="modal-card dl-source-card" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
            <div className="dl-source-head">
              <div>
                <h3>{source.doc.file_name}</h3>
                <p>
                  原文切片 · {source.items.length} 段 · {fmtChars(source.doc.char_count || 0)}
                </p>
              </div>
              <button className="dl-icon-btn" aria-label="关闭" onClick={() => setSource(null)}>
                ✕
              </button>
            </div>
            <div className="dl-source-body">
              {sourceLoading ? (
                <p className="dl-note">正在读取原文…</p>
              ) : source.items.length === 0 ? (
                <p className="dl-note">这份文档还没有切片。</p>
              ) : (
                source.items.map((c) => (
                  <div className="dl-chunk" key={c.chunk_id}>
                    <div className="dl-chunk-head">
                      <span className="mono">{c.chunk_id}</span>
                      {c.section_title && <span>{c.section_title}</span>}
                      {c.page_no ? <span>第 {c.page_no} 页</span> : null}
                    </div>
                    <pre>{c.content}</pre>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={pending !== null}
        title="删除文档"
        message={
          <>
            将删除 <b>「{pending?.file_name}」</b> 及其全部切片与历史版本，删掉后无法恢复。
          </>
        }
        confirmText="删除"
        busyText="删除中…"
        danger
        busy={deleting}
        onCancel={() => {
          if (!deleting) setPending(null)
        }}
        onConfirm={confirmDelete}
      />
    </div>
  )
}