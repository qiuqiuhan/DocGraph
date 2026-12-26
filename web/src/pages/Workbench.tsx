import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import type { ChunkRow, DiagramRow, Doc, DocDetail, VersionMeta } from '../types'
import MermaidView from '../components/MermaidView'
import FeatureTree from '../components/FeatureTree'

type Tab = 'flowchart' | 'feature_tree' | 'state_diagram' | 'list'

const TABS: { key: Tab; label: string }[] = [
  { key: 'flowchart', label: '流程图' },
  { key: 'feature_tree', label: '功能结构' },
  { key: 'state_diagram', label: '状态图' },
  { key: 'list', label: '结构化清单' },
]

const STATUS_LABEL: Record<string, string> = {
  uploaded: '待解析',
  parsing: '解析中',
  parsed: '已解析',
  analyzing: '分析中',
  completed: '已完成',
  failed: '失败',
}

// 后端的阶段代号 → 人话
const STAGE_LABEL: Record<string, string> = {
  preparing: '准备切片',
  profiling: '通读文档、生成画像',
  roles: '提取角色',
  features: '提取功能树',
  processes: '提取业务流程',
  states: '提取状态机',
  fields: '提取字段',
  issues: '检查逻辑疑点',
  repair: '一致性修复',
}

function fmtChars(n: number) {
  if (!n) return '0 字'
  return n < 10000 ? `${n} 字` : `${(n / 10000).toFixed(1)} 万字`
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

interface ElementRef {
  id: string
  kind: string
  title: string
  detail: string
}

function lookupElement(e: any, id: string): ElementRef | null {
  if (!e) return null
  for (const r of e.roles || []) {
    if (r.id === id) return { id, kind: '角色', title: r.name, detail: r.responsibility || '' }
  }
  for (const f of e.features || []) {
    if (f.id === id) return { id, kind: '功能', title: f.name, detail: f.description || '' }
  }
  for (const p of e.processes || []) {
    for (const n of p.nodes || []) {
      if (n.id === id) return { id, kind: '流程节点', title: n.name, detail: `${p.name}（${n.type}）` }
    }
  }
  for (const sm of e.states || []) {
    for (const st of sm.states || []) {
      if (st.id === id) return { id, kind: '状态', title: st.name, detail: sm.entity }
    }
    if (sm.id === id) return { id, kind: '状态机', title: sm.entity, detail: `${(sm.states || []).length} 个状态` }
  }
  for (const f of e.fields || []) {
    if (f.id === id) return { id, kind: '字段', title: f.name, detail: `${f.entity || ''} ${f.type || ''}` }
  }
  for (const is of e.issues || []) {
    if (is.id === id) return { id, kind: '问题', title: is.title, detail: is.detail || '' }
  }
  return null
}

export default function Workbench({ docId }: { docId: number }) {
  const [detail, setDetail] = useState<DocDetail | null>(null)
  const [versions, setVersions] = useState<VersionMeta[]>([])
  const [vid, setVid] = useState<number>(0)
  const [extraction, setExtraction] = useState<any>(null)
  const [diagrams, setDiagrams] = useState<DiagramRow[]>([])
  const [tab, setTab] = useState<Tab>('flowchart')
  const [activeKey, setActiveKey] = useState('')
  const [drawer, setDrawer] = useState<ElementRef | null>(null)
  const [chunks, setChunks] = useState<ChunkRow[]>([])
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [editor, setEditor] = useState<'json' | 'mermaid' | null>(null)
  const [draft, setDraft] = useState('')
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [toast, setToast] = useState('')
  const [docs, setDocs] = useState<Doc[]>([])
  const [docMenu, setDocMenu] = useState(false)
  const switchRef = useRef<HTMLDivElement>(null)

  const loadDetail = useCallback(async () => {
    try {
      const d = await api.getDoc(docId)
      setDetail(d)
      const vs = await api.versions(docId)
      setVersions(vs.items)
      if (vs.items.length > 0) {
        setVid((prev) => {
          if (prev && vs.items.some((v) => v.id === prev)) return prev
          const current = vs.items.find((v) => v.is_current) || vs.items[0]
          return current.id
        })
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载失败')
    }
  }, [docId])

  useEffect(() => {
    loadDetail()
  }, [loadDetail])

  // 文档切换器：拿到全部文档列表（每次打开菜单刷新一次），点外面或按 Esc 收起
  useEffect(() => {
    api
      .listDocs()
      .then((r) => setDocs(r.items))
      .catch(() => {})
  }, [docId, docMenu])

  useEffect(() => {
    setDocMenu(false)
  }, [docId])

  useEffect(() => {
    if (!docMenu) return
    const onDown = (e: MouseEvent) => {
      if (switchRef.current && !switchRef.current.contains(e.target as Node)) setDocMenu(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDocMenu(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [docMenu])

  // 分析中轮询
  useEffect(() => {
    const status = detail?.document.status
    if (status !== 'analyzing' && status !== 'parsing') return
    const t = window.setInterval(loadDetail, 2000)
    return () => window.clearInterval(t)
  }, [detail, loadDetail])

  // 提示条 3 秒后自动消失，避免长期压在画布上
  useEffect(() => {
    if (!toast) return
    const t = window.setTimeout(() => setToast(''), 3200)
    return () => window.clearTimeout(t)
  }, [toast])

  const loadVersion = useCallback(
    async (target: number) => {
      const res = await api.version(target)
      setExtraction(JSON.parse(res.extraction))
      setDiagrams(res.diagrams)
      setActiveKey('')
      setDrawer(null)
    },
    [],
  )

  useEffect(() => {
    if (!vid) return
    loadVersion(vid).catch((e) => setErr(e instanceof Error ? e.message : '版本加载失败'))
  }, [vid, loadVersion])

  const diagramsOfTab = useMemo(() => {
    if (tab === 'list') return []
    return diagrams.filter((d) => d.diagram_type === tab)
  }, [diagrams, tab])

  const active = useMemo(() => {
    if (diagramsOfTab.length === 0) return null
    return diagramsOfTab.find((d) => d.diagram_key === activeKey) || diagramsOfTab[0]
  }, [diagramsOfTab, activeKey])

  async function openDrawer(id: string) {
    const el = lookupElement(extraction, id)
    setDrawer(el || { id, kind: '未知元素', title: id, detail: '' })
    const ev: string[] = extraction?.evidence_map?.[id] || []
    if (ev.length === 0) {
      setChunks([])
      return
    }
    try {
      const res = await api.chunks(docId, ev)
      setChunks(res.items)
    } catch {
      setChunks([])
    }
  }

  async function startAnalyze() {
    setBusy(true)
    setErr('')
    try {
      await api.analyze(docId)
      // 任务入队后状态由后台 goroutine 推进，这里连轮询几秒，
      // 保证「点了有反应」，也能及时看到失败原因（例如模型未配置）。
      for (let i = 0; i < 15; i++) {
        await sleep(700)
        const d = await api.getDoc(docId)
        setDetail(d)
        const st = d.document.status
        if (st === 'analyzing' || st === 'completed' || st === 'failed' || d.document.last_error) break
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : '触发分析失败')
    } finally {
      setBusy(false)
    }
  }

  async function makeCurrent() {
    if (!vid) return
    try {
      await api.setCurrent(docId, vid)
      await loadDetail()
    } catch (e) {
      setErr(e instanceof Error ? e.message : '切换当前版本失败')
    }
  }

  const doc = detail?.document
  const status = doc?.status || ''
  const running = status === 'analyzing' || status === 'parsing'
  const job = detail?.latest_job
  const pct = Math.max(0, Math.min(100, job?.progress ?? 0))
  const stageLabel = STAGE_LABEL[job?.stage || ''] || '正在调用模型'
  const modelError =
    (!!err && /模型未配置|API Key|鉴权/i.test(err)) ||
    (!!doc?.last_error && /模型未配置|API Key|鉴权/i.test(doc.last_error))
  // 后端错误前缀（如 [config]）对用户没意义，展示时去掉
  const cleanErr = (s: string) => s.replace(/\[[a-z]+\]\s*/gi, '')

  function closeMenus() {
    document.querySelectorAll<HTMLDetailsElement>('details.menu[open]').forEach((d) => {
      d.open = false
    })
  }

  function download(format: 'json' | 'mmd', diagramId?: number) {
    closeMenus()
    window.location.href = api.exportURL(vid, format, diagramId)
  }

  function openJsonEditor() {
    closeMenus()
    setEditor('json')
    setDraft(JSON.stringify(extraction, null, 2))
    setNote('')
  }

  function openSrcEditor() {
    closeMenus()
    if (!active) return
    setEditor('mermaid')
    setDraft(active.mermaid_source)
  }

  async function saveJson() {
    if (!vid) return
    setSaving(true)
    setErr('')
    try {
      const res = await api.saveVersion(vid, draft, note)
      setEditor(null)
      await loadDetail()
      setVid(res.version.id)
      setToast(`已保存为 v${res.version.version_no}，重建 ${res.diagram_count} 张图`)
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  async function saveSrc() {
    if (!vid || !active) return
    setSaving(true)
    setErr('')
    try {
      await api.updateDiagram(vid, active.id, draft)
      setEditor(null)
      await loadVersion(vid)
      setToast('Mermaid 源码已保存')
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  function exportPNG() {
    closeMenus()
    const svg = document.querySelector('.wb-canvas svg') as SVGSVGElement | null
    if (!svg) {
      setErr('当前没有可导出的图')
      return
    }
    const clone = svg.cloneNode(true) as SVGSVGElement
    const vb = svg.viewBox && svg.viewBox.baseVal
    const box = svg.getBoundingClientRect()
    const baseW = vb && vb.width ? vb.width : box.width
    const baseH = vb && vb.height ? vb.height : box.height
    const w = Math.max(1, Math.ceil(baseW * 2))
    const h = Math.max(1, Math.ceil(baseH * 2))
    clone.setAttribute('width', String(w))
    clone.setAttribute('height', String(h))
    clone.style.transform = ''
    const xml = new XMLSerializer().serializeToString(clone)
    const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const img = new Image()
    img.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        setErr('PNG 导出失败：无法创建画布')
        URL.revokeObjectURL(url)
        return
      }
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, w, h)
      ctx.drawImage(img, 0, 0, w, h)
      URL.revokeObjectURL(url)
      canvas.toBlob((b) => {
        if (!b) {
          setErr('PNG 导出失败')
          return
        }
        const a = document.createElement('a')
        const name = (active?.title || 'diagram').replace(/[\\/:*?"<>|]/g, '_')
        a.href = URL.createObjectURL(b)
        a.download = `${name}.png`
        a.click()
        setTimeout(() => URL.revokeObjectURL(a.href), 3000)
        setToast(`已导出 ${name}.png（${w}×${h}）`)
      }, 'image/png')
    }
    img.onerror = () => {
      setErr('PNG 导出失败：SVG 渲染异常')
      URL.revokeObjectURL(url)
    }
    img.src = url
  }
  const nodeMap = useMemo(() => {
    if (!active) return {}
    try {
      return JSON.parse(active.node_map_json || '{}')
    } catch {
      return {}
    }
  }, [active])

  return (
    <div className="wb">
      <div className="wb-head">
        <button className="link wb-back" onClick={() => (window.location.hash = '#/')} title="返回文档列表">
          ← 列表
        </button>
        <div className="wb-title">
          <div className="doc-switch" ref={switchRef}>
            <button
              className="doc-switch-btn"
              aria-haspopup="menu"
              aria-expanded={docMenu}
              title="切换文档"
              onClick={() => setDocMenu((v) => !v)}
            >
              <strong>{doc?.file_name || '加载中…'}</strong>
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

            {docMenu && (
              <div className="doc-menu" role="menu">
                <div className="doc-menu-head">
                  切换文档
                  <span className="count">{docs.length}</span>
                </div>
                <div className="doc-menu-list">
                  {docs.map((d) => (
                    <button
                      key={d.id}
                      role="menuitem"
                      className={d.id === docId ? 'doc-item active' : 'doc-item'}
                      onClick={() => {
                        setDocMenu(false)
                        if (d.id !== docId) window.location.hash = `#/doc/${d.id}`
                      }}
                    >
                      <span className="di-mark" aria-hidden="true">
                        {d.id === docId && (
                          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
                            <path
                              d="M2 6.5 4.6 9 10 3.5"
                              stroke="currentColor"
                              strokeWidth="1.8"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                        )}
                      </span>
                      <span className="di-name" title={d.file_name}>
                        {d.file_name}
                      </span>
                      <span className={`badge st-${d.status}`}>{STATUS_LABEL[d.status] || d.status}</span>
                    </button>
                  ))}
                  {docs.length === 0 && <p className="doc-menu-empty">还没有其他文档</p>}
                </div>
                <button
                  className="doc-menu-all"
                  onClick={() => {
                    setDocMenu(false)
                    window.location.hash = '#/'
                  }}
                >
                  查看全部文档 →
                </button>
              </div>
            )}
          </div>
          <span className={`badge st-${status}`}>{STATUS_LABEL[status] || status}</span>
          {detail && <span className="wb-meta">{detail.chunk_count} 切片</span>}
        </div>
        <div className="wb-actions">
          {versions.length > 0 && (
            <select value={vid} onChange={(e) => setVid(Number(e.target.value))}>
              {versions.map((v) => (
                <option key={v.id} value={v.id}>
                  v{v.version_no}
                  {v.is_current ? '（当前）' : ''} · {v.source}
                </option>
              ))}
            </select>
          )}
          {versions.length > 0 && (
            <button className="btn" onClick={makeCurrent} disabled={versions.find((v) => v.id === vid)?.is_current}>
              设为当前
            </button>
          )}
          <button className="btn primary" onClick={startAnalyze} disabled={busy || running || !doc}>
            {running ? '分析中…' : versions.length > 0 ? '重新分析' : '开始分析'}
          </button>
        </div>
      </div>

      {err && (
        <div className="banner error">
          <span>{cleanErr(err)}</span>
          {modelError ? (
            <button className="link" onClick={() => (window.location.hash = '#/settings')}>
              去设置
            </button>
          ) : (
            <button className="link" onClick={() => setErr('')}>
              知道了
            </button>
          )}
        </div>
      )}

      {!running && doc?.last_error && (
        <div className="banner error">
          <span>{cleanErr(doc.last_error)}</span>
          {modelError ? (
            <button className="link" onClick={() => (window.location.hash = '#/settings')}>
              去设置
            </button>
          ) : (
            <button className="link" onClick={() => setErr('')}>
              知道了
            </button>
          )}
        </div>
      )}

      {running && versions.length > 0 && (
        <div className="banner info">
          <span>
            {status === 'parsing' ? '正在解析文档…' : '正在调用模型逐阶段提取（画像 → 角色 → 功能 → 流程 → 状态 → 字段 → 问题），通常需要 30–120 秒'}
            {job ? ` · ${pct}%` : ''}
          </span>
        </div>
      )}

      {versions.length === 0 && (
        <div className="wb-stage">
          <div className="start-panel">
            {running ? (
              <>
                <div className="start-ico">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
                    <path d="M12 4v3M12 17v3M4 12h3M17 12h3M6.3 6.3l2.1 2.1M15.6 15.6l2.1 2.1M17.7 6.3l-2.1 2.1M8.4 15.6l-2.1 2.1" />
                  </svg>
                </div>
                <h2>{status === 'parsing' ? '正在解析文档…' : '正在分析这份文档'}</h2>
                <p>{status === 'parsing' ? '切分章节与文本块，马上进入提取阶段。' : `${stageLabel}，完成后会自动出图。`}</p>
                <div className="progress">
                  <i style={{ width: `${Math.max(6, pct)}%` }} />
                </div>
                <span className="start-hint">
                  {pct}% · 不需要守着页面，完成后刷新即可看到结果
                </span>
              </>
            ) : (
              <>
                <div className="start-ico">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9z" />
                    <path d="M18 16.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z" />
                  </svg>
                </div>
                <h2>这份文档还没有做结构化分析</h2>
                <p>
                  已切分成 {detail?.chunk_count ?? 0} 个文本切片（{fmtChars(doc?.char_count ?? 0)}）。
                  点下面的按钮，模型会提取六类要素并生成三类图。
                </p>
                <ol className="start-steps">
                  <li>
                    <b>1</b>提取角色、功能、流程、状态、字段与逻辑疑点
                  </li>
                  <li>
                    <b>2</b>自动生成流程图、功能结构图、状态图
                  </li>
                  <li>
                    <b>3</b>点击图上任意节点，回看它来自哪段原文
                  </li>
                </ol>
                <button className="btn primary lg" onClick={startAnalyze} disabled={busy}>
                  {busy ? '正在提交…' : '开始分析'}
                </button>
                <span className="start-hint">通常 30–90 秒；失败会在这里显示具体原因</span>
              </>
            )}
          </div>
        </div>
      )}

      {versions.length > 0 && (
        <>
          <div className="wb-bar">
            <div className="wb-tabs">
              {TABS.map((t) => {
                const n = t.key === 'list' ? 0 : diagrams.filter((d) => d.diagram_type === t.key).length
                return (
                  <button
                    key={t.key}
                    className={tab === t.key ? 'wb-tab active' : 'wb-tab'}
                    onClick={() => {
                      setTab(t.key)
                      setActiveKey('')
                    }}
                  >
                    {t.label}
                    {t.key !== 'list' && n > 0 && <em>{n}</em>}
                  </button>
                )
              })}
            </div>

            <div className="wb-tools">
              <details className="menu">
                <summary>导出 ▾</summary>
                <div className="menu-pop">
                  <button onClick={() => download('json')}>结构化 JSON（含溯源）</button>
                  <button onClick={() => download('mmd')}>Mermaid 源码（.mmd）</button>
                  <button onClick={exportPNG} disabled={tab === 'list' || !active}>
                    PNG 图片（当前图，2×）
                  </button>
                </div>
              </details>
              <details className="menu">
                <summary>编辑 ▾</summary>
                <div className="menu-pop">
                  <button onClick={openJsonEditor} disabled={!extraction}>
                    结构化 JSON（存为新版本）
                  </button>
                  <button onClick={openSrcEditor} disabled={!active}>
                    Mermaid 源码（当前图）
                  </button>
                </div>
              </details>
            </div>
          </div>

          {tab !== 'list' && (
            <div className="wb-body">
              {diagramsOfTab.length > 1 && (
                <div className="wb-rail">
                  <div className="rail-head">
                    本类图表 · {diagramsOfTab.length}
                  </div>
                  {diagramsOfTab.map((d) => (
                    <button
                      key={d.id}
                      className={active?.id === d.id ? 'rail-item active' : 'rail-item'}
                      onClick={() => setActiveKey(d.diagram_key)}
                    >
                      {d.title}
                    </button>
                  ))}
                </div>
              )}
              <div className="wb-canvas">
                {active ? (
                  active.diagram_type === 'feature_tree' ? (
                    <FeatureTree source={active.mermaid_source} nodeMap={nodeMap} onPick={openDrawer} />
                  ) : (
                    <MermaidView source={active.mermaid_source} nodeMap={nodeMap} onNodeClick={openDrawer} />
                  )
                ) : (
                  <div className="empty-card">
                    <p className="muted">这一类图表本次没有提取到内容。</p>
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'list' && <StructuredList extraction={extraction} onPick={openDrawer} />}
        </>
      )}

      {drawer && (
        <div className="drawer">
          <div className="drawer-head">
            <div>
              <div className="muted small">{drawer.kind} · {drawer.id}</div>
              <strong>{drawer.title}</strong>
            </div>
            <button className="link" onClick={() => setDrawer(null)}>
              关闭
            </button>
          </div>
          {drawer.detail && <p className="muted small">{drawer.detail}</p>}
          <div className="drawer-body">
            {chunks.length === 0 ? (
              <p className="muted">该节点未找到原文依据（模型未给出可核对的 chunk），建议人工复核。</p>
            ) : (
              chunks.map((c) => (
                <div key={c.chunk_id} className="evidence">
                  <div className="evidence-meta">
                    <span className="mono">{c.chunk_id}</span>
                    <span>{c.section_path || '未识别章节'}</span>
                    {c.page_no ? <span>第 {c.page_no} 页</span> : null}
                  </div>
                  <div className="evidence-text">{c.content}</div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {editor && (
        <div className="editor-mask">
          <div className="editor-panel">
            <div className="editor-head">
              <div>
                <strong>{editor === 'json' ? '编辑结构化 JSON' : '编辑 Mermaid 源码'}</strong>
                <div className="muted small">
                  {editor === 'json'
                    ? '保存后会重新生成三类图表，并作为一个新版本（不覆盖历史版本）'
                    : `保存后直接写入当前版本 v${versions.find((v) => v.id === vid)?.version_no ?? ''} 的这张图`}
                </div>
              </div>
              <button className="link" onClick={() => setEditor(null)}>
                关闭
              </button>
            </div>
            <textarea
              className="editor-area"
              spellCheck={false}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <div className="editor-foot">
              {editor === 'json' && (
                <input
                  className="editor-note"
                  placeholder="版本备注（可选），例如：修正角色职责描述"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              )}
              <div className="editor-actions">
                <button className="btn" onClick={() => setEditor(null)}>
                  取消
                </button>
                <button
                  className="btn primary"
                  onClick={editor === 'json' ? saveJson : saveSrc}
                  disabled={saving}
                >
                  {saving ? '保存中…' : editor === 'json' ? '保存为新版本' : '保存源码'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="toast" onClick={() => setToast('')}>
          {toast}
        </div>
      )}
    </div>
  )
}

function StructuredList({ extraction, onPick }: { extraction: any; onPick: (id: string) => void }) {
  if (!extraction) return null
  const roles = extraction.roles || []
  const features = extraction.features || []
  const fields = extraction.fields || []
  const states = extraction.states || []
  const issues = extraction.issues || []

  return (
    <div className="list-wrap">
      <Section title={`角色 · ${roles.length}`}>
        <div className="rec-grid">
          {roles.map((r: any) => (
            <div key={r.id} className="rec" onClick={() => onPick(r.id)}>
              <div className="rec-head">
                <span className="rec-id">{r.id}</span>
                <span className="rec-title">{r.name}</span>
                <span className="rec-tag">{(r.evidence || []).length} 处依据</span>
              </div>
              <div className="rec-body">
                <KV k="职责" v={r.responsibility} />
                {r.permissions && r.permissions.length > 0 && <KV k="权限" v={r.permissions.join('、')} />}
              </div>
            </div>
          ))}
        </div>
        {roles.length === 0 && <p className="muted small">未提取到角色</p>}
      </Section>

      <Section title={`功能 · ${features.length}`}>
        <div className="rec-list">
          {features.map((f: any) => (
            <div key={f.id} className="rec" onClick={() => onPick(f.id)}>
              <div className="rec-head">
                <span className="rec-id">{f.id}</span>
                <span className="rec-title">{f.name}</span>
                <span className="rec-tag">{(f.evidence || []).length} 处依据</span>
              </div>
              <div className="rec-body">
                {f.parent_id && <KV k="父功能" v={f.parent_id} />}
                {f.description && <KV k="说明" v={f.description} />}
              </div>
            </div>
          ))}
        </div>
        {features.length === 0 && <p className="muted small">未提取到功能</p>}
      </Section>

      <Section title={`字段 · ${fields.length}`}>
        <div className="rec-grid">
          {fields.map((f: any) => (
            <div key={f.id} className="rec" onClick={() => onPick(f.id)}>
              <div className="rec-head">
                <span className="rec-id">{f.id}</span>
                <span className="rec-title">{f.name}</span>
                <span className="rec-tag">{f.entity}</span>
              </div>
              <div className="rec-body">
                <KV k="类型" v={f.type || '未说明'} />
                <KV
                  k="必填"
                  v={f.required === true ? '是' : f.required === false ? '否' : '未说明'}
                />
                {f.constraints && <KV k="约束" v={f.constraints} />}
                {f.enum_values && f.enum_values.length > 0 && (
                  <KV k="枚举" v={f.enum_values.join('、')} />
                )}
              </div>
            </div>
          ))}
        </div>
        {fields.length === 0 && <p className="muted small">未提取到字段</p>}
      </Section>

      <Section title={`状态机 · ${states.length}`}>
        {states.length === 0 && <p className="muted small">未提取到状态机</p>}
        <div className="rec-list">
          {states.map((sm: any) => (
            <div key={sm.id} className="rec">
              <div className="rec-head" onClick={() => onPick(sm.id)}>
                <span className="rec-id">{sm.id}</span>
                <span className="rec-title">{sm.entity}</span>
                <span className="rec-tag">{(sm.states || []).length} 个状态</span>
              </div>
              <div className="chip-row">
                {(sm.states || []).map((st: any) => (
                  <button key={st.id} className="chip" onClick={() => onPick(st.id)}>
                    {st.name}
                    {st.is_initial ? ' · 初始' : ''}
                    {st.is_final ? ' · 终态' : ''}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </Section>

      <Section title={`问题 · ${issues.length}`}>
        <div className="rec-list">
          {issues.map((is: any) => (
            <div key={is.id} className="rec" onClick={() => onPick(is.id)}>
              <div className="rec-head">
                <span className="rec-id">{is.id}</span>
                <span className={`sev sev-${is.severity}`}>{is.severity}</span>
                <span className="rec-title">{is.title}</span>
                <span className="rec-tag">{is.type}</span>
              </div>
              {is.detail && <div className="kv"><span className="k">详情</span><span className="v">{is.detail}</span></div>}
            </div>
          ))}
        </div>
        {issues.length === 0 && <p className="muted small">未发现问题</p>}
      </Section>
    </div>
  )
}

function KV({ k, v }: { k: string; v: string }) {
  return (
    <div className="kv">
      <span className="k">{k}</span>
      <span className="v">{v || '—'}</span>
    </div>
  )
}
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="card">
      <h2>{title}</h2>
      {children}
    </section>
  )
}