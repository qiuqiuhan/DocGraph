import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import type { ChunkRow, DiagramRow, Doc, DocDetail, VersionMeta } from '../types'
import MermaidView from '../components/MermaidView'
import FeatureTree from '../components/FeatureTree'
import ConfirmDialog from '../components/ConfirmDialog'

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

// 置信度是模型自己给的把握程度，界面必须显示出来：
// low 的条目意味着原文没写清、属于推断，用户需要人工复核
function confLabel(c?: string) {
  if (c === 'high') return '高置信'
  if (c === 'medium') return '中置信'
  if (c === 'low') return '低置信（推断）'
  return ''
}

// 把若干片段拼成一行说明，空片段自动跳过
function joinMeta(parts: (string | undefined | null | false)[]) {
  return parts.filter(Boolean).join(' · ')
}

function lookupElement(e: any, id: string): ElementRef | null {
  if (!e) return null
  // 功能结构图的根节点 → 整份文档（后端 nodeMap 里映射成 DOC）
  if (id === 'DOC') {
    return { id, kind: '文档', title: e.doc?.title || '整份文档', detail: e.doc?.summary || '' }
  }
  const roleName = (rid: string) => (e.roles || []).find((r: any) => r.id === rid)?.name || rid
  const featName = (fid: string) => (e.features || []).find((f: any) => f.id === fid)?.name || fid

  for (const r of e.roles || []) {
    if (r.id === id) {
      return {
        id,
        kind: '角色',
        title: r.name,
        detail: joinMeta([
          r.responsibility,
          r.permissions?.length ? `权限：${r.permissions.join('、')}` : '',
          confLabel(r.confidence),
        ]),
      }
    }
  }
  for (const f of e.features || []) {
    if (f.id === id) {
      return {
        id,
        kind: '功能',
        title: f.name,
        detail: joinMeta([
          f.description,
          f.parent_id ? `父功能：${featName(f.parent_id)}` : '顶层功能',
          f.priority ? `优先级 ${f.priority}` : '',
          confLabel(f.confidence),
        ]),
      }
    }
  }
  for (const p of e.processes || []) {
    for (const n of p.nodes || []) {
      if (n.id === id) {
        const actors = (n.actor_role_ids || []).map(roleName)
        return {
          id,
          kind: '流程节点',
          title: n.name,
          detail: joinMeta([
            `${p.name}（${n.type}）`,
            actors.length ? `执行：${actors.join('、')}` : '',
            n.feature_id ? `功能：${featName(n.feature_id)}` : '',
            confLabel(n.confidence),
          ]),
        }
      }
    }
  }
  for (const sm of e.states || []) {
    // 状态迁移也做成可点对象：它的原文依据同样要能核对
    for (const tr of sm.transitions || []) {
      if (tr.id === id) {
        const nameOf = (sid: string) => (sm.states || []).find((s: any) => s.id === sid)?.name || sid
        return {
          id,
          kind: '状态迁移',
          title: `${nameOf(tr.from)} → ${nameOf(tr.to)}`,
          detail: joinMeta([
            sm.entity,
            `事件：${tr.event || '未说明'}`,
            tr.guard ? `守卫条件：${tr.guard}` : '',
          ]),
        }
      }
    }
    for (const st of sm.states || []) {
      if (st.id === id) {
        return {
          id,
          kind: '状态',
          title: st.name,
          detail: joinMeta([sm.entity, st.is_initial ? '初始状态' : '', st.is_final ? '终态' : '']),
        }
      }
    }
    if (sm.id === id) {
      return {
        id,
        kind: '状态机',
        title: sm.entity,
        detail: `${(sm.states || []).length} 个状态 · ${(sm.transitions || []).length} 条迁移`,
      }
    }
  }
  for (const f of e.fields || []) {
    if (f.id === id) {
      return {
        id,
        kind: '字段',
        title: f.name,
        detail: joinMeta([
          f.entity,
          f.type,
          f.required === true ? '必填' : f.required === false ? '选填' : '',
          confLabel(f.confidence),
        ]),
      }
    }
  }
  for (const is of e.issues || []) {
    if (is.id === id) return { id, kind: '问题', title: is.title, detail: joinMeta([is.detail, is.severity, is.type]) }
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
  const [confirmDel, setConfirmDel] = useState(false)
  const [deleting, setDeleting] = useState(false)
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

  // 只要有「待解析 / 解析中 / 分析中」的文档状态，或还有排队/运行中的任务，就轮询。
  // 之前只认 parsing/analyzing：刚上传完（uploaded）或任务还在排队时页面不会动，像卡住了。
  useEffect(() => {
    const st = detail?.document.status
    const jb = detail?.latest_job?.status
    const active = st === 'uploaded' || st === 'parsing' || st === 'analyzing' || jb === 'queued' || jb === 'running'
    if (!active) return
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
  const job = detail?.latest_job
  // 任务还在排队也算「忙」：否则按钮已经可点、页面又没有任何进度，用户会重复点
  const jobBusy = job?.status === 'queued' || job?.status === 'running'
  const running = status === 'analyzing' || status === 'parsing' || status === 'uploaded' || jobBusy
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

  // 导出走 fetch+Blob：出问题时能把错误显示成提示条，而不是把整页替换成一段 JSON
  async function download(format: 'json' | 'mmd', diagramId?: number) {
    closeMenus()
    if (!vid) return
    try {
      const name = await api.download(vid, format, diagramId)
      setToast(`已导出 ${name}`)
    } catch (e) {
      setErr(e instanceof Error ? e.message : '导出失败')
    }
  }

  // 用保存的源文件重新解析：切分、字数都会重算，之前「没切片」的分析错误也能这样救回来
  async function reparse() {
    closeMenus()
    setBusy(true)
    setErr('')
    try {
      await api.reparse(docId)
      setToast('已提交重新解析')
      await loadDetail()
    } catch (e) {
      setErr(e instanceof Error ? e.message : '提交重新解析失败')
    } finally {
      setBusy(false)
    }
  }

  async function removeVersion() {
    closeMenus()
    if (!vid) return
    setDeleting(true)
    setErr('')
    try {
      await api.removeVersion(vid)
      setConfirmDel(false)
      const fresh = await api.versions(docId)
      setVersions(fresh.items)
      const next = fresh.items.find((v) => v.is_current) || fresh.items[0]
      setVid(next ? next.id : 0)
      if (!next) {
        setExtraction(null)
        setDiagrams([])
      }
      setToast('版本已删除')
      await loadDetail()
    } catch (e) {
      setErr(e instanceof Error ? e.message : '删除版本失败')
    } finally {
      setDeleting(false)
    }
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

  // 把一段 SVG 按 2× 光栅化成 PNG 并触发下载
  function svgToPng(svg: SVGSVGElement, name: string) {
    const vb = svg.viewBox?.baseVal
    const box = svg.getBoundingClientRect()
    const baseW = vb && vb.width ? vb.width : box.width
    const baseH = vb && vb.height ? vb.height : box.height
    const w = Math.max(1, Math.ceil(baseW * 2))
    const h = Math.max(1, Math.ceil(baseH * 2))
    const clone = svg.cloneNode(true) as SVGSVGElement
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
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

  // 功能结构图是自绘 DOM（不带 svg），这里按元素的真实几何拼一张等价 SVG：
  // 竖干、横杆、列竖线用 DOM 量，方框按 1:1 的 rect/字体/颜色重画，再交给 svgToPng 光栅化。
  function buildTreeSvg(): SVGSVGElement | null {
    const inner = document.querySelector('.ftree-canvas') as HTMLElement | null
    if (!inner) return null
    const prevTransform = inner.style.transform
    inner.style.transform = 'none' // 先撤掉缩放：否则量到的是缩放后的坐标，画出来会错位
    try {
      const base = inner.getBoundingClientRect()
      const w = Math.ceil(inner.offsetWidth)
      const h = Math.ceil(inner.offsetHeight)
      if (!w || !h) return null

      const NS = 'http://www.w3.org/2000/svg'
      const svg = document.createElementNS(NS, 'svg')
      svg.setAttribute('xmlns', NS)
      svg.setAttribute('viewBox', `0 0 ${w} ${h}`)
      svg.setAttribute('width', String(w))
      svg.setAttribute('height', String(h))

      const bg = document.createElementNS(NS, 'rect')
      bg.setAttribute('width', String(w))
      bg.setAttribute('height', String(h))
      bg.setAttribute('fill', '#ffffff')
      svg.appendChild(bg)

      const rectOf = (el: Element) => {
        const r = el.getBoundingClientRect()
        return { x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height }
      }
      const addLine = (x1: number, y1: number, x2: number, y2: number) => {
        const l = document.createElementNS(NS, 'line')
        l.setAttribute('x1', String(x1))
        l.setAttribute('y1', String(y1))
        l.setAttribute('x2', String(x2))
        l.setAttribute('y2', String(y2))
        l.setAttribute('stroke', '#c7c7cc')
        l.setAttribute('stroke-width', '1')
        svg.appendChild(l)
      }

      // 连线：根节点竖干、横杆、每一列的竖线
      inner.querySelectorAll('.ftree-stub').forEach((el) => {
        const r = rectOf(el)
        addLine(r.x, r.y, r.x, r.y + r.h)
      })
      inner.querySelectorAll('.ftree-rail').forEach((el) => {
        const r = rectOf(el)
        addLine(r.x, r.y, r.x + r.w, r.y)
      })
      inner.querySelectorAll('.ftree-col').forEach((el) => {
        const r = rectOf(el)
        addLine(r.x + 12, r.y, r.x + 12, r.y + 16)
      })

      // 方框：背景/边框/文字颜色和字重都取计算样式，保证和屏幕上一致
      const measure = document.createElement('canvas').getContext('2d')
      inner.querySelectorAll('.ftree-box').forEach((el) => {
        const r = rectOf(el)
        const cs = getComputedStyle(el)
        const box = document.createElementNS(NS, 'rect')
        box.setAttribute('x', String(r.x))
        box.setAttribute('y', String(r.y))
        box.setAttribute('width', String(r.w))
        box.setAttribute('height', String(r.h))
        box.setAttribute('rx', '4')
        box.setAttribute('fill', cs.backgroundColor === 'rgba(0, 0, 0, 0)' ? '#ffffff' : cs.backgroundColor)
        box.setAttribute('stroke', cs.borderTopColor)
        box.setAttribute('stroke-width', '1')
        svg.appendChild(box)

        // 单行文字居中；超宽就截断加省略号（和屏幕上的观感一致）
        let text = (el.textContent || '').trim()
        if (measure) {
          measure.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
          const maxW = r.w - 10
          if (measure.measureText(text).width > maxW) {
            while (text.length > 1 && measure.measureText(text + '…').width > maxW) text = text.slice(0, -1)
            text += '…'
          }
        }
        const t = document.createElementNS(NS, 'text')
        t.setAttribute('x', String(r.x + r.w / 2))
        t.setAttribute('y', String(r.y + r.h / 2))
        t.setAttribute('text-anchor', 'middle')
        t.setAttribute('dominant-baseline', 'central')
        t.setAttribute('font-family', cs.fontFamily)
        t.setAttribute('font-size', cs.fontSize)
        t.setAttribute('font-weight', cs.fontWeight)
        t.setAttribute('fill', cs.color)
        t.textContent = text
        svg.appendChild(t)
      })

      return svg
    } finally {
      inner.style.transform = prevTransform
    }
  }

  function exportPNG() {
    closeMenus()
    const name = (active?.title || 'diagram').replace(/[\\/:*?"<>|]/g, '_')
    const svg = document.querySelector('.wb-canvas svg') as SVGSVGElement | null
    if (svg) {
      svgToPng(svg, name)
      return
    }
    const tree = buildTreeSvg()
    if (!tree) {
      setErr('当前没有可导出的图')
      return
    }
    svgToPng(tree, name)
  }
  const nodeMap = useMemo(() => {
    if (!active) return {}
    try {
      return JSON.parse(active.node_map_json || '{}')
    } catch {
      return {}
    }
  }, [active])

  const currentVersion = versions.find((v) => v.id === vid)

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
          {/* 版本备注之前只能写、看不到：这里把当前选中版本的备注显出来 */}
          {currentVersion?.note && (
            <span className="wb-meta wb-note" title={currentVersion.note}>
              {currentVersion.note}
            </span>
          )}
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
            {status === 'parsing' || status === 'uploaded'
              ? '正在解析文档…'
              : '正在调用模型逐阶段提取（画像 → 角色 → 功能 → 流程 → 状态 → 字段 → 问题），通常需要 30–120 秒'}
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
                <h2>{status === 'parsing' || status === 'uploaded' ? '正在解析文档…' : '正在分析这份文档'}</h2>
                <p>
                  {status === 'parsing' || status === 'uploaded'
                    ? '切分章节与文本块，马上进入提取阶段。'
                    : `${stageLabel}，完成后会自动出图。`}
                </p>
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
                      // 切 tab 时抽屉里还是上一张图的节点，留着会误导：直接收起
                      setDrawer(null)
                      setChunks([])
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
              <details className="menu">
                <summary>更多 ▾</summary>
                <div className="menu-pop">
                  <button onClick={reparse} disabled={busy || running}>
                    重新解析文档
                  </button>
                  <button
                    className="danger"
                    onClick={() => setConfirmDel(true)}
                    disabled={versions.length <= 1 || running}
                    title={versions.length <= 1 ? '至少要保留一个版本' : '删除当前选中的版本'}
                  >
                    删除当前版本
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
              <p className="muted">
                {drawer.kind === '文档'
                  ? '根节点代表整份文档，没有单条原文依据；点下面任一模块或功能点，可以查看它对应的原文。'
                  : '该节点未找到原文依据（模型未给出可核对的 chunk），建议人工复核。'}
              </p>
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

      <ConfirmDialog
        open={confirmDel}
        title="删除版本"
        message={
          <>
            将删除版本 <b>v{currentVersion?.version_no ?? ''}</b> 及其全部图表，删掉后无法恢复（其他版本不受影响）。
          </>
        }
        confirmText="删除"
        busyText="删除中…"
        danger
        busy={deleting}
        onCancel={() => {
          if (!deleting) setConfirmDel(false)
        }}
        onConfirm={removeVersion}
      />
    </div>
  )
}

function StructuredList({ extraction, onPick }: { extraction: any; onPick: (id: string) => void }) {
  if (!extraction) return null
  const doc = extraction.doc || {}
  const roles = extraction.roles || []
  const features = extraction.features || []
  const processes = extraction.processes || []
  const fields = extraction.fields || []
  const states = extraction.states || []
  const issues = extraction.issues || []

  // 名称查表：流程节点上只有 role_id / feature_id，直接显示 ID 用户读不懂
  const roleName = (id: string) => roles.find((r: any) => r.id === id)?.name || id
  const featName = (id: string) => features.find((f: any) => f.id === id)?.name || id
  const stateName = (sm: any, id: string) => (sm.states || []).find((s: any) => s.id === id)?.name || id

  return (
    <div className="list-wrap">
      {(doc.title || doc.summary) && (
        <Section title="文档概要">
          {doc.title && <KV k="标题" v={doc.title} />}
          {doc.summary && <KV k="摘要" v={doc.summary} />}
          {doc.char_count ? <KV k="正文" v={`${doc.char_count} 字`} /> : null}
        </Section>
      )}

      <Section title={`角色 · ${roles.length}`}>
        <div className="rec-grid">
          {roles.map((r: any) => (
            <div key={r.id} className="rec" onClick={() => onPick(r.id)}>
              <div className="rec-head">
                <span className="rec-id">{r.id}</span>
                <span className="rec-title">{r.name}</span>
                {r.confidence === 'low' && <span className="rec-tag warn">低置信</span>}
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
                {f.priority && <span className="rec-tag">{`优先级 ${f.priority}`}</span>}
                {f.confidence === 'low' && <span className="rec-tag warn">低置信</span>}
                <span className="rec-tag">{(f.evidence || []).length} 处依据</span>
              </div>
              <div className="rec-body">
                <KV k="父功能" v={f.parent_id ? `${featName(f.parent_id)}（${f.parent_id}）` : '顶层功能'} />
                {f.description && <KV k="说明" v={f.description} />}
              </div>
            </div>
          ))}
        </div>
        {features.length === 0 && <p className="muted small">未提取到功能</p>}
      </Section>

      {/* 流程：之前只在图里，图上的节点没有执行者/所属功能文字，这里补一份可点的清单 */}
      <Section title={`流程 · ${processes.length}`}>
        {processes.length === 0 && <p className="muted small">未提取到业务流程</p>}
        <div className="rec-list">
          {processes.map((p: any) => (
            <div key={p.id} className="rec">
              <div className="rec-head">
                <span className="rec-id">{p.id}</span>
                <span className="rec-title">{p.name}</span>
                <span className="rec-tag">{p.kind === 'main' ? '主流程' : '子流程'}</span>
                <span className="rec-tag">{(p.nodes || []).length} 个节点</span>
              </div>
              {p.trigger && <div className="kv"><span className="k">触发</span><span className="v">{p.trigger}</span></div>}
              <div className="chip-row">
                {(p.nodes || []).map((n: any) => {
                  const actors = (n.actor_role_ids || []).map(roleName)
                  const tip = [n.type, actors.length ? `执行：${actors.join('、')}` : '', n.feature_id ? `功能：${featName(n.feature_id)}` : '']
                    .filter(Boolean)
                    .join(' · ')
                  return (
                    <button key={n.id} className="chip" title={tip} onClick={() => onPick(n.id)}>
                      {n.name}
                      {n.feature_id ? ` · ${featName(n.feature_id)}` : ''}
                      {actors.length ? ` · ${actors.join('、')}` : ''}
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      </Section>

      <Section title={`字段 · ${fields.length}`}>
        <div className="rec-grid">
          {fields.map((f: any) => (
            <div key={f.id} className="rec" onClick={() => onPick(f.id)}>
              <div className="rec-head">
                <span className="rec-id">{f.id}</span>
                <span className="rec-title">{f.name}</span>
                {f.confidence === 'low' && <span className="rec-tag warn">低置信</span>}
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
                <span className="rec-tag">{(sm.transitions || []).length} 条迁移</span>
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
              {/* 迁移单列一条条可点：图上的边点不了，守卫条件也常常挤不下，这里是核对入口 */}
              {(sm.transitions || []).length > 0 && (
                <div className="trans-list">
                  {(sm.transitions || []).map((tr: any) => (
                    <button key={tr.id} className="trans" title={tr.id} onClick={() => onPick(tr.id)}>
                      <span className="trans-path">
                        {stateName(sm, tr.from)} → {stateName(sm, tr.to)}
                      </span>
                      <span className="trans-meta">
                        {tr.event || '未说明事件'}
                        {tr.guard ? ` · 守卫：${tr.guard}` : ''}
                        {` · ${(tr.evidence || []).length} 处依据`}
                      </span>
                    </button>
                  ))}
                </div>
              )}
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