import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError } from '../api'
import type { Doc, VersionMeta } from '../types'

const STATUS_LABEL: Record<string, string> = {
  uploaded: '待解析',
  parsing: '解析中',
  parsed: '已解析',
  analyzing: '分析中',
  completed: '已完成',
  failed: '失败',
}

const ACTIVE = new Set(['parsing', 'analyzing'])

// 文档表默认只展示最近 3 份，其余折叠在「更多」之后
const VISIBLE_LIMIT = 3

type Counts = {
  roles: number
  features: number
  processes: number
  states: number
  fields: number
  issues: number
}

type Recent = {
  doc: Doc
  version: VersionMeta
  counts: Counts
  summary: string
}

function fmtSize(n: number) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

function fmtChars(n: number) {
  if (!n) return '0'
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

function fmtDuration(ms: number) {
  const s = Math.max(1, Math.round(ms / 1000))
  if (s < 60) return `${s} 秒`
  return `${Math.floor(s / 60)} 分 ${s % 60} 秒`
}

function extOf(d: Doc) {
  return String(d.ext || '').replace(/^\./, '').toLowerCase()
}

export default function Documents() {
  const [docs, setDocs] = useState<Doc[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [uploading, setUploading] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [recent, setRecent] = useState<Recent | null>(null)
  const [expanded, setExpanded] = useState(false)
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

  // 最近一次分析：取最近完成的文档，读当前版本的六类要素数量
  useEffect(() => {
    const target = docs
      .filter((d) => d.status === 'completed')
      .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))[0]
    if (!target) {
      setRecent(null)
      return
    }
    let cancelled = false
    ;(async () => {
      try {
        const vs = await api.versions(target.id)
        const version =
          vs.items.find((v) => v.is_current) ??
          [...vs.items].sort((a, b) => b.version_no - a.version_no)[0]
        if (!version) return
        const detail = await api.version(version.id)
        const parsed = JSON.parse(detail.extraction || '{}')
        const count = (key: string) => (Array.isArray(parsed?.[key]) ? parsed[key].length : 0)
        if (cancelled) return
        setRecent({
          doc: target,
          version,
          counts: {
            roles: count('roles'),
            features: count('features'),
            processes: count('processes'),
            states: count('states'),
            fields: count('fields'),
            issues: count('issues'),
          },
          summary: typeof parsed?.doc?.summary === 'string' ? parsed.doc.summary : '',
        })
      } catch {
        if (!cancelled) setRecent(null)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [docs])

  // 有运行中的任务时轮询
  useEffect(() => {
    const active = docs.some((d) => ACTIVE.has(d.status))
    if (!active) return
    const timer = window.setInterval(load, 1500)
    return () => window.clearInterval(timer)
  }, [docs, load])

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
          setNotice(`「${file.name}」已存在（同名记录：${name}），未重复存储`)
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
    if (!window.confirm(`删除「${doc.file_name}」？切片与历史版本会一并删除。`)) return
    try {
      await api.remove(doc.id)
      load()
    } catch (e) {
      setError(e instanceof Error ? e.message : '删除失败')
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

  const done = docs.filter((d) => d.status === 'completed').length
  const running = docs.filter((d) => ACTIVE.has(d.status)).length
  const totalChars = docs.reduce((s, d) => s + (d.char_count || 0), 0)
  const latestTime = docs.reduce((m, d) => (String(d.updated_at || '') > m ? String(d.updated_at) : m), '')
  const shown = expanded ? docs : docs.slice(0, VISIBLE_LIMIT)
  const restCount = Math.max(0, docs.length - VISIBLE_LIMIT)

  return (
    <div className="page doc-page">
      <div className="page-head">
        <div>
          <h1>文档库</h1>
          <p className="page-sub">
            上传需求文档，AI 拆出角色、功能、流程、状态、字段与疑点；图上任一节点都能点回原文核对。
          </p>
        </div>
        <button className="btn primary lg" disabled={uploading} onClick={() => fileRef.current?.click()}>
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
      </div>

      {error && (
        <div className="banner error">
          <span>{error}</span>
          <button className="link" onClick={() => setError('')}>
            知道了
          </button>
        </div>
      )}
      {notice && (
        <div className="banner info">
          <span>{notice}</span>
          <button className="link" onClick={() => setNotice('')}>
            知道了
          </button>
        </div>
      )}

      <div className="doc-top">
        <div
          className={dragging ? 'dropzone dragging' : 'dropzone'}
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
        >
          <span className="dz-ico">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 16V6" />
              <path d="M8.5 9.5 12 6l3.5 3.5" />
              <path d="M5 16.5A3.5 3.5 0 0 1 6.8 9.9 5.2 5.2 0 0 1 17 9.3a3.6 3.6 0 0 1 2 6.9" />
            </svg>
          </span>
          <strong>{uploading ? '正在上传…' : '把需求文档拖到这里'}</strong>
          <span className="dz-hint">或点击选择文件 · 支持 .txt / .md / .docx / 文字版 .pdf，单文件 ≤ 20MB</span>
        </div>

        <div className="stats">
          <div className="stat">
            <span className="stat-k">文档</span>
            <span className="stat-v">{docs.length}</span>
          </div>
          <div className="stat">
            <span className="stat-k">已完成分析</span>
            <span className="stat-v">{done}</span>
          </div>
          <div className="stat">
            <span className="stat-k">处理中</span>
            <span className="stat-v">{running}</span>
          </div>
          <div className="stat">
            <span className="stat-k">正文合计</span>
            <span className="stat-v">{fmtChars(totalChars)}</span>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="empty-state">
          <h3>加载中…</h3>
          <p>正在读取本地文档记录。</p>
        </div>
      ) : docs.length === 0 ? (
        <div className="empty-state">
          <svg className="es-art" width="92" height="80" viewBox="0 0 92 80" fill="none" aria-hidden="true">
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
      ) : (
        <div className="card table-card">
          <div className="card-head">
            <h2>全部文档</h2>
            <span className="count">{docs.length}</span>
            <span className="card-hint">
              {restCount > 0 && !expanded ? `仅显示最近 ${VISIBLE_LIMIT} 份` : '单文件 ≤ 20MB · 正文 ≤ 5 万字'}
            </span>
          </div>
          <table className="table doc-table">
            <thead>
              <tr>
                <th style={{ width: '44%' }}>文档</th>
                <th style={{ width: 104 }}>状态</th>
                <th style={{ width: 92 }}>大小</th>
                <th style={{ width: 100 }}>正文</th>
                <th style={{ width: 152 }}>更新时间</th>
                <th style={{ width: 118 }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((d) => (
                <tr key={d.id}>
                  <td>
                    <div className="doc-name">
                      <span className={`file-ico ${extOf(d)}`}>{extOf(d) || '?'}</span>
                      <span className="nm" title={d.file_name}>
                        {d.file_name}
                      </span>
                    </div>
                  </td>
                  <td>
                    <span className={`badge st-${d.status}`} title={d.last_error || ''}>
                      {STATUS_LABEL[d.status] ?? d.status}
                    </span>
                  </td>
                  <td className="mono muted">{fmtSize(d.size_bytes)}</td>
                  <td className="mono muted">{d.char_count ? `${d.char_count} 字` : '-'}</td>
                  <td className="mono muted">{fmtTime(d.updated_at)}</td>
                  <td>
                    <div className="ops">
                      {(d.status === 'completed' || d.status === 'parsed' || d.status === 'analyzing') && (
                        <button className="link" onClick={() => (window.location.hash = `#/doc/${d.id}`)}>
                          查看
                        </button>
                      )}
                      {d.status === 'failed' && (
                        <button className="link" onClick={() => handleRetry(d)}>
                          重试
                        </button>
                      )}
                      <button className="link danger" onClick={() => handleDelete(d)}>
                        删除
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {restCount > 0 && (
                <tr className="more-row">
                  <td colSpan={6}>
                    <button
                      type="button"
                      className="more-btn"
                      aria-expanded={expanded}
                      onClick={() => setExpanded((v) => !v)}
                    >
                      {expanded ? `收起，只看最近 ${VISIBLE_LIMIT} 份` : `更多 ${restCount} 份`}
                      <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                        <path
                          d="M2.5 4.5 6 8l3.5-3.5"
                          stroke="currentColor"
                          strokeWidth="1.6"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </button>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {recent && (
        <section className="card recent-card">
          <div className="recent-head">
            <div className="recent-title">
              <span className="kicker">最近分析</span>
              <h2 title={recent.doc.file_name}>{recent.doc.file_name}</h2>
              <p className="recent-meta">
                v{recent.version.version_no}
                {recent.version.is_current ? ' · 当前版本' : ' · 历史版本'}
                {recent.version.provider ? ` · ${recent.version.provider}` : ''}
                {recent.version.model_name ? ` / ${recent.version.model_name}` : ''}
                {` · ${fmtTime(recent.version.created_at)}`}
              </p>
            </div>
            <button
              className="btn"
              onClick={() => (window.location.hash = `#/doc/${recent.doc.id}`)}
            >
              打开工作台 →
            </button>
          </div>

          {recent.summary && <p className="recent-summary">{recent.summary}</p>}

          <div className="an-grid">
            {(
              [
                ['角色', recent.counts.roles],
                ['功能', recent.counts.features],
                ['流程', recent.counts.processes],
                ['状态机', recent.counts.states],
                ['字段', recent.counts.fields],
                ['疑点', recent.counts.issues],
              ] as [string, number][]
            ).map(([label, value]) => (
              <div className="an-item" key={label}>
                <span className="an-k">{label}</span>
                <span className="an-v">{value}</span>
              </div>
            ))}
          </div>

          <div className="recent-foot">
            <span>模型 {recent.version.model_name || recent.version.provider || '—'}</span>
            {recent.version.elapsed_ms ? <span>耗时 {fmtDuration(recent.version.elapsed_ms)}</span> : null}
            {recent.version.prompt_tokens ? (
              <span>
                tokens {recent.version.prompt_tokens} / {recent.version.completion_tokens ?? 0}
              </span>
            ) : null}
            <span>正文 {fmtChars(recent.doc.char_count)}</span>
          </div>
        </section>
      )}

      {docs.some((d) => d.status === 'failed') && (
        <p className="muted small" style={{ marginTop: 12 }}>
          失败文档的详细原因可在悬停状态标签时查看；重试次数会累计记录在任务历史中。
        </p>
      )}

      <div className="page-status">
        <span>
          共 {docs.length} 份文档 · 正文 {fmtChars(totalChars)} · 已完成 {done} 份
          {latestTime ? ` · 最近更新 ${fmtTime(latestTime)}` : ''}
        </span>
      </div>
    </div>
  )
}