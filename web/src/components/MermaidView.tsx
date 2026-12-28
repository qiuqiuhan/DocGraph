import { useEffect, useRef, useState } from 'react'
import mermaid from 'mermaid'

interface Props {
  source: string
  nodeMap: Record<string, string>
  onNodeClick: (businessId: string) => void
  variant?: 'tree'
}

let initialized = false

function init() {
  if (initialized) return
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'base',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
    // htmlLabels 在 mermaid 13 的类型定义里没公开，但运行时仍生效（关掉才不会被 HTML 转义搞坏标签）
    flowchart: { htmlLabels: false, curve: 'basis', nodeSpacing: 32, rankSpacing: 48 } as any,
    themeVariables: {
      primaryColor: '#ffffff',
      primaryTextColor: '#1c1c1e',
      primaryBorderColor: '#c7c7cc',
      secondaryColor: '#f2f2f7',
      tertiaryColor: '#f7f7fa',
      lineColor: '#8e8e93',
      fontSize: '13px',
    },
  })
  initialized = true
}

// mermaid 输出的 svg 是 width="100%"、只有 viewBox，放进收缩容器里会被压成 300×150，
// 这里按 viewBox 写回真实像素尺寸，1:1 时文字才是 13px。
function sizeSvg(host: HTMLDivElement) {
  const svg = host.querySelector('svg') as SVGSVGElement | null
  if (!svg) return
  const vb = svg.viewBox?.baseVal
  const w = vb && vb.width > 1 ? vb.width : svg.getBoundingClientRect().width
  const h = vb && vb.height > 1 ? vb.height : svg.getBoundingClientRect().height
  if (!w || !h) return
  const W = Math.ceil(w)
  const H = Math.ceil(h)
  svg.setAttribute('width', String(W))
  svg.setAttribute('height', String(H))
  svg.style.width = `${W}px`
  svg.style.height = `${H}px`
  svg.style.maxWidth = 'none'
}

const clampScale = (v: number) => Number(Math.min(3, Math.max(0.2, v)).toFixed(2))

export default function MermaidView({ source, nodeMap, onNodeClick, variant }: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const [error, setError] = useState('')
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const dragging = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)

  // 按给定比例摆放并对齐：横向居中（图比画布宽时居中露出中间），纵向居中
  function place(next: number) {
    const host = hostRef.current
    const box = boxRef.current
    if (!host || !box) return
    host.style.transform = 'none'
    const w = host.offsetWidth
    const h = host.offsetHeight
    const bw = box.clientWidth
    const bh = box.clientHeight
    if (!w || !bw) return
    setScale(next)
    setOffset({
      x: Math.round((bw - w * next) / 2),
      y: Math.max(0, Math.round((bh - h * next) / 2)),
    })
  }

  // 默认视图：装得下就 1:1；比画布大就缩到刚好放下，但最多缩到 60%，再小就交给用户拖
  function defaultView() {
    const host = hostRef.current
    const box = boxRef.current
    if (!host || !box) return
    host.style.transform = 'none'
    const w = host.offsetWidth
    const h = host.offsetHeight
    const bw = box.clientWidth
    const bh = box.clientHeight
    if (!w || !h || !bw || !bh) return
    const fit = Math.min((bw - 28) / w, (bh - 28) / h)
    const next = Number(Math.min(1, Math.max(0.6, fit)).toFixed(3))
    place(Math.max(0.2, next))
  }

  // 按钮缩放：以画布中心为锚点。只改 scale 不动 offset 的话，一按放大图就往右下跑。
  function zoomBy(delta: number) {
    const box = boxRef.current
    if (!box) return
    const next = clampScale(scale + delta)
    const cx = box.clientWidth / 2
    const cy = box.clientHeight / 2
    const k = next / scale
    setOffset({ x: cx - (cx - offset.x) * k, y: cy - (cy - offset.y) * k })
    setScale(next)
  }

  // 整张图缩放进可视区域
  function fitView() {
    const host = hostRef.current
    const box = boxRef.current
    if (!host || !box) return
    host.style.transform = 'none'
    const w = host.offsetWidth
    const h = host.offsetHeight
    const bw = box.clientWidth
    const bh = box.clientHeight
    if (!w || !h || !bw || !bh) return
    const s = Math.min((bw - 28) / w, (bh - 28) / h, 1.4)
    place(clampScale(Math.max(0.2, s)))
  }

  useEffect(() => {
    let cancelled = false
    init()
    setError('')
    const renderId = 'mmd-' + Math.random().toString(36).slice(2, 9)
    mermaid
      .render(renderId, source)
      .then(({ svg }) => {
        if (cancelled) return
        const host = hostRef.current
        if (!host) return
        host.innerHTML = svg
        sizeSvg(host)
        setScale(1)
        setOffset({ x: 0, y: 0 })
        requestAnimationFrame(() => defaultView())

        host.querySelectorAll('g.node').forEach((node) => {
          const el = node as SVGGElement
          const raw = el.id || el.getAttribute('data-id') || ''
          const m = /^(?:flowchart|state)-(.+?)-\d+$/.exec(raw)
          let mid = m ? m[1] : el.getAttribute('data-id') || ''
          if (!nodeMap[mid]) {
            // 兜底：用节点文字反查
            const label = (el.textContent || '').trim()
            const found = Object.keys(nodeMap).find((k) => k && label.includes(k))
            if (found) mid = found
          }
          const biz = nodeMap[mid]
          if (!biz) return
          el.classList.add('mmd-clickable')
          el.addEventListener('click', (e) => {
            e.stopPropagation()
            onNodeClick(biz)
          })
        })
      })
      .catch((e) => {
        if (!cancelled) setError(e?.message ? String(e.message) : String(e))
      })
    return () => {
      cancelled = true
    }
  }, [source])

  return (
    <div className="canvas-wrap">
      <div
        className="canvas"
        ref={boxRef}
        onWheel={(e) => {
          e.preventDefault()
          const rect = e.currentTarget.getBoundingClientRect()
          const px = e.clientX - rect.left
          const py = e.clientY - rect.top
          const next = clampScale(scale + (e.deltaY > 0 ? -0.1 : 0.1))
          const k = next / scale
          // 以鼠标位置为锚点缩放，图不会从指针下面跑掉
          setOffset({ x: px - (px - offset.x) * k, y: py - (py - offset.y) * k })
          setScale(next)
        }}
        onMouseDown={(e) => {
          dragging.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y }
        }}
        onMouseMove={(e) => {
          if (!dragging.current) return
          const d = dragging.current
          setOffset({ x: d.ox + (e.clientX - d.x), y: d.oy + (e.clientY - d.y) })
        }}
        onMouseUp={() => {
          dragging.current = null
        }}
        onMouseLeave={() => {
          dragging.current = null
        }}
        onDoubleClick={() => fitView()}
      >
        <div
          className={variant ? `canvas-inner ${variant}` : 'canvas-inner'}
          ref={hostRef}
          style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }}
        />
      </div>
      {error && <div className="canvas-error">图表渲染失败：{error}</div>}
      <div className="canvas-tools">
        <button onClick={() => zoomBy(0.2)} title="放大">
          ＋
        </button>
        <button onClick={() => zoomBy(-0.2)} title="缩小">
          －
        </button>
        <button onClick={() => fitView()} title="整张图缩放进可视区域（也可双击画布）">
          适应
        </button>
        <button onClick={() => place(1)} title="回到 1:1 原尺寸">
          1:1
        </button>
        <span className="zoom-label">{Math.round(scale * 100)}%</span>
      </div>
    </div>
  )
}